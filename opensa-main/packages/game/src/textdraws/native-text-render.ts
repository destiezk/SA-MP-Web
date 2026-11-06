import type { TextLine } from './text-lines';
import type { TextdrawRun } from './textdraw-model';

import { BoundedCache } from './bounded-cache';
import {
  createNativeFont,
  type FontsDat,
  nativeCanDraw,
  type NativeFont,
  type NativeTextureSource,
  renderNativeText,
} from './native-font';
import { TEXTDRAW_FONT } from './types';

/** What the host keeps and the layer subscribes to (the `AsyncImageResolver` pattern). */
export interface LazyNativeTextRenderer {
  render: NativeTextRenderFn;
  subscribe(onChange: () => void): () => void;
}

/** A rendered textdraw bitmap: a PNG data URL plus its anchor offset in CSS px. */
export interface NativeTextGlyphs {
  height: number;
  /** Px from the bitmap's top edge to the last line's ink bottom (the `PrintStringFromBottom` anchor). */
  inkBottomPx: number;
  /** The bitmap's line pitch in px (native `GetHeight`, not the web slot's approximation). */
  lineHeightPx: number;
  /** Px from the bitmap's left edge to the text anchor (alignment included). */
  originX: number;
  /** Px from the bitmap's top edge to the first line's quad top. */
  originY: number;
  url: string;
  width: number;
}

export type NativeTextRenderFn = (request: NativeTextRequest) => NativeTextGlyphs | null;

/**
 * The throwaway request the warm-up effects feed the renderer (textdraw layer, HUD): while the atlas
 * is still loading it only triggers the (idempotent) load kick, and once ready it answers null
 * without drawing anything (a zero `letterY` short-circuits the bitmap). Never a real draw.
 */
export const WARM_NATIVE_REQUEST: NativeTextRequest = {
  align: 'left',
  alpha: 1,
  colorRgb: 0,
  dropAlpha: 0,
  dropRgb: 0,
  edge: 0,
  letterX: 0,
  letterY: 0,
  lines: [],
  proportional: true,
  shadow: 0,
  style: 0,
  viewport: { height: 0, width: 0 },
};

/**
 * The wiring half of `native-font.ts`: turns the overlay's already-broken
 * layout lines into a cached rasterized bitmap URL (the native atlas glyphs),
 * on demand. Everything about the glyphs is the prototype's (see
 * samp-web/docs/NATIVE_EVIDENCE.md#native-fonts-2026-10-23): advances default to `ink-cyrillic` (the
 * shipped FONTS.DAT does not describe the 2017 atlas everywhere), with
 * `ink-all` for the sub-font styles (MENU/PRICEDOWN) whose DAT widths overlap.
 *
 * The renderer is LAZY: the first `render` call kicks the one texture load
 * (`models/fonts.txd`, one ranged chunk fetch) and answers null until it
 * resolves — the overlay keeps its web-font path for those draws and
 * re-renders natively when {@link createLazyNativeTextRenderer}'s subscriber
 * fires (the sprite resolver's established pattern). A failed or missing load
 * is permanent: every draw stays on the web font, exactly like a null atlas in
 * the prototype's tests.
 */
export interface NativeTextRequest {
  /** Line alignment inside the draw (baked into the bitmap's `originX`). */
  align: 'center' | 'left' | 'right';
  /** Letter-colour alpha (0..1; per-run colours override the RGB, not this). */
  alpha: number;
  colorRgb: number;
  dropAlpha: number;
  /** Shadow/outline colour (the draw's `BackgroundColour` RGB). */
  dropRgb: number;
  /** Outline size (`Outline`) — 0 = none; a non-zero edge disables the shadow. */
  edge: number;
  /** `LetterSize.x` (CFont `m_Scale.x`). */
  letterX: number;
  /** `LetterSize.y` (CFont `m_Scale.y` = LetterSize.y / 2). */
  letterY: number;
  /** The overlay's already-broken visual lines (`breakIntoLines` output). */
  lines: readonly TextLine[];
  proportional: boolean;
  /** Shadow size (`Shadow`) — only drawn when `edge` is 0. */
  shadow: number;
  style: number;
  viewport: { height: number; width: number };
}

/** A canvas that can hand its bitmap back as a URL (`HTMLCanvasElement` / `OffscreenCanvas` + convertToBlob are both fine). */
export interface UrlCanvas {
  getContext(kind: '2d'): null | {
    createImageData(width: number, height: number): { data: Uint8ClampedArray };
    putImageData(image: unknown, x: number, y: number): void;
  };
  toDataURL(type: 'image/png'): string;
}

/** The advance mode of a style: the sub-font faces need their ink or their letters collide. */
export function advanceModeOf(style: number): 'dat' | 'ink-all' | 'ink-cyrillic' {
  return style === TEXTDRAW_FONT.MENU || style === TEXTDRAW_FONT.PRICEDOWN ? 'ink-all' : 'ink-cyrillic';
}

/**
 * Build the lazy renderer. `loadTextures` runs once, on the first render call;
 * `makeCanvas` is the URL seam (a DOM canvas in the app, a fake in tests).
 */
export function createLazyNativeTextRenderer(deps: {
  advanceOf?: (style: number) => 'dat' | 'ink-all' | 'ink-cyrillic';
  cacheLimits?: { maxEntries: number; maxWeight: number };
  dat: FontsDat;
  loadTextures: () => Promise<NativeTextureSource | null>;
  makeCanvas: (width: number, height: number) => UrlCanvas;
}): LazyNativeTextRenderer {
  const subscribers = new Set<() => void>();
  const cache = new BoundedCache<NativeTextGlyphs>(
    deps.cacheLimits ?? { maxEntries: 256, maxWeight: 32 * 1024 * 1024 },
  );
  const fonts = new Map<number, NativeFont | null>();
  let phase: 'failed' | 'idle' | 'loading' | 'ready' = 'idle';
  let textures: NativeTextureSource | null = null;

  const notify = (): void => {
    for (const subscriber of subscribers) {
      subscriber();
    }
  };
  const kick = (): void => {
    if (phase !== 'idle') {
      return;
    }
    phase = 'loading';
    deps
      .loadTextures()
      .then((loaded) => {
        textures = loaded;
        phase = loaded === null ? 'failed' : 'ready';
        notify();
      })
      .catch(() => {
        phase = 'failed';
        notify();
      });
  };

  return {
    render(request) {
      if (phase !== 'ready') {
        kick();

        return null;
      }
      const runs = flattenLines(request.lines);
      if (!runsCanBeDrawnNatively(runs)) {
        return null;
      }
      let font = fonts.get(request.style);
      if (font === undefined) {
        font = createNativeFont(request.style, {
          advance: deps.advanceOf?.(request.style) ?? advanceModeOf(request.style),
          dat: deps.dat,
          textures: textures!,
        });
        fonts.set(request.style, font);
      }
      if (font === null) {
        return null; // atlas missing for this style (remembered): web font forever
      }
      const key = keyOf(request);
      const cached = cache.get(key);
      if (cached !== undefined) {
        return cached;
      }
      const bitmap = renderNativeText(font, runs, {
        align: request.align,
        alpha: request.alpha,
        color: request.colorRgb,
        dropAlpha: request.dropAlpha,
        dropColor: request.dropRgb,
        edge: request.edge,
        proportional: request.proportional,
        pxPerUnitX: request.viewport.width / 640,
        pxPerUnitY: request.viewport.height / 448,
        scaleX: request.letterX,
        scaleY: request.letterY / 2,
        shadow: request.shadow,
        style: request.style,
      });
      if (bitmap.textWidthPx <= 0) {
        return null; // nothing inked (the overlay's textWidth guard makes this unreachable, kept defensive)
      }
      const canvas = deps.makeCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d');
      if (context === null) {
        return null;
      }
      const image = context.createImageData(bitmap.width, bitmap.height);
      image.data.set(bitmap.data);
      context.putImageData(image, 0, 0);
      const glyphs: NativeTextGlyphs = {
        height: bitmap.height,
        inkBottomPx: bitmap.inkBottomPx,
        lineHeightPx: bitmap.lineHeightPx,
        originX: bitmap.originX,
        originY: bitmap.originY,
        url: canvas.toDataURL('image/png'),
        width: bitmap.width,
      };
      cache.set(key, glyphs, glyphs.url.length);

      return glyphs;
    },
    subscribe(onChange) {
      subscribers.add(onChange);

      return (): void => {
        subscribers.delete(onChange);
      };
    },
  };
}

/**
 * Merge a line list back into renderable runs: adjacent same-colour text runs
 * join (`breakIntoLines` emits one run per character, and the cache key stays
 * compact), a newline run separates the lines.
 */
export function flattenLines(lines: readonly TextLine[]): TextdrawRun[] {
  const runs: TextdrawRun[] = [];
  const push = (run: TextdrawRun): void => {
    const last = runs[runs.length - 1];
    if (run.kind === 'text' && last?.kind === 'text' && last.color === run.color) {
      last.text += run.text;

      return;
    }
    // Clone text runs: the layout's run objects are shared (its cache is
    // read-only) and the merge above would grow one in place.
    runs.push(run.kind === 'text' ? { color: run.color, kind: 'text', text: run.text } : run);
  };
  for (const line of lines) {
    if (runs.length > 0) {
      runs.push({ kind: 'newline' });
    }
    for (const run of line.runs) {
      push(run);
    }
  }

  return runs;
}

/** Stable identity of a request: every field the bitmap depends on (viewport size, not the object). */
function keyOf(request: NativeTextRequest): string {
  const runs = flattenLines(request.lines).map((run) =>
    run.kind === 'newline' ? 'n' : run.kind === 'key' ? `k:${run.name}` : `t${run.color ?? ''}:${run.text}`,
  );

  return JSON.stringify([
    request.align,
    request.alpha,
    request.colorRgb,
    request.dropAlpha,
    request.dropRgb,
    request.edge,
    request.letterX,
    request.letterY,
    request.proportional,
    request.shadow,
    request.style,
    Math.round(request.viewport.width),
    Math.round(request.viewport.height),
    runs,
  ]);
}

/** Encodable check over the flattened runs (key tokens draw as `[NAME]`, always ASCII). */
function runsCanBeDrawnNatively(runs: readonly TextdrawRun[]): boolean {
  for (const run of runs) {
    if (run.kind === 'text' && !nativeCanDraw(run.text)) {
      return false;
    }
  }

  return true;
}
