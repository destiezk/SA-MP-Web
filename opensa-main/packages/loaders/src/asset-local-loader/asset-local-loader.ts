/**
 * The local asset loader (plan 053, step 8): reads a user-picked **raw GTA San Andreas install** folder via the
 * File System Access API and serves it to the same in-memory VFS the fetch loader fills — so the downstream flow
 * is identical. The picked handle is remembered (IndexedDB) and not re-prompted unless it becomes invalid.
 * Chromium-only; opt-in via a game's `assetLoader: 'local'`.
 *
 * Nothing is pre-selected. `init()` validates the folder, builds a **catalog** of every file the client can ask
 * for (all of gta3.img/gta_int.img, loose data, the SA-MP addon, CJ's outfit — see `build-vfs.ts`), reports what is
 * missing by name, registers the catalog with the VFS and returns an indexed manifest. Bytes are then read on
 * demand by `ensure(names)` with `File.slice` (the ~1 GB gta3.img is never buffered), kept resident in the VFS,
 * and the read concurrency / per-flush bytes are bounded. Same contract as the indexed fetch pack.
 */
import type { AssetLoader, AssetLoaderEvents, ChunkInfo, GroupName, Manifest, PackedEntry } from '../types';
import type { Catalog, InstallSource } from './build-vfs';
import type { RestoredDir } from './dir-handle-store';
import type { CoverageReport } from './install-report';

import { Emitter } from '../emitter';
import { GROUP_NAMES } from '../manifest';
import { buildCatalog, groupOfName, readCatalogEntry } from './build-vfs';
import { browserDirHandleDeps, pickDir, restoreDir } from './dir-handle-store';
import { analyseInstall, formatReport, InstallIncompleteError } from './install-report';
import { browserInstallSource } from './install-source';
import { ReadBudget } from './read-budget';

const MIB = 1024 * 1024;

export interface AssetLocalLoaderConfig {
  /** Soft cap on bytes read into one `addFiles` batch (default 32 MiB) — bounds the transient peak. */
  flushBytes?: number;
  /** The build variant + version, used to label the synthesised manifest. */
  game: string;
  /** Cap on concurrent reads (default 6). */
  maxConcurrent?: number;
  /** Cap on estimated bytes being read concurrently (default 96 MiB). */
  maxInFlightBytes?: number;
  /** Clock for the timing counters (default `performance.now`). */
  now?: () => number;
  /** Ped models (from `peds.ide`) the game itself spawns, e.g. `[mainCharacter]`: unresolved ⇒ `init` fails. */
  peds?: readonly string[];
  /** Where resolved file bytes go — the VFS. Optional so the loader runs/tests standalone. */
  sink?: LocalLoaderSink;
  /** Vehicle models (from `vehicles.ide`) the game itself spawns: unresolved ⇒ `init` fails. */
  vehicles?: readonly string[];
  version: string;
  /** Receives the coverage report lines (default `console.warn`); called only when something is missing. */
  warn?: (message: string) => void;
}

/** Seams for testing without the File System Access API; default to the real browser wiring. */
export interface AssetLocalLoaderDeps {
  /** Resolve a usable directory, prompting if needed (USER GESTURE) — given the boot-restored handle. */
  acquireDir: (stored: FileSystemDirectoryHandle | null) => Promise<FileSystemDirectoryHandle>;
  /** Open an {@link InstallSource} over a directory handle. */
  openSource: (dir: FileSystemDirectoryHandle) => Promise<InstallSource>;
  /** Boot-time (no gesture): load the remembered handle + whether it is already usable. */
  restoreDir: () => Promise<RestoredDir>;
}

export interface LocalLoaderSink {
  addFiles(chunkId: string, entries: Iterable<readonly [string, Uint8Array]>): Promise<void> | void;
  setCatalog?(names: readonly string[], ensure: (names: readonly string[]) => Promise<void>): void;
}

/** Read-only counters for measuring size/volume (`window.__opensaAssets.snapshot().local`). */
export interface LocalLoaderStats {
  bytesRead: number;
  catalogFiles: number;
  ensureCalls: number;
  filesRead: number;
  /** Time spent in `init()` (open + scan + validate), ms; null before it ran. */
  initMs: null | number;
  /** Cumulative time spent reading bytes in `ensure()`/`load()`, ms. */
  loadMs: number;
  /** Peak of resident (delivered to the VFS) + in-transit bytes. */
  peakResidentBytes: number;
  /** Time the folder prompt took in `prepare()`, ms; null before it ran. */
  prepareMs: null | number;
  residentBytes: number;
  residentFiles: number;
}

interface Install {
  catalog: Catalog;
  manifest: Manifest;
  report: CoverageReport;
  source: InstallSource;
}

export class AssetLocalLoader implements AssetLoader {
  readonly events = new Emitter<AssetLoaderEvents>();
  /** The last install analysis (null before `init`). */
  get coverage(): CoverageReport | null {
    return this.install?.report ?? null;
  }
  get stats(): Readonly<LocalLoaderStats> {
    return { ...this.counters, catalogFiles: this.catalogFiles, residentFiles: this.resident.size };
  }
  private readonly budget: ReadBudget;
  private catalogFiles = 0;
  private readonly counters: LocalLoaderStats = {
    bytesRead: 0,
    catalogFiles: 0,
    ensureCalls: 0,
    filesRead: 0,
    initMs: null,
    loadMs: 0,
    peakResidentBytes: 0,
    prepareMs: null,
    residentBytes: 0,
    residentFiles: 0,
  };

  private readonly deps: AssetLocalLoaderDeps;
  private dir: FileSystemDirectoryHandle | null = null;
  private readonly flights = new Map<string, Promise<Uint8Array>>();
  private install: Install | null = null;
  private installing: null | Promise<Install> = null;
  private readonly now: () => number;
  private readonly resident = new Map<string, number>();
  private sequence = 0;
  private stored: FileSystemDirectoryHandle | null = null;
  private transientBytes = 0;

  constructor(
    private readonly config: AssetLocalLoaderConfig,
    deps?: Partial<AssetLocalLoaderDeps>,
  ) {
    this.deps = {
      acquireDir:
        deps?.acquireDir ?? ((stored): Promise<FileSystemDirectoryHandle> => pickDir(browserDirHandleDeps(), stored)),
      openSource: deps?.openSource ?? browserInstallSource,
      restoreDir: deps?.restoreDir ?? ((): Promise<RestoredDir> => restoreDir(browserDirHandleDeps())),
    };
    this.now = config.now ?? ((): number => performance.now());
    this.budget = new ReadBudget({
      maxBytes: config.maxInFlightBytes ?? 96 * MIB,
      maxConcurrent: config.maxConcurrent ?? 6,
    });
  }

  /** Read exactly these catalog files into the VFS (the on-demand path). Unknown names fail loudly. */
  async ensure(names: readonly string[]): Promise<void> {
    const { catalog } = await this.ensureInstall();
    const requested = [...new Set(names)];
    const unknown = requested.filter((name) => !catalog.has(name));
    if (unknown.length > 0) {
      throw new Error(`Asset is not in the local install catalog: ${unknown.join(', ')}`);
    }
    this.counters.ensureCalls += 1;
    await this.deliver(requested, () => `local-demand-${(this.sequence += 1)}`);
  }

  async init(): Promise<Manifest> {
    const start = this.now();
    const { manifest } = await this.ensureInstall();
    this.counters.initMs ??= this.now() - start;

    return manifest;
  }

  /**
   * Read every catalog file of the given groups. NOT used by boot (that streams via {@link ensure}); kept for the
   * `AssetLoader` contract and small installs — on a real install `textures`/`models` is hundreds of MB.
   */
  async load(groups: readonly GroupName[] = GROUP_NAMES): Promise<void> {
    const { catalog } = await this.ensureInstall();
    for (const group of groups) {
      const names = [...catalog.keys()].filter((name) => groupOfName(name) === group);
      let batch = 0;
      await this.deliver(names, () => `local-${group}-${(batch += 1)}`);
    }
  }

  /**
   * The gesture-bound folder step — called from the Play click. Uses the boot-restored handle (so the picker /
   * permission request is the first await and keeps the user activation). A denied/cancelled prompt rejects;
   * the stored handle is forgotten so the next click prompts afresh.
   */
  async prepare(): Promise<void> {
    if (this.dir) {
      return;
    }
    const start = this.now();
    try {
      this.dir = await this.deps.acquireDir(this.stored);
      this.counters.prepareMs = this.now() - start;
    } catch (error) {
      this.stored = null;
      throw error;
    }
  }

  /** `true` once a folder has been acquired (via {@link prepare} or an already-granted {@link restore}). */
  ready(): boolean {
    return this.dir !== null;
  }

  /** Boot-time (no gesture): restore the remembered folder so {@link prepare} can skip / shorten the prompt. */
  async restore(): Promise<void> {
    const { handle, ready } = await this.deps.restoreDir();
    this.stored = handle;
    if (ready && handle) {
      this.dir = handle;
    }
  }

  /** Group `names` into batches whose estimated bytes stay near `flushBytes` (an oversize file is its own batch). */
  private batches(names: readonly string[], catalog: Catalog): string[][] {
    const limit = this.config.flushBytes ?? 32 * MIB;
    const out: string[][] = [];
    let current: string[] = [];
    let bytes = 0;
    for (const name of names) {
      const size = sizeOf(catalog, name);
      if (current.length > 0 && bytes + size > limit) {
        out.push(current);
        current = [];
        bytes = 0;
      }
      current.push(name);
      bytes += size;
    }
    if (current.length > 0) {
      out.push(current);
    }

    return out;
  }

  /** Wrap the source so every loose read (incl. the IDE/DAT reads of the analysis) is counted. */
  private counting(source: InstallSource): InstallSource {
    const readLoose = async (path: string): Promise<Uint8Array> => {
      const bytes = await source.readLoose(path);
      this.counters.bytesRead += bytes.length;
      this.counters.filesRead += 1;

      return bytes;
    };

    return {
      ...source,
      looseFiles: () => source.looseFiles(),
      readLoose,
      readLooseText: async (path) => new TextDecoder().decode(await readLoose(path)),
    };
  }

  /** Read `names` in size-bounded batches; each batch goes to the sink as it completes. */
  private async deliver(names: readonly string[], chunkId: () => string): Promise<void> {
    const { catalog, source } = await this.ensureInstall();
    const start = this.now();
    const pending = names.filter((name) => !this.resident.has(name));
    const total = names.length;
    let done = total - pending.length;
    const progress = (): void =>
      this.events.emit('progress', { loadedBytes: done, loadedChunks: 0, totalBytes: total, totalChunks: 1 });
    progress();

    const failures: string[] = [];
    for (const batch of this.batches(pending, catalog)) {
      const settled = await Promise.allSettled(batch.map((name) => this.readOne(name, catalog, source)));
      const entries: [string, Uint8Array][] = [];
      settled.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          entries.push([batch[index], result.value]);
        } else {
          failures.push(`${batch[index]} (${String(result.reason)})`);
        }
      });
      await this.config.sink?.addFiles(chunkId(), entries);
      this.markResident(entries);
      done += batch.length;
      progress();
    }
    this.counters.loadMs += this.now() - start;
    if (failures.length > 0) {
      throw new Error(`Failed to read from the install: ${failures.join('; ')}`);
    }
  }

  /** Resolve the install (open + catalog + validate) once; a failure is not memoised so a retry re-scans. */
  private ensureInstall(): Promise<Install> {
    if (this.install) {
      return Promise.resolve(this.install);
    }
    if (!this.dir) {
      return Promise.reject(new Error('install folder not selected — call prepare() from a user gesture first'));
    }
    this.installing ??= this.openInstall(this.dir).then(
      (install) => {
        this.install = install;

        return install;
      },
      (error: unknown) => {
        this.installing = null;
        throw error;
      },
    );

    return this.installing;
  }

  private markResident(entries: readonly (readonly [string, Uint8Array])[]): void {
    for (const [name, bytes] of entries) {
      if (this.flights.delete(name)) {
        this.transientBytes -= bytes.length; // the first batch to finish releases the shared flight's bytes
      }
      if (!this.resident.has(name)) {
        this.resident.set(name, bytes.length);
        this.counters.residentBytes += bytes.length;
      }
    }
    this.notePeak();
  }

  private notePeak(): void {
    this.counters.peakResidentBytes = Math.max(
      this.counters.peakResidentBytes,
      this.counters.residentBytes + this.transientBytes,
    );
  }

  private async openInstall(dir: FileSystemDirectoryHandle): Promise<Install> {
    const start = this.now();
    const raw = await this.deps.openSource(dir);
    const source = this.counting(raw);
    const catalog = buildCatalog(source, await source.looseFiles());
    const report = await analyseInstall(source, catalog, { peds: this.config.peds, vehicles: this.config.vehicles });
    if (report.missingRequired.length > 0) {
      throw new InstallIncompleteError(report);
    }
    const lines = formatReport(report);
    const gaps = report.peds.missing.length + report.vehicles.missing.length + report.weapons.missing.length;
    if (gaps + report.radarTiles.missing.length + report.missingRecommended.length + report.issues.length > 0) {
      // eslint-disable-next-line no-console -- the install coverage report is a user-facing diagnostic
      (this.config.warn ?? ((message: string): void => console.warn(message)))(
        `[local-loader] install coverage:\n  ${lines.join('\n  ')}`,
      );
    }
    this.catalogFiles = catalog.size;
    this.config.sink?.setCatalog?.([...catalog.keys()], (names) => this.ensure(names));
    this.counters.initMs ??= this.now() - start;

    return { catalog, manifest: synthManifest(this.config, catalog), report, source };
  }

  /** One file's bytes, shared between concurrent callers, admitted through the read budget. */
  private readOne(name: string, catalog: Catalog, source: InstallSource): Promise<Uint8Array> {
    let flight = this.flights.get(name);
    if (!flight) {
      const entry = catalog.get(name)!;
      const estimate = sizeOf(catalog, name);
      flight = this.budget.run(estimate, async () => {
        this.transientBytes += estimate;
        this.notePeak();
        let bytes: Uint8Array;
        try {
          bytes = await readCatalogEntry(source, name, entry);
        } catch (error) {
          this.transientBytes -= estimate;
          throw error;
        }
        this.transientBytes += bytes.length - estimate;
        this.counters.bytesRead += bytes.length;
        this.counters.filesRead += 1;
        this.notePeak();

        return bytes;
      });
      this.flights.set(name, flight);
      // A failed read must not stay cached as a rejected flight (a later ensure retries it).
      flight.catch(() => this.flights.delete(name));
    }

    return flight;
  }
}

function sizeOf(catalog: Catalog, name: string): number {
  const entry = catalog.get(name);

  return entry?.kind === 'img' ? entry.size : 0;
}

/** An indexed manifest (one synthetic chunk per group + a PackedEntry per catalog name) so boot uses `ensure`. */
function synthManifest(config: AssetLocalLoaderConfig, catalog: Catalog): Manifest {
  const totals = Object.fromEntries(GROUP_NAMES.map((group) => [group, { bytes: 0, entries: 0 }])) as Record<
    GroupName,
    { bytes: number; entries: number }
  >;
  const entries: Record<string, PackedEntry> = {};
  for (const name of catalog.keys()) {
    const group = groupOfName(name);
    const bytes = sizeOf(catalog, name);
    totals[group].bytes += bytes;
    totals[group].entries += 1;
    entries[name] = { bytes, chunk: `local-${group}`, crc: 0, method: 0, offset: 0, size: bytes };
  }
  const chunk = (group: GroupName): ChunkInfo => ({
    bytes: totals[group].bytes,
    cached: false, // the local loader reads from disk every boot — nothing goes through Cache Storage
    entries: totals[group].entries,
    file: `local-${group}`,
    hash: '',
  });

  return {
    chunks: {
      audio: [chunk('audio')],
      data: [chunk('data')],
      models: [chunk('models')],
      others: [chunk('others')],
      textures: [chunk('textures')],
    },
    entries,
    game: config.game,
    version: config.version,
  };
}
