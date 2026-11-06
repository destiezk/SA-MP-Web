import { describe, expect, it } from 'vitest';

import { projectRadarPoint, radarTileAt, radarTileBounds, radarTilesInRange } from './projection';

describe('radar projection', () => {
  describe('negative cases', () => {
    it('rejects invalid and out-of-map tiles rather than wrapping to another row', () => {
      for (const index of [-1, 144, 1.5, NaN]) expect(radarTileBounds(index)).toBeNull();
      for (const [x, y] of [
        [3000, 0],
        [-3001, 0],
        [0, 3001],
        [0, -3000],
        [NaN, 0],
      ]) {
        expect(radarTileAt(x, y)).toBeNull();
      }
    });

    it('fails softly for invalid ranges and coordinates', () => {
      expect(radarTilesInRange(0, 0, 0)).toEqual([]);
      expect(radarTilesInRange(Infinity, 0, 200)).toEqual([]);
      expect(projectRadarPoint({ x: 1, y: 2 }, { x: 0, y: 0 }, 0, 0)).toEqual({
        clamped: false,
        distance: 0,
        x: 0,
        y: 0,
      });
    });
  });

  describe('positive cases', () => {
    it('matches GTA GetTextureCorners and DrawRadarMap at all four map corners', () => {
      expect(radarTileAt(-3000, 3000)).toBe(0);
      expect(radarTileAt(2999, 3000)).toBe(11);
      expect(radarTileAt(-3000, -2999)).toBe(132);
      expect(radarTileAt(2999, -2999)).toBe(143);
      expect(radarTileBounds(0)).toEqual({
        column: 0,
        index: 0,
        maxX: -2500,
        maxY: 3000,
        minX: -3000,
        minY: 2500,
        row: 0,
      });
      expect(radarTileBounds(143)).toEqual({
        column: 11,
        index: 143,
        maxX: 3000,
        maxY: -2500,
        minX: 2500,
        minY: -3000,
        row: 11,
      });
    });

    it('selects the Ganton tile and keeps north at the top of its pixels', () => {
      expect(radarTileAt(2495, -1675)).toBe(118);
      expect(radarTileBounds(118)).toMatchObject({ maxX: 2500, maxY: -1500, minX: 2000, minY: -2000 });
      for (let index = 0; index < 144; index++) {
        const tile = radarTileBounds(index)!;
        expect(radarTileAt((tile.minX + tile.maxX) / 2, (tile.minY + tile.maxY) / 2)).toBe(index);
      }
    });

    it('covers adjacent tiles at boundaries, remains bounded outside the map', () => {
      expect(radarTilesInRange(0, 0, 180).map((tile) => tile.index)).toEqual([65, 66, 77, 78]);
      expect(radarTilesInRange(10000, 10000, 180)).toEqual([]);
      expect(radarTilesInRange(0, 0, 1e20)).toHaveLength(144);
    });

    it('projects east and north using GTA clockwise map rotation', () => {
      const origin = { x: 100, y: 200 };
      expect(projectRadarPoint({ x: 150, y: 200 }, origin, 0, 100)).toMatchObject({ x: 0.5, y: 0 });
      expect(projectRadarPoint({ x: 100, y: 250 }, origin, 0, 100)).toMatchObject({ x: 0, y: 0.5 });
      const rotated = projectRadarPoint({ x: 100, y: 250 }, origin, Math.PI / 2, 100);
      expect(rotated.x).toBeCloseTo(0.5);
      expect(rotated.y).toBeCloseTo(0);
    });

    it('clamps distant blips to a circular rim while retaining original distance', () => {
      const clamped = projectRadarPoint({ x: 300, y: 400 }, { x: 0, y: 0 }, 0, 100);
      expect(clamped).toMatchObject({ clamped: true, distance: 5 });
      expect(clamped.x).toBeCloseTo(0.6);
      expect(clamped.y).toBeCloseTo(0.8);
      expect(projectRadarPoint({ x: 300, y: 400 }, { x: 0, y: 0 }, 0, 100, false)).toEqual({
        clamped: false,
        distance: 5,
        x: 3,
        y: 4,
      });
    });
  });
});
