import { describe, expect, it } from 'vitest';

import { limitMotion, parseWorldBounds, WorldBoundsState } from './world-bounds';

const ARENA = { w: -300, x: 100, y: -100, z: 300 }; // {xMax, xMin, yMax, yMin}

describe('world bounds', () => {
  describe('negative cases', () => {
    it('ignores missing and non-finite wire values', () => {
      expect(parseWorldBounds(null)).toBeNull();
      expect(parseWorldBounds(undefined)).toBeNull();
      expect(parseWorldBounds({})).toBeNull();
      expect(parseWorldBounds({ ...ARENA, x: Number.NaN })).toBeNull();
      expect(parseWorldBounds({ ...ARENA, y: Number.POSITIVE_INFINITY })).toBeNull();
      expect(parseWorldBounds({ ...ARENA, z: Number.NEGATIVE_INFINITY })).toBeNull();
      expect(parseWorldBounds({ ...ARENA, w: Number.NaN })).toBeNull();
    });

    it('ignores inverted and empty rectangles instead of trapping the player', () => {
      expect(parseWorldBounds({ w: -300, x: -100, y: 100, z: 300 })).toBeNull();
      expect(parseWorldBounds({ w: 300, x: 100, y: -100, z: -300 })).toBeNull();
      expect(parseWorldBounds({ w: -300, x: 5, y: 5, z: 300 })).toBeNull();
    });

    it('treats the SA-MP reset value as no clamp', () => {
      expect(parseWorldBounds({ w: -20000, x: 20000, y: -20000, z: 20000 })).toBeNull();
      expect(parseWorldBounds({ w: -25000, x: 25000, y: -25000, z: 25000 })).toBeNull();
    });

    it('passes motion through with no bounds and stops on non-finite input', () => {
      expect(limitMotion([0, 0], [1, -2], null)).toEqual([1, -2]);
      expect(limitMotion([Number.NaN, 0], [1, 1], parseWorldBounds(ARENA))).toEqual([0, 0]);
      expect(limitMotion([0, 0], [Number.POSITIVE_INFINITY, 1], parseWorldBounds(ARENA))).toEqual([0, 0]);
    });

    it('never moves a body further out and does not pull one back in', () => {
      const bounds = parseWorldBounds(ARENA);
      expect(limitMotion([100, 0], [0.5, 0], bounds)).toEqual([0, 0]);
      expect(limitMotion([150, 0], [0.5, 0], bounds)).toEqual([0, 0]);
      expect(limitMotion([-150, 0], [-0.5, 0], bounds)).toEqual([0, 0]);
      expect(limitMotion([0, 400], [0, 1], bounds)).toEqual([0, 0]);
    });

    it('clears the held rectangle on reset, on reset values and on unusable input', () => {
      const state = new WorldBoundsState();
      state.set(ARENA);
      state.set({ w: -20000, x: 20000, y: -20000, z: 20000 });
      expect(state.current()).toBeNull();
      state.set(ARENA);
      state.set({ ...ARENA, x: Number.NaN });
      expect(state.current()).toBeNull();
      state.set(ARENA);
      state.reset();
      expect(state.current()).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('maps the wire order xMax, xMin, yMax, yMin', () => {
      expect(parseWorldBounds(ARENA)).toEqual({ xMax: 100, xMin: -100, yMax: 300, yMin: -300 });
    });

    it('leaves an axis unbounded when only that axis carries the reset value', () => {
      expect(parseWorldBounds({ w: -300, x: 20000, y: -20000, z: 300 })).toEqual({
        xMax: Infinity,
        xMin: -Infinity,
        yMax: 300,
        yMin: -300,
      });
      expect(limitMotion([5000, 0], [1, 0], parseWorldBounds({ w: -300, x: 20000, y: -20000, z: 300 }))).toEqual([
        1, 0,
      ]);
    });

    it('allows motion up to each edge and slides along the wall', () => {
      const bounds = parseWorldBounds(ARENA);
      expect(limitMotion([99.5, 0], [2, 0], bounds)).toEqual([0.5, 0]);
      expect(limitMotion([-99.5, 0], [-2, 0], bounds)).toEqual([-0.5, 0]);
      expect(limitMotion([0, 299], [0, 5], bounds)).toEqual([0, 1]);
      expect(limitMotion([0, -299], [0, -5], bounds)).toEqual([0, -1]);
      expect(limitMotion([100, 0], [3, 2], bounds)).toEqual([0, 2]);
    });

    it('allows motion back inward from outside', () => {
      const bounds = parseWorldBounds(ARENA);
      expect(limitMotion([150, 0], [-1, 0], bounds)).toEqual([-1, 0]);
      expect(limitMotion([0, -400], [0, 1], bounds)).toEqual([0, 1]);
    });

    it('stores the latest rectangle', () => {
      const state = new WorldBoundsState();
      state.set(ARENA);
      expect(state.current()).toEqual({ xMax: 100, xMin: -100, yMax: 300, yMin: -300 });
      state.set({ w: -10, x: 10, y: -10, z: 10 });
      expect(state.current()).toEqual({ xMax: 10, xMin: -10, yMax: 10, yMin: -10 });
    });
  });
});
