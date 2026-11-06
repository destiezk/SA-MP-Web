import { radarTilesInRange } from '@opensa/game/radar/projection';
import { describe, expect, it } from 'vitest';

import { bytesPerCall } from '@opensa/game/diagnostics/alloc-probe';
import { forEachTileInRange } from './radar-tiles';

function visited(x: number, y: number, range: number): number[] {
  const indices: number[] = [];
  forEachTileInRange(x, y, range, (index) => indices.push(index));

  return indices;
}

/** Seeded generator (mulberry32): the differential cases are reproducible. */
function random(seed: number): () => number {
  let state = seed;

  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('forEachTileInRange', () => {
  describe('negative cases', () => {
    it.each([
      [NaN, 0, 180],
      [0, Infinity, 180],
      [0, 0, NaN],
      [0, 0, 0],
      [0, 0, -5],
      [0, 0, Infinity],
    ])('visits nothing for (%s, %s, range %s), like radarTilesInRange', (x, y, range) => {
      expect(visited(x, y, range)).toEqual([]);
      expect(radarTilesInRange(x, y, range)).toEqual([]);
    });

    it('visits nothing for a window entirely outside the 6000 m world', () => {
      expect(visited(20_000, 20_000, 350)).toEqual([]);
    });

    it('does not allocate the 144 bounds objects per call (they cost ~11 KB per poll while the code is not yet optimized)', () => {
      let sink = 0;
      const count = (index: number): void => {
        sink += index;
      };
      const perCall = bytesPerCall(() => forEachTileInRange(120.5, -2300.25, 180, count), 20_000);
      expect(sink).toBeGreaterThan(0);
      expect(perCall).toBeLessThan(64);
    });
  });

  describe('positive cases', () => {
    it('visits exactly the tiles radarTilesInRange returns, in the same order, for 20000 random windows', () => {
      const next = random(0x5a_5a);
      for (let i = 0; i < 20_000; i++) {
        const x = (next() - 0.5) * 7000;
        const y = (next() - 0.5) * 7000;
        const range = 1 + next() * 600;
        expect(visited(x, y, range)).toEqual(radarTilesInRange(x, y, range).map((tile) => tile.index));
      }
    });

    it('agrees exactly on tile edges, corners and the world limits (the comparisons are strict)', () => {
      const edges = [-3000, -2500, -1000, -500, 0, 500, 1000, 2500, 3000];
      for (const x of edges) {
        for (const y of edges) {
          for (const range of [180, 250, 350, 500, 1000]) {
            expect(visited(x, y, range)).toEqual(radarTilesInRange(x, y, range).map((tile) => tile.index));
            expect(visited(x + range, y - range, range)).toEqual(
              radarTilesInRange(x + range, y - range, range).map((tile) => tile.index),
            );
          }
        }
      }
    });

    it('a window that spans the whole map visits all 144 tiles once, ascending', () => {
      const all = visited(0, 0, 100_000);
      expect(all).toEqual(Array.from({ length: 144 }, (_, index) => index));
    });
  });
});
