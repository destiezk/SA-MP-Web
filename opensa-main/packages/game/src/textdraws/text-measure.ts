/** A 2D context's measuring surface (structural, so tests inject a fake). */
export interface MeasureContext {
  font: string;
  measureText(text: string): { width: number };
}

/**
 * Browser text measurement seam: the advance width in CSS px of `text` set in a
 * CSS `font` shorthand. Lets the overlay stretch a web-font line to the native
 * FONTS.DAT width (the web faces are not the SA glyph shapes, and `LetterSize.x`
 * would otherwise be ignored). Null measurers (tests, no canvas) skip the fit.
 */
export type TextMeasurer = (text: string, font: string) => number;

/** The real thing: one off-DOM canvas context, created on first use. */
export function createCanvasTextMeasurer(): null | TextMeasurer {
  if (typeof document === 'undefined') {
    return null;
  }

  return createTextMeasurer(
    () => document.createElement('canvas').getContext('2d'),
    (forget) => document.fonts?.addEventListener?.('loadingdone', forget),
  );
}

/** Measured widths kept per measurer; past this the memory is dropped and refilled (screens use a few dozen distinct lines). */
const MEASURE_CACHE_LIMIT = 2048;

/**
 * Wrap a lazily created canvas context; null when none can be made (non-DOM
 * environments). Width of the empty string is 0 without touching the canvas.
 *
 * Widths are remembered per (font, text): the same line is measured on every textdraw render, and each `measureText` call
 * sets `context.font` (a CSS font parse) and allocates a `TextMetrics`. A width depends only on those two strings and on which
 * fonts are loaded, so `watchFonts` hands over a callback that drops the memory when the page's fonts finish loading (a width
 * measured in the fallback face would otherwise stay forever).
 */
export function createTextMeasurer(
  makeContext: () => MeasureContext | null,
  watchFonts?: (forget: () => void) => void,
): TextMeasurer {
  let context: MeasureContext | null | undefined;
  const widths = new Map<string, Map<string, number>>();
  let remembered = 0;
  watchFonts?.(() => {
    widths.clear();
    remembered = 0;
  });

  return (text, font) => {
    if (text === '') {
      return 0;
    }
    let byText = widths.get(font);
    const known = byText?.get(text);
    if (known !== undefined) {
      return known;
    }
    if (context === undefined) {
      context = makeContext();
    }
    if (context === null) {
      return 0;
    }
    context.font = font;
    const width = context.measureText(text).width;
    if (remembered >= MEASURE_CACHE_LIMIT) {
      widths.clear();
      remembered = 0;
      byText = undefined;
    }
    if (byText === undefined) {
      byText = new Map();
      widths.set(font, byText);
    }
    byText.set(text, width);
    remembered++;

    return width;
  };
}

/**
 * The factor that stretches a line measured at `measuredPx` to `targetPx`,
 * bounded so a missing font or a degenerate measure can never blow a label up
 * or flatten it (1 = leave alone).
 */
export function fitScaleOf(targetPx: number, measuredPx: number): number {
  if (!Number.isFinite(measuredPx) || !Number.isFinite(targetPx) || measuredPx <= 0 || targetPx <= 0) {
    return 1;
  }

  return Math.min(Math.max(targetPx / measuredPx, 0.01), 3);
}
