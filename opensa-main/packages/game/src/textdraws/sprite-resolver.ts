import type { SpriteResolver } from './textdraw-overlay';
import type { TextdrawColour } from './types';

import { BoundedCache } from './bounded-cache';
import { solidSpriteResolver } from './solid-sprites';

/**
 * CSS value that draws nothing. A resolver returns it for "known to be empty
 * right now" (still loading, unknown texture, load failure): the overlay then
 * renders the bare frame with NO placeholder text, so the raw `txd:texture`
 * name never reaches the screen. (`null` keeps the dev placeholder.)
 */
export const HIDDEN_IMAGE = 'none';

/** A resolver whose answer can change later (a load finished): the layer re-renders on `subscribe` callbacks. */
export interface AsyncImageResolver extends SpriteResolver {
  dispose(): void;
  /** Counters for diagnostics (`window.__opensaTextdrawImages`). */
  stats?(): object;
  subscribe(listener: () => void): () => void;
}

/** Encodes a raster as a `data:image/...` URL (browser: canvas); null on failure. */
export type SpriteEncoder = (raster: SpriteRaster) => null | string;

/** Top-left origin, row-major RGBA — the shape of the radar's `RadarRaster`. */
export interface SpriteRaster {
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly width: number;
}

export interface SpriteResolverOptions {
  /**
   * Starts queued loads OUTSIDE the current call stack (default `setTimeout(0)`). The resolver is called while React
   * renders, and a loader may synchronously report progress to the app (`fs.ensure` status): starting it inline is a
   * setState-during-render ("Cannot update a component while rendering a different component").
   */
  defer?: (callback: () => void) => void;
  encode: SpriteEncoder;
  /** A loaded TXD unused for this long may be evicted over the soft cap. Default 5000 ms. */
  idleMs?: number;
  loadTxd: SpriteTxdLoader;
  /** Loads running at once / waiting. Defaults 2 / 64 (beyond that a name is hidden and retried on a later render). */
  maxConcurrentLoads?: number;
  maxImageChars?: number;
  /** Tinted data-URL cache: entry count / total characters. Defaults 128 / 24 Mi chars. */
  maxImages?: number;
  /** Never-seen names admitted per second (DoS bound). Default 64. */
  maxNewNamesPerSecond?: number;
  maxQueuedLoads?: number;
  /** Decoded-raster byte cap. Default 16 MiB. */
  maxRasterBytes?: number;
  /** Rejected loads before a name is permanently skipped. Default 3. */
  maxRetries?: number;
  /** Loaded TXDs kept once idle (soft cap; in-use ones may exceed it up to 4x). Default 16. */
  maxTxds?: number;
  now?: () => number;
  /** A failed TXD is retried at most once per this many ms. Default 30 000. */
  retryAfterMs?: number;
  setTimer?: (callback: () => void, ms: number) => unknown;
}

/** A loaded TXD: decodes one texture (lowercase name) on demand, null when absent/undecodable. */
export interface SpriteTxd {
  raster(textureName: string): null | SpriteRaster;
}

/** Loads a TXD by its lowercase script name (`ld_pool`). Null/reject = not available. */
export type SpriteTxdLoader = (txdName: string) => Promise<null | SpriteTxd>;

interface ParsedSprite {
  texture: string;
  txd: string;
}

const NAME_PATTERN = /^[a-z0-9_\-. ]+$/;
const MAX_PART_LENGTH = 64;
const MIB = 1024 * 1024;

/**
 * General style-4 sprite resolver. Order: the seven flat-colour fast paths
 * (`solid-sprites.ts`, no load), then the TXD path: lazy one-load-per-TXD,
 * bounded caches, tinted by `LetterColour`, nothing drawn (never the raw name)
 * for malformed names, unknown TXD/texture, pending loads and failures.
 * While a load is pending the resolver returns {@link HIDDEN_IMAGE} and calls
 * its subscribers when the load settles, so the layer re-renders once.
 */
export function createSpriteResolver(options: SpriteResolverOptions): AsyncImageResolver {
  const now = options.now ?? Date.now;
  const defer = options.defer ?? ((callback: () => void): void => void setTimeout(callback, 0));
  const setTimer = options.setTimer ?? ((callback: () => void, ms: number): unknown => setTimeout(callback, ms));
  const counters = { failures: 0, loads: 0 };
  let pumpScheduled = false;
  const retryAfterMs = options.retryAfterMs ?? 30_000;
  const maxConcurrent = Math.max(1, options.maxConcurrentLoads ?? 2);
  const maxQueued = Math.max(0, options.maxQueuedLoads ?? 64);
  const maxTxds = Math.max(1, options.maxTxds ?? 16);
  const hardMaxTxds = maxTxds * 4;
  const idleMs = options.idleMs ?? 5000;
  const maxNewNamesPerSecond = Math.max(1, options.maxNewNamesPerSecond ?? 64);
  const maxRetries = Math.max(1, options.maxRetries ?? 3);
  /** Loaded TXDs, least recently used first. Failed names are NOT kept here, so ready entries can never evict them. */
  const ready = new Map<string, { lastUsed: number; txd: SpriteTxd }>();
  /** Names with a load queued or running. */
  const loadingNames = new Set<string>();
  /**
   * Failed names, in their own LRU far above the number of textdraws a server can show (2048 + 256), so a screenful of
   * absent TXDs can never evict each other and be re-asked forever. `null` from the loader = the TXD does not exist
   * (permanent); a rejected load is transient (retry with growing delay, then permanent).
   */
  const failures = new BoundedCache<{ count: number; permanent: boolean; retryAt: number }>({
    maxEntries: 4096,
    maxWeight: 4096,
  });
  const rasters = new BoundedCache<SpriteRaster>({
    maxEntries: 512,
    maxWeight: options.maxRasterBytes ?? 16 * MIB,
  });
  const images = new BoundedCache<string>({
    maxEntries: options.maxImages ?? 128,
    maxWeight: options.maxImageChars ?? 24 * MIB,
  });
  const queue: string[] = [];
  const listeners = new Set<() => void>();
  let running = 0;
  let disposed = false;
  let retryTimer: null | { at: number } = null;
  let windowStart = 0;
  let windowCount = 0;

  const notify = (): void => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  /** DoS bound: only this many never-seen names may start loading per second (the rest stay hidden, untracked). */
  const admitNewName = (): boolean => {
    const at = now();
    if (at - windowStart >= 1000 || at < windowStart) {
      windowStart = at;
      windowCount = 0;
    }
    if (windowCount >= maxNewNamesPerSecond) {
      return false;
    }
    windowCount += 1;

    return true;
  };

  /** One retry timer in total: when it fires the layer re-asks once, and names whose window passed reload. */
  const armRetry = (at: number): void => {
    if (disposed || (retryTimer !== null && retryTimer.at <= at)) {
      return;
    }
    const mine = { at };
    retryTimer = mine;
    setTimer(
      () => {
        if (retryTimer === mine) {
          retryTimer = null;
          if (!disposed) {
            notify();
          }
        }
      },
      Math.max(0, at - now()) + 1,
    );
  };

  /** Soft cap: drop least-recently-used entries unused for `idleMs`; hard cap: drop the oldest regardless. */
  const evictReady = (): void => {
    const at = now();
    for (const [name, entry] of ready) {
      if (ready.size <= maxTxds) {
        return;
      }
      if (at - entry.lastUsed >= idleMs || ready.size > hardMaxTxds) {
        ready.delete(name);
      }
    }
  };

  const touch = (name: string): void => {
    const entry = ready.get(name);
    if (entry !== undefined) {
      entry.lastUsed = now();
      ready.delete(name);
      ready.set(name, entry);
    }
  };

  const settle = (name: string, txd: null | SpriteTxd, errored: boolean): void => {
    running -= 1;
    loadingNames.delete(name);
    if (disposed) {
      return;
    }
    if (txd === null) {
      counters.failures += 1;
      const previous = failures.get(name);
      const count = (previous?.count ?? 0) + 1;
      const permanent = !errored || count >= maxRetries;
      const retryAt = now() + retryAfterMs * count;
      failures.set(name, { count, permanent, retryAt }, 1);
      if (!permanent) {
        armRetry(retryAt);
      }
      pump();

      return; // nothing visible changed (a failed sprite draws nothing): no notify, no re-render
    }
    failures.delete(name);
    ready.set(name, { lastUsed: now(), txd });
    evictReady();
    pump();
    notify();
  };

  /** Called from render paths: start loads on a later turn, once per burst. */
  const schedulePump = (): void => {
    if (pumpScheduled || disposed) {
      return;
    }
    pumpScheduled = true;
    defer(() => {
      pumpScheduled = false;
      pump();
    });
  };

  function pump(): void {
    while (!disposed && running < maxConcurrent && queue.length > 0) {
      const name = queue.shift() as string;
      running += 1;
      counters.loads += 1;
      let started: Promise<null | SpriteTxd>;
      try {
        started = options.loadTxd(name);
      } catch {
        started = Promise.reject(new Error('loadTxd threw'));
      }
      void started.then(
        (txd) => settle(name, txd, false),
        () => settle(name, null, true),
      );
    }
  }

  /** The TXD if ready; otherwise queues (at most one) load and returns null. */
  const txdFor = (name: string): null | SpriteTxd => {
    const known = ready.get(name);
    if (known !== undefined) {
      touch(name);

      return known.txd;
    }
    if (loadingNames.has(name)) {
      return null;
    }
    const failure = failures.get(name);
    if (failure !== undefined) {
      if (failure.permanent || now() < failure.retryAt) {
        return null;
      }
    } else if (!admitNewName()) {
      return null;
    }
    if (queue.length >= maxQueued) {
      return null; // saturated: hide now, a later render asks again
    }
    loadingNames.add(name);
    queue.push(name);
    schedulePump();

    return null;
  };

  const rasterFor = (parsed: ParsedSprite, txd: SpriteTxd): null | SpriteRaster => {
    const key = `${parsed.txd}:${parsed.texture}`;
    const cached = rasters.get(key);
    if (cached !== undefined) {
      return cached;
    }
    let raster: null | SpriteRaster = null;
    try {
      raster = txd.raster(parsed.texture);
    } catch {
      raster = null;
    }
    if (
      raster === null ||
      raster.width <= 0 ||
      raster.height <= 0 ||
      raster.pixels.length < raster.width * raster.height * 4
    ) {
      return null;
    }
    rasters.set(key, raster, raster.pixels.length);

    return raster;
  };

  const resolver = ((view): string => {
    if (disposed) {
      return HIDDEN_IMAGE;
    }
    const parsed = parseSpriteName(view.text);
    if (parsed === null) {
      return HIDDEN_IMAGE;
    }
    const solid = solidSpriteResolver(view);
    if (solid !== null) {
      return solid;
    }
    const tint = view.draw.LetterColour;
    const imageKey = `${parsed.txd}:${parsed.texture}|${tint.r},${tint.g},${tint.b},${tint.a}`;
    const hit = images.get(imageKey);
    if (hit !== undefined) {
      touch(parsed.txd); // a TXD whose images are cached is still in use

      return hit;
    }
    const txd = txdFor(parsed.txd);
    if (txd === null) {
      return HIDDEN_IMAGE;
    }
    const raster = rasterFor(parsed, txd);
    if (raster === null) {
      return HIDDEN_IMAGE;
    }
    let css: null | string = null;
    try {
      const encoded = options.encode(tintRaster(raster, tint));
      css = encoded === null ? null : cssUrlOf(encoded);
    } catch {
      css = null;
    }
    const value = css ?? HIDDEN_IMAGE;
    images.set(imageKey, value, value.length);

    return value;
  }) as AsyncImageResolver;

  resolver.subscribe = (listener) => {
    listeners.add(listener);

    return (): void => {
      listeners.delete(listener);
    };
  };
  resolver.stats = (): Record<string, number> => ({
    ...counters,
    failed: failures.size,
    imageChars: images.weight,
    images: images.size,
    queued: queue.length,
    rasterBytes: rasters.weight,
    ready: ready.size,
    running,
  });
  resolver.dispose = (): void => {
    disposed = true;
    listeners.clear();
    queue.length = 0;
    ready.clear();
    loadingNames.clear();
    failures.clear();
    rasters.clear();
    images.clear();
  };

  return resolver;
}

/** CSS `url()` of an encoded image, or null when the string could break out of it. */
export function cssUrlOf(encoded: string): null | string {
  if (!/^data:image\/[a-z0-9.+-]+[;,]/i.test(encoded) || /["\\\n\r)]/.test(encoded)) {
    return null;
  }

  return `url("${encoded}")`;
}

/**
 * Split a script sprite reference `txd:texture` (case-insensitive, whitespace
 * trimmed) into lowercase parts. Null for anything that is not exactly two
 * non-empty, path-free names — the name is later used to pick a file, so
 * separators and `..` are rejected outright.
 */
export function parseSpriteName(text: string): null | ParsedSprite {
  const parts = text.trim().toLowerCase().split(':');
  if (parts.length !== 2) {
    return null;
  }
  const [txd, texture] = parts.map((part) => part.trim());
  for (const part of [txd, texture]) {
    if (part.length === 0 || part.length > MAX_PART_LENGTH || !NAME_PATTERN.test(part) || part.startsWith('.')) {
      return null;
    }
  }

  return { texture, txd };
}

/**
 * Multiply every channel by the tint channel / 255 — what the native sprite
 * draw does: `CSprite2d::Draw(rect, colour)` puts the one colour on all four
 * vertices (gta-reversed `Sprite2d.cpp` `Draw` → `SetVertices`), and the
 * fixed-function pipeline modulates texture by vertex colour (RECOLLECTION of
 * the RW default; the texture-function state is not set in that file). The
 * alpha channel is modulated too. SA-MP feeding `LetterColour` as that colour
 * is the documented `TextDrawColor` behaviour (recollection).
 */
export function tintRaster(raster: SpriteRaster, tint: TextdrawColour): SpriteRaster {
  if (tint.r === 255 && tint.g === 255 && tint.b === 255 && tint.a === 255) {
    return raster;
  }
  const out = new Uint8ClampedArray(raster.pixels.length);
  for (let i = 0; i + 3 < out.length; i += 4) {
    out[i] = Math.round((raster.pixels[i] * tint.r) / 255);
    out[i + 1] = Math.round((raster.pixels[i + 1] * tint.g) / 255);
    out[i + 2] = Math.round((raster.pixels[i + 2] * tint.b) / 255);
    out[i + 3] = Math.round((raster.pixels[i + 3] * tint.a) / 255);
  }

  return { height: raster.height, pixels: out, width: raster.width };
}

/**
 * Browser encoder: RGBA raster -> PNG data URL through a 2D canvas. Null when
 * there is no DOM (tests/SSR) or the canvas refuses (tainted/oversized).
 */
export const canvasSpriteEncoder: SpriteEncoder = (raster) => {
  if (typeof document === 'undefined') {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = raster.width;
  canvas.height = raster.height;
  const context = canvas.getContext('2d');
  if (context === null) {
    return null;
  }
  const data = context.createImageData(raster.width, raster.height);
  data.data.set(raster.pixels);
  context.putImageData(data, 0, 0);

  return canvas.toDataURL('image/png');
};
