import { describe, expect, it, vi } from 'vitest';

import { createTextMeasurer, type MeasureContext } from './text-measure';

function context(): { calls: string[]; ctx: MeasureContext } {
  const calls: string[] = [];
  const ctx: MeasureContext = {
    font: '',
    measureText(text: string) {
      calls.push(`${ctx.font}|${text}`);

      return { width: text.length * (ctx.font.includes('bold') ? 9 : 7) };
    },
  };

  return { calls, ctx };
}

describe('createTextMeasurer width memory', () => {
  describe('negative cases', () => {
    it('never answers a different font or text from memory', () => {
      const { calls, ctx } = context();
      const measure = createTextMeasurer(() => ctx);
      expect(measure('abc', '10px Arial')).toBe(21);
      expect(measure('abc', 'bold 10px Arial')).toBe(27);
      expect(measure('abcd', '10px Arial')).toBe(28);
      expect(measure('abc', '10px Arial')).toBe(21);
      expect(calls).toEqual(['10px Arial|abc', 'bold 10px Arial|abc', '10px Arial|abcd']);
    });

    it('forgets everything when the page reports its fonts finished loading (a fallback-face width must not stick)', () => {
      const { calls, ctx } = context();
      let forget: () => void = () => undefined;
      const measure = createTextMeasurer(
        () => ctx,
        (callback) => {
          forget = callback;
        },
      );
      measure('abc', '10px Pricedown');
      measure('abc', '10px Pricedown');
      expect(calls).toHaveLength(1);
      forget();
      measure('abc', '10px Pricedown');
      expect(calls).toHaveLength(2);
    });

    it('keeps 0 for the empty string and for a missing context, and does not remember a missing context', () => {
      const make = vi.fn((): MeasureContext | null => null);
      const measure = createTextMeasurer(make);
      expect(measure('', 'x')).toBe(0);
      expect(measure('a', 'x')).toBe(0);
      expect(measure('a', 'x')).toBe(0);
      expect(make).toHaveBeenCalledTimes(1); // context creation is attempted once, like before
    });

    it('stays correct when the memory fills up and is dropped (bounded)', () => {
      const { ctx } = context();
      const measure = createTextMeasurer(() => ctx);
      for (let i = 0; i < 5000; i++) expect(measure(`line ${i}`, '10px Arial')).toBe(`line ${i}`.length * 7);
      for (let i = 0; i < 5000; i += 7) expect(measure(`line ${i}`, '10px Arial')).toBe(`line ${i}`.length * 7);
    });
  });

  describe('positive cases', () => {
    it('measures each (font, text) pair once, however often it is asked', () => {
      const { calls, ctx } = context();
      const measure = createTextMeasurer(() => ctx);
      for (let i = 0; i < 100; i++) {
        measure('WWW.STUNT-EARTH.COM', 'bold 11px Arial');
        measure('Next', 'bold 11px Arial');
      }
      expect(calls).toEqual(['bold 11px Arial|WWW.STUNT-EARTH.COM', 'bold 11px Arial|Next']);
    });

    it('returns exactly what the context measures (no rounding or scaling)', () => {
      const ctx: MeasureContext = { font: '', measureText: () => ({ width: 33.3333333 }) };
      expect(createTextMeasurer(() => ctx)('abc', '10px x')).toBe(33.3333333);
    });
  });
});
