import { RADAR_GRID_SIZE, RADAR_TILE_COUNT, RADAR_TILE_SIZE, RADAR_WORLD_LIMIT } from '@opensa/game/radar/projection';

/**
 * Calls `visit(index)` for every tile `radarTilesInRange(x, y, range)` returns, in the same ascending order, without building the
 * 144 bounds objects that call allocated on EVERY radar poll (10 Hz) even when all tiles were long since requested.
 * The comparisons are the same expressions on the same numbers, so the visited set is identical (pinned by radar-tiles.test.ts).
 */
export function forEachTileInRange(x: number, y: number, range: number, visit: (index: number) => void): void {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(range) || range <= 0) return;
  for (let index = 0; index < RADAR_TILE_COUNT; index++) {
    const minX = (index % RADAR_GRID_SIZE) * RADAR_TILE_SIZE - RADAR_WORLD_LIMIT;
    const maxY = RADAR_WORLD_LIMIT - Math.floor(index / RADAR_GRID_SIZE) * RADAR_TILE_SIZE;
    if (minX + RADAR_TILE_SIZE > x - range && minX < x + range && maxY > y - range && maxY - RADAR_TILE_SIZE < y + range) {
      visit(index);
    }
  }
}
