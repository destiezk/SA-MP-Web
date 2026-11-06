import type { IplInstance, MapDefinitions } from '../parsers/text';

import { isLodModel } from '../parsers/text';
import { matchesWorldArea } from './area-selection';
import { type BuildingRemoval, buildingRemovalFilter } from './building-removals';

/** One grid cell's placed instances, split into full-detail (HD) and LOD. */
export interface GridCell {
  cx: number;
  cy: number;
  hd: IplInstance[];
  lod: IplInstance[];
}

/** Instances in the selected native area, bucketed into square cells keyed by `cellKey`. */
export type WorldGrid = Map<string, GridCell>;

/**
 * Bucket the map's selected area into a square grid of the given cell size,
 * splitting each cell into HD (full-detail) and LOD (`lod`-prefixed models) lists.
 * Instances with no catalog def are skipped. The IPL low byte is the native area;
 * area 13 is a wildcard visible in every world (CEntity::IsInArea). The default
 * area 0 preserves the exterior world. The streaming layer turns cells into meshes.
 */
export function buildWorldGrid(
  defs: MapDefinitions,
  cellSize: number,
  area = 0,
  removals: readonly BuildingRemoval[] = [],
): WorldGrid {
  const grid: WorldGrid = new Map();
  const removed = buildingRemovalFilter(removals);
  for (const instance of defs.instances) {
    const def = defs.catalog.get(instance.id) ?? defs.timedCatalog?.get(instance.id);
    if (!def || !matchesWorldArea(instance.interior, area) || removed(instance)) {
      continue;
    }
    const [cx, cy] = instanceCell(instance.position, cellSize);
    const key = cellKey(cx, cy);
    let cell = grid.get(key);
    if (!cell) {
      cell = { cx, cy, hd: [], lod: [] };
      grid.set(key, cell);
    }
    (isLodModel(def.modelName) ? cell.lod : cell.hd).push(instance);
  }

  return grid;
}

/** Stable string key for a cell coordinate. */
export function cellKey(cx: number, cy: number): string {
  return `${cx},${cy}`;
}

/** The grid cell a position falls in (X/Y plane; Z ignored). */
export function instanceCell(position: readonly [number, number, number], cellSize: number): [number, number] {
  return [Math.floor(position[0] / cellSize), Math.floor(position[1] / cellSize)];
}
