import type { IfpAnimation } from '../parsers/binary/ifp';
import type { RWClump } from '../parsers/binary/types';
import type { TextureDictionary } from '../three/build-texture';
import type { ImgArchive } from './img-archive';

import { parseDff } from '../parsers/binary/dff';
import { parseIfp } from '../parsers/binary/ifp';
import { parseTxd } from '../parsers/binary/txd';
import { buildTextureMap } from '../three/build-texture';
import { ByteLru, type ByteLruStats } from './byte-lru';

/**
 * Parse models/textures out of the in-memory WIMG archive, cached by name.
 *
 * Synchronous (the archive is already downloaded), so there's no per-model
 * fetch/Suspense. A name absent from the archive (or unparseable) yields an
 * empty clump / empty texture map — it renders nothing instead of crashing.
 */
const EMPTY_CLUMP: RWClump = { atomics: [], frames: [], geometries: [] };

/**
 * Parsed clumps by `<model>.dff`, bounded by an estimated byte budget (oldest unused first). A Node tour of the whole
 * map (`heap-2026-10-23`) retained 11,300 clumps, about 290 MB of estimated JS heap, and it only grows with the
 * explored area; a dropped clump is simply re-parsed from the VFS bytes on the next request.
 */
export const DEFAULT_CLUMP_CACHE_BYTES = 128 * 1024 * 1024;
const clumpCache = new ByteLru<RWClump>(DEFAULT_CLUMP_CACHE_BYTES, clumpBytes);

/** Parsed IFP animation packages (zone object clips like `counxref.ifp`), by lowercased name. */
const ifpCache = new Map<string, IfpAnimation[]>();

/** A TXD's own (raw) parsed textures, by lowercased name (no extension). */
const ownTextureCache = new Map<string, TextureDictionary>();
/** A TXD's *resolved* textures — its own overlaid on its `txdp` parent chain — by lowercased name. */
const resolvedTextureCache = new Map<string, TextureDictionary>();
/** `txdp` parent links (lowercased child → parent). Empty until {@link setTxdParents}; then chains resolve. */
let txdParents = new Map<string, string>();

/** What the module-level parse caches hold (diagnostics for sustained-play runs; byte figures are estimates). */
export interface AssetCacheStats {
  clump: ByteLruStats;
  ifpPackages: number;
  /** Compressed/decoded texel bytes referenced by cached TXDs (own dictionaries; resolved ones share the same textures). */
  textureBytes: number;
  textureDictionaries: number;
  textures: number;
}

export function assetCacheStats(): AssetCacheStats {
  let textureBytes = 0;
  let textures = 0;
  for (const dictionary of ownTextureCache.values()) {
    for (const texture of dictionary.values()) {
      textures++;
      const mipmaps = (texture as { mipmaps?: { data?: { byteLength: number } }[] }).mipmaps;
      const image = (texture as { image?: { data?: { byteLength: number } } }).image;
      if (mipmaps !== undefined && mipmaps.length > 0) {
        for (const mip of mipmaps) textureBytes += mip.data?.byteLength ?? 0;
      } else textureBytes += image?.data?.byteLength ?? 0;
    }
  }

  return {
    clump: clumpCache.stats(),
    ifpPackages: ifpCache.size,
    textureBytes,
    textureDictionaries: ownTextureCache.size,
    textures,
  };
}

/**
 * Estimated retained bytes of a parsed clump. Calibrated on 4000 real world DFFs parsed in Node
 * (`heap-2026-10-23/logs/clump-calib.json`; JS heap + arrayBuffers measured per 100-clump chunk): typed arrays are
 * counted at their byteLength, and the JS objects around them per item below. With these constants the estimate is
 * 0.99x of the measured total over all 4000 clumps and within 0.95-1.05x for every 100-clump chunk (the previous
 * 48 bytes per triangle and nothing else was 0.74x, down to 0.54x).
 */
const BYTES_PER_TRIANGLE = 64; // {a, b, c, materialIndex} object + its array slot
const BYTES_PER_MATERIAL = 300;
const BYTES_PER_GEOMETRY = 500;
const BYTES_PER_FRAME_OR_ATOMIC = 200;
const BYTES_PER_CLUMP = 2000;

export function clumpBytes(clump: RWClump): number {
  if (clump.geometries.length === 0) {
    return 0; // a model the archive lacks (EMPTY_CLUMP): a negative lookup, never charged against the budget
  }
  let bytes = BYTES_PER_CLUMP + (clump.frames.length + clump.atomics.length) * BYTES_PER_FRAME_OR_ATOMIC;
  for (const geometry of clump.geometries) {
    bytes += BYTES_PER_GEOMETRY + geometry.materials.length * BYTES_PER_MATERIAL;
    bytes += geometry.positions.byteLength + (geometry.normals?.byteLength ?? 0);
    bytes += (geometry.prelitColors?.byteLength ?? 0) + (geometry.nightColors?.byteLength ?? 0);
    for (const layer of geometry.uvLayers) bytes += layer.byteLength;
    bytes += geometry.triangles.length * BYTES_PER_TRIANGLE;
  }

  return bytes;
}

export function getClump(archive: ImgArchive, modelName: string): RWClump {
  const key = `${modelName.toLowerCase()}.dff`;
  let clump = clumpCache.get(key);
  if (!clump) {
    clump = parseOrEmpty(archive.get(key), parseDff, EMPTY_CLUMP);
    clumpCache.set(key, clump);
  }

  return clump;
}

/** An IFP package's animations (e.g. the zone object clips a map model's IDE `anim` row names),
 *  cached by name. Absent/unparseable yields an empty list — the object renders static. */
export function getIfp(archive: ImgArchive, ifpName: string): IfpAnimation[] {
  const key = ifpName.toLowerCase();
  let animations = ifpCache.get(key);
  if (!animations) {
    animations = parseOrEmpty(archive.get(`${key}.ifp`), parseIfp, []);
    ifpCache.set(key, animations);
  }

  return animations;
}

/** A TXD's resolved textures: its own, overlaid on its `txdp` parent chain (child wins), cached by name. */
export function getTextures(archive: ImgArchive, txdName: string): TextureDictionary {
  const name = txdName.toLowerCase();
  let resolved = resolvedTextureCache.get(name);
  if (!resolved) {
    resolved = resolveTxdChain(name, (n) => ownTextures(archive, n), txdParents);
    resolvedTextureCache.set(name, resolved);
  }

  return resolved;
}

/**
 * Walk a TXD's `txdp` parent chain, overlaying each child's own textures on its parent's so the **child
 * wins** (the inheritance the optimized map relies on). Pure — `ownOf` supplies each TXD's own map — and
 * cycle-guarded; the caller ({@link getTextures}) memoizes the final per-name result. An empty/absent parent
 * map (or missing parent TXD) collapses to just the child, so it's a no-op on self-contained archives.
 */
export function resolveTxdChain(
  name: string,
  ownOf: (name: string) => TextureDictionary,
  parents: Map<string, string>,
  seen = new Set<string>(),
): TextureDictionary {
  const own = ownOf(name);
  const parent = parents.get(name);
  if (!parent || parent === name || seen.has(parent)) {
    return own;
  }
  seen.add(name); // guard cycles in the parent chain
  const inherited = resolveTxdChain(parent, ownOf, parents, seen);

  return inherited.size > 0 ? new Map([...inherited, ...own]) : own;
}

/** Change the clump cache budget (drops the oldest entries that no longer fit). */
export function setClumpCacheBudget(bytes: number): void {
  clumpCache.resize(bytes);
}

/**
 * Install the `txdp` parent map (from {@link MapDefinitions}). A child TXD then inherits any texture it
 * lacks from its parent (recursively). Clears the resolved cache so existing maps pick up the new chains.
 * No-op effect when empty (stock archives are self-contained), so it's always safe to call.
 */
export function setTxdParents(parents: Map<string, string>): void {
  txdParents = parents;
  resolvedTextureCache.clear();
}

/** Parse one `<name>.txd` into its own texture map (empty if absent/unparseable), cached by name. */
function ownTextures(archive: ImgArchive, name: string): TextureDictionary {
  let textures = ownTextureCache.get(name);
  if (!textures) {
    textures = parseOrEmpty(archive.get(`${name}.txd`), (buffer) => buildTextureMap(parseTxd(buffer)), new Map());
    ownTextureCache.set(name, textures);
  }

  return textures;
}

function parseOrEmpty<T>(buffer: ArrayBuffer | null, parse: (buffer: ArrayBuffer) => T, empty: T): T {
  if (!buffer) {
    return empty;
  }
  try {
    return parse(buffer);
  } catch {
    return empty;
  }
}
