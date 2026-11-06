/**
 * The fetch asset loader (plan 049): fetches the build manifest, downloads chunk zips on demand with a small
 * concurrency limit, caches each cacheable chunk in Cache Storage (skipping already-cached ones), invalidates
 * stale chunks, and pushes every ready chunk's RAW bytes to the sink (the VFS). Chunks with `cached: false`
 * (the `data` group) are always re-fetched and never stored; a failure to fetch one — or to fetch the
 * manifest itself — wipes the whole cache (build revoked). Progress goes out on `events`. Browser-only
 * (fetch streaming + Cache Storage) — exercised on the Playwright e2e lane. Implements {@link AssetLoader}.
 */
import type { AssetLoader, AssetLoaderEvents, AssetSink, GroupChunk, GroupName, Manifest, PackedEntry } from '../types';

import { Emitter } from '../emitter';
import { allChunks, chunkUrl, chunkUrls, GROUP_NAMES, manifestDir, parseManifest } from '../manifest';
import { ProgressTracker } from '../progress';
import { CacheStore } from './cache-store';
import { decodeEntry, entryCacheUrl, validateContentRange } from './entry-range';
import { staleKeys } from './invalidate';

export interface AssetFetchLoaderConfig {
  /** Cache Storage bucket name (default `opensa-assets`). */
  cacheName?: string;
  /** Parallel chunk downloads (default 4). */
  concurrency?: number;
  /** Full URL to `manifest.json` (the caller knows game + version). */
  manifestUrl: string;
  /** Where ready chunk bytes go — the VFS. Optional so the loader runs/tests standalone. */
  sink?: AssetSink;
  /** Verify each chunk's SHA-1 against the manifest (default false; size is always checked). */
  verifyHash?: boolean;
}

export class AssetFetchLoader implements AssetLoader {
  readonly events = new Emitter<AssetLoaderEvents>();

  get demandStats(): Readonly<typeof this.demandCounters> & { residentEntries: number } {
    return { ...this.demandCounters, residentEntries: this.residentEntries.size };
  }
  private activeDemand = 0;
  private readonly cache: CacheStore;
  private readonly concurrency: number;
  private readonly config: AssetFetchLoaderConfig;
  private readonly demandCounters = { cacheHits: 0, downloadedBytes: 0, fallbackChunks: 0, rangeRequests: 0 };
  private readonly demandQueue: (() => void)[] = [];
  private dir = '';
  private readonly entryFlights = new Map<string, Promise<void>>();
  private readonly fallbackFlights = new Map<string, Promise<void>>();
  private manifest: Manifest | null = null;
  private readonly residentChunks = new Set<string>();

  private readonly residentEntries = new Set<string>();

  constructor(config: AssetFetchLoaderConfig) {
    this.config = config;
    this.cache = new CacheStore(config.cacheName ?? 'opensa-assets');
    this.concurrency = config.concurrency ?? 4;
  }

  /** Indexed packs fetch exact compressed file ranges; old manifests retain their eager behavior. */
  async ensure(names: readonly string[]): Promise<void> {
    const manifest = this.manifest ?? (await this.init());
    if (!manifest.entries) {
      await this.load();

      return;
    }
    for (const name of names) {
      if (!Object.prototype.hasOwnProperty.call(manifest.entries, name))
        throw new Error(`Asset is not in the packed catalog: ${name}`);
    }
    const entries = manifest.entries;
    const requested = [...new Set(names)];
    const totalBytes = requested.reduce((sum, name) => sum + entries[name].bytes, 0);
    let loadedBytes = 0;
    let loadedChunks = 0;
    const progress = (): void =>
      this.events.emit('progress', {
        loadedBytes,
        loadedChunks,
        totalBytes,
        totalChunks: requested.length,
      });
    progress();
    await Promise.all(
      requested.map(async (name) => {
        if (this.residentEntries.has(name)) {
          loadedBytes += entries[name].bytes;
          loadedChunks += 1;
          progress();

          return;
        }
        let flight = this.entryFlights.get(name);
        if (!flight) {
          flight = this.withDemandSlot(() => this.fetchEntry(name, entries[name], manifest)).finally(() => {
            this.entryFlights.delete(name);
          });
          this.entryFlights.set(name, flight);
        }

        await flight;
        loadedBytes += entries[name].bytes;
        loadedChunks += 1;
        progress();
      }),
    );
  }

  /** Fetch + parse the manifest (always fresh), then evict cached chunks it no longer references. */
  async init(): Promise<Manifest> {
    let manifest: Manifest;
    try {
      const response = await fetch(this.config.manifestUrl, { cache: 'no-store' });
      if (!response.ok) {
        throw new Error(`manifest fetch failed: ${response.status}`);
      }
      manifest = parseManifest(await response.json());
    } catch (error) {
      // The manifest is the build's entry point: if it can't be fetched/parsed (404/revoked or network), the
      // build is gone — treat it like a failed `data` probe and wipe the whole cache so stale cached chunks
      // (models/textures/others) for a dead build don't linger.
      await this.cache.clear().catch(() => undefined);
      throw error;
    }
    this.manifest = manifest;
    this.dir = manifestDir(this.config.manifestUrl);

    const urls = chunkUrls(manifest, this.dir);
    for (const [name, entry] of Object.entries(manifest.entries ?? {}))
      urls.push(entryCacheUrl(`${this.dir}/${entry.chunk}`, name));
    const stale = staleKeys(await this.cache.keys(), urls);
    await Promise.all(stale.map((url) => this.cache.delete(url)));
    if (manifest.entries) this.config.sink?.setCatalog?.(Object.keys(manifest.entries), (names) => this.ensure(names));

    return manifest;
  }

  /** Ensure the given groups' chunks are present (download missing, skip cached). Default: all groups. */
  async load(groups: readonly GroupName[] = GROUP_NAMES): Promise<void> {
    const manifest = this.manifest ?? (await this.init());
    const chunks = allChunks(manifest).filter((chunk) => groups.includes(chunk.group));
    const tracker = new ProgressTracker(chunks);
    this.events.emit('progress', tracker.snapshot());

    // Two passes so a build-revoke is atomic: fetch the always-fresh (non-cached) chunks — the `data` group,
    // the liveness probe — FIRST. If one fails it wipes the cache and rejects here, before any cacheable
    // chunk is stored, so no chunk can race back into the cache after the wipe (regardless of concurrency).
    const [probe, cacheable] = partition(chunks, (chunk) => !chunk.cached);
    await runWithConcurrency(probe, this.concurrency, (chunk) => this.fetchChunk(chunk, tracker));
    await runWithConcurrency(cacheable, this.concurrency, (chunk) => this.fetchChunk(chunk, tracker));
  }

  private async deliver(chunk: GroupChunk, bytes: Uint8Array): Promise<void> {
    this.events.emit('chunkReady', { bytes, file: chunk.file, group: chunk.group });
    await this.config.sink?.addChunk(chunk.group, chunk.file, bytes);
    this.residentChunks.add(chunk.file);
    for (const [name, entry] of Object.entries(this.manifest?.entries ?? {}))
      if (entry.chunk === chunk.file) this.residentEntries.add(name);
  }

  private async deliverFallback(
    response: Response,
    chunk: GroupChunk,
    name: string,
    entry: PackedEntry,
  ): Promise<void> {
    const full = new Uint8Array(await response.arrayBuffer());
    await verify(full, chunk, this.config.verifyHash ?? false);
    decodeEntry(full.subarray(entry.offset, entry.offset + entry.bytes), entry, name);
    this.demandCounters.downloadedBytes += full.length;
    this.demandCounters.fallbackChunks += 1;
    if (chunk.cached) await this.cache.put(chunkUrl(this.dir, chunk), full);
    await this.deliver(chunk, full);
  }

  private async download(url: string, chunk: GroupChunk, tracker: ProgressTracker): Promise<Uint8Array<ArrayBuffer>> {
    const response = await fetch(url);
    if (!response.ok || !response.body) {
      throw new Error(`chunk fetch failed: ${chunk.file} (${response.status})`);
    }
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      parts.push(value);
      received += value.length;
      tracker.set(chunk.file, received);
      this.emitChunk(chunk, 'downloading', received);
      this.events.emit('progress', tracker.snapshot());
    }
    const bytes = concat(parts, received);
    await verify(bytes, chunk, this.config.verifyHash ?? false);

    return bytes;
  }

  private emitChunk(chunk: GroupChunk, status: AssetLoaderEvents['chunk']['status'], loadedBytes: number): void {
    this.events.emit('chunk', { file: chunk.file, group: chunk.group, loadedBytes, status, totalBytes: chunk.bytes });
  }

  private async fetchChunk(chunk: GroupChunk, tracker: ProgressTracker): Promise<void> {
    const url = chunkUrl(this.dir, chunk);
    try {
      // Only cacheable groups are read from / written to Cache Storage; the `data` group (cached: false) is
      // always re-fetched fresh so it can act as the build-liveness probe (see the catch below).
      if (chunk.cached) {
        const hit = await this.cache.match(url);
        if (hit) {
          tracker.complete(chunk.file);
          this.emitChunk(chunk, 'cached', chunk.bytes);
          this.events.emit('progress', tracker.snapshot());
          await this.deliver(chunk, hit);

          return;
        }
      }
      const bytes = await this.download(url, chunk, tracker);
      if (chunk.cached) {
        await this.cache.put(url, bytes);
      }
      tracker.complete(chunk.file);
      this.emitChunk(chunk, 'done', chunk.bytes);
      this.events.emit('progress', tracker.snapshot());
      await this.deliver(chunk, bytes);
    } catch (error) {
      // A non-cached chunk (the `data` group) failing means the build was revoked or removed — wipe the whole
      // client cache so stale cached chunks (models/textures/others) don't linger. `load` fetches these before
      // any cacheable chunk, so the wipe is atomic — nothing races back into the cache after it.
      if (!chunk.cached) {
        await this.cache.clear().catch(() => undefined);
      }
      this.emitChunk(chunk, 'error', 0);
      this.events.emit('error', { error, file: chunk.file });
      throw error;
    }
  }

  private async fetchEntry(name: string, entry: PackedEntry, manifest: Manifest): Promise<void> {
    const chunk = allChunks(manifest).find((candidate) => candidate.file === entry.chunk)!;
    const url = chunkUrl(this.dir, chunk);
    const cacheUrl = entryCacheUrl(url, name);
    try {
      if (this.residentChunks.has(chunk.file)) return;
      const fallback = this.fallbackFlights.get(chunk.file);
      if (fallback) {
        await fallback;

        return;
      }
      let bytes = chunk.cached ? await this.cache.match(cacheUrl) : null;
      if (bytes) {
        // Never retain a corrupted entry response; a following ensure can fetch a fresh copy.
        try {
          decodeEntry(bytes, entry, name);
        } catch (error) {
          await this.cache.delete(cacheUrl);
          throw error;
        }
        this.demandCounters.cacheHits += 1;
      } else if (entry.bytes === 0) {
        bytes = new Uint8Array(0);
      } else {
        this.demandCounters.rangeRequests += 1;
        const response = await fetch(url, {
          headers: { Range: `bytes=${entry.offset}-${entry.offset + entry.bytes - 1}` },
        });
        if (response.status === 200) {
          let fallback = this.fallbackFlights.get(chunk.file);
          if (fallback) {
            await response.body?.cancel();
          } else {
            fallback = this.deliverFallback(response, chunk, name, entry).finally(() => {
              this.fallbackFlights.delete(chunk.file);
            });
            this.fallbackFlights.set(chunk.file, fallback);
          }
          await fallback;

          return;
        }
        if (response.status !== 206) throw new Error(`Asset range fetch failed: ${name} (${response.status})`);
        validateContentRange(response.headers.get('content-range'), entry, chunk.bytes);
        bytes = new Uint8Array(await response.arrayBuffer());
        this.demandCounters.downloadedBytes += bytes.length;
      }
      const decoded = decodeEntry(bytes, entry, name);
      if (chunk.cached) await this.cache.put(cacheUrl, bytes);
      await this.config.sink?.addFiles(`entry:${chunk.file}:${name}`, [[name, decoded]]);
      this.residentEntries.add(name);
    } catch (error) {
      if (!chunk.cached) await this.cache.clear().catch(() => undefined);
      this.events.emit('error', { error, file: name });
      throw error;
    }
  }

  private async withDemandSlot(work: () => Promise<void>): Promise<void> {
    if (this.activeDemand >= Math.max(1, this.concurrency)) {
      await new Promise<void>((resolve) => this.demandQueue.push(resolve));
    } else this.activeDemand += 1;
    try {
      await work();
    } finally {
      const next = this.demandQueue.shift();
      if (next) next();
      else this.activeDemand -= 1;
    }
  }
}

/** Concatenate streamed parts into one buffer of known total length. */
function concat(parts: readonly Uint8Array[], total: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }

  return out;
}

/** Split `items` into `[matching, rest]` by `predicate`, preserving order. */
function partition<T>(items: readonly T[], predicate: (item: T) => boolean): [T[], T[]] {
  const matching: T[] = [];
  const rest: T[] = [];
  for (const item of items) {
    (predicate(item) ? matching : rest).push(item);
  }

  return [matching, rest];
}

/** Run `worker` over `items` with at most `limit` in flight. */
async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  const runner = async (): Promise<void> => {
    let item = queue.shift();
    while (item !== undefined) {
      await worker(item);
      item = queue.shift();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, queue.length)) }, runner));
}

/** Integrity check: byte length always, SHA-1 (12-hex prefix, matching the build) when requested. */
async function verify(bytes: Uint8Array<ArrayBuffer>, chunk: GroupChunk, verifyHash: boolean): Promise<void> {
  if (bytes.length !== chunk.bytes) {
    throw new Error(`chunk ${chunk.file} size mismatch: ${bytes.length} != ${chunk.bytes}`);
  }
  if (!verifyHash) {
    return;
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes));
  const hex = [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  if (hex.slice(0, chunk.hash.length) !== chunk.hash) {
    throw new Error(`chunk ${chunk.file} hash mismatch`);
  }
}
