import { describe, expect, it, vi } from 'vitest';

import { createCanvasTextMeasurer, createTextMeasurer, fitScaleOf, type MeasureContext } from './text-measure';

describe('createTextMeasurer', () => {
  describe('negative cases', () => {
    it('measures the empty string as 0 without creating a context', () => {
      const make = vi.fn((): MeasureContext | null => null);

      expect(createTextMeasurer(make)('', 'bold 10px Arial')).toBe(0);
      expect(make).not.toHaveBeenCalled();
    });

    it('measures 0 when no context can be created', () => {
      expect(createTextMeasurer(() => null)('abc', '10px Arial')).toBe(0);
    });

    it('has no canvas measurer outside a DOM', () => {
      expect(createCanvasTextMeasurer()).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('sets the font on the context and returns its measured width, creating the context once', () => {
      const context: MeasureContext = { font: '', measureText: (value) => ({ width: value.length * 7 }) };
      const make = vi.fn((): MeasureContext | null => context);
      const measure = createTextMeasurer(make);

      expect(measure('abcd', 'bold 12px Arial')).toBe(28);
      expect(context.font).toBe('bold 12px Arial');
      measure('x', '10px Arial');
      expect(make).toHaveBeenCalledTimes(1);
    });
  });
});

describe('fitScaleOf', () => {
  describe('negative cases', () => {
    it('leaves a line alone for a missing or degenerate measure or target', () => {
      expect(fitScaleOf(100, 0)).toBe(1);
      expect(fitScaleOf(0, 100)).toBe(1);
      expect(fitScaleOf(100, Number.NaN)).toBe(1);
      expect(fitScaleOf(Number.POSITIVE_INFINITY, 100)).toBe(1);
    });

    it('never flattens below 0.01 or inflates above 3', () => {
      expect(fitScaleOf(1, 1000)).toBe(0.01);
      expect(fitScaleOf(1000, 1)).toBe(3);
    });
  });

  describe('positive cases', () => {
    it('stretches a measured line to the target width', () => {
      expect(fitScaleOf(160, 320)).toBe(0.5);
      expect(fitScaleOf(66.4, 50)).toBeCloseTo(1.328, 6);
    });
  });
});
