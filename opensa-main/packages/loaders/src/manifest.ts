/**
 * Manifest parsing + URL helpers (pure). The build writes `manifest.json` next to the chunk zips, so a
 * chunk's URL is the manifest's directory + the chunk file name.
 */
import type { ChunkInfo, GroupChunk, GroupName, Manifest, PackedEntry } from './types';

/** The groups in load order (config/world/geometry first, then the heavy HD textures, audio last). */
export const GROUP_NAMES: readonly GroupName[] = ['data', 'others', 'models', 'textures', 'audio'];

/** Groups loaded in the first (core) phase — everything but the heavy textures + lazily-loaded audio. */
export const CORE_GROUPS: readonly GroupName[] = ['data', 'others', 'models'];

/** Every chunk flattened across groups (data → others → models → textures → audio), each tagged with its group. */
export function allChunks(manifest: Manifest): GroupChunk[] {
  return GROUP_NAMES.flatMap((group) => manifest.chunks[group].map((chunk) => ({ ...chunk, group })));
}

/** A chunk's absolute URL: its directory + file name. */
export function chunkUrl(dir: string, info: ChunkInfo): string {
  return `${dir.replace(/\/+$/, '')}/${info.file}`;
}

/** Every chunk URL in the manifest (for invalidation diffing). */
export function chunkUrls(manifest: Manifest, dir: string): string[] {
  return allChunks(manifest).map((chunk) => chunkUrl(dir, chunk));
}

/** The directory a manifest URL lives in (everything up to the last `/`). */
export function manifestDir(manifestUrl: string): string {
  return manifestUrl.replace(/\/[^/]*$/, '');
}

/** Parse + validate raw manifest JSON, throwing a descriptive error on a malformed shape. */
export function parseManifest(json: unknown): Manifest {
  if (!isRecord(json)) {
    throw new Error('manifest is not an object');
  }
  const { chunks, game, version } = json;
  if (typeof game !== 'string' || typeof version !== 'string') {
    throw new Error('manifest is missing game/version');
  }
  if (!isRecord(chunks)) {
    throw new Error('manifest.chunks is missing');
  }
  const parsed = {} as Record<GroupName, ChunkInfo[]>;
  for (const group of GROUP_NAMES) {
    const list = chunks[group];
    if (!Array.isArray(list)) {
      throw new Error(`manifest.chunks.${group} is not an array`);
    }
    parsed[group] = list.map((chunk, index) => parseChunk(chunk, `chunks.${group}[${index}]`));
  }

  const manifest: Manifest = { chunks: parsed, game, version };
  if (json.entries !== undefined) manifest.entries = parseEntries(json.entries, manifest);

  return manifest;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseChunk(value: unknown, where: string): ChunkInfo {
  if (!isRecord(value)) {
    throw new Error(`manifest ${where} is not an object`);
  }
  const { bytes, cached, entries, file, hash } = value;
  if (
    typeof bytes !== 'number' ||
    typeof cached !== 'boolean' ||
    typeof entries !== 'number' ||
    typeof file !== 'string' ||
    typeof hash !== 'string'
  ) {
    throw new Error(`manifest ${where} has invalid fields`);
  }

  return { bytes, cached, entries, file, hash };
}

function parseEntries(value: unknown, manifest: Manifest): Record<string, PackedEntry> {
  if (!isRecord(value)) throw new Error('manifest.entries is not an object');
  const chunks = new Map(allChunks(manifest).map((chunk) => [chunk.file, chunk]));
  const entries: Record<string, PackedEntry> = Object.create(null) as Record<string, PackedEntry>;
  for (const [name, entry] of Object.entries(value)) {
    if (!isRecord(entry) || !name || name.startsWith('/') || name.split('/').includes('..'))
      throw new Error(`manifest entry ${name} is invalid`);
    const { bytes, chunk, crc, method, offset, size } = entry;
    if (
      typeof chunk !== 'string' ||
      !chunks.has(chunk) ||
      ![bytes, crc, offset, size].every((number) => Number.isSafeInteger(number) && Number(number) >= 0) ||
      Number(crc) > 0xffffffff ||
      (method !== 0 && method !== 8) ||
      Number(offset) + Number(bytes) > chunks.get(chunk)!.bytes ||
      (method === 0 && bytes !== size)
    )
      throw new Error(`manifest entry ${name} has invalid range fields`);
    entries[name] = {
      bytes: Number(bytes),
      chunk,
      crc: Number(crc),
      method,
      offset: Number(offset),
      size: Number(size),
    };
  }

  return entries;
}
