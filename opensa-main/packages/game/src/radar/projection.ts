import type { RadarPoint, RadarTileBounds } from './types';

export const RADAR_GRID_SIZE = 12;
export const RADAR_TILE_SIZE = 500;
export const RADAR_WORLD_LIMIT = 3000;
export const RADAR_TILE_COUNT = RADAR_GRID_SIZE * RADAR_GRID_SIZE;

/** Native GTA XY → normalized radar XY (Y up). Heading is radians counterclockwise from north. */
export function projectRadarPoint(
  point: RadarPoint,
  origin: RadarPoint,
  headingRadians: number,
  range: number,
  clamp = true,
): RadarPoint & { readonly clamped: boolean; readonly distance: number } {
  if (![point.x, point.y, origin.x, origin.y, headingRadians, range].every(Number.isFinite) || range <= 0) {
    return { clamped: false, distance: 0, x: 0, y: 0 };
  }
  const dx = (point.x - origin.x) / range;
  const dy = (point.y - origin.y) / range;
  const distance = Math.hypot(dx, dy);
  const scale = clamp && distance > 1 ? 1 / distance : 1;
  const cos = Math.cos(headingRadians);
  const sin = Math.sin(headingRadians);

  return {
    clamped: clamp && distance > 1,
    distance,
    x: (cos * dx + sin * dy) * scale,
    y: (-sin * dx + cos * dy) * scale,
  };
}

/** GTA Radar.cpp: row zero is north; tile index = row * 12 + column. */
export function radarTileAt(x: number, y: number): null | number {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }
  const column = Math.floor((x + RADAR_WORLD_LIMIT) / RADAR_TILE_SIZE);
  // Tile pixels start at their north edge. On a shared edge, choose the tile to its south.
  const row = Math.floor((RADAR_WORLD_LIMIT - y) / RADAR_TILE_SIZE);

  return column >= 0 && column < RADAR_GRID_SIZE && row >= 0 && row < RADAR_GRID_SIZE
    ? row * RADAR_GRID_SIZE + column
    : null;
}

export function radarTileBounds(index: number): null | RadarTileBounds {
  if (!Number.isInteger(index) || index < 0 || index >= RADAR_TILE_COUNT) {
    return null;
  }
  const column = index % RADAR_GRID_SIZE;
  const row = Math.floor(index / RADAR_GRID_SIZE);
  const minX = column * RADAR_TILE_SIZE - RADAR_WORLD_LIMIT;
  const maxY = RADAR_WORLD_LIMIT - row * RADAR_TILE_SIZE;

  return { column, index, maxX: minX + RADAR_TILE_SIZE, maxY, minX, minY: maxY - RADAR_TILE_SIZE, row };
}

/** World-axis square enclosing the circular radar; at most 144 tiles. */
export function radarTilesInRange(x: number, y: number, range: number): RadarTileBounds[] {
  if (![x, y, range].every(Number.isFinite) || range <= 0) {
    return [];
  }
  const tiles: RadarTileBounds[] = [];
  for (let index = 0; index < RADAR_TILE_COUNT; index++) {
    const tile = radarTileBounds(index)!;
    if (tile.maxX > x - range && tile.minX < x + range && tile.maxY > y - range && tile.minY < y + range) {
      tiles.push(tile);
    }
  }

  return tiles;
}
