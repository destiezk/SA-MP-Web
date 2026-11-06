import type { IplInstance } from '../parsers/text';

/** SA-MP RPC 43: persistent removal of native placements, independent of the current area. */
export interface BuildingRemoval {
  modelId: number;
  position: readonly [number, number, number];
  radius: number;
}

/** Normalize the unsigned wire wildcard and reject malformed network input. */
export function buildingRemoval(
  modelId: number,
  position: readonly [number, number, number],
  radius: number,
): BuildingRemoval | null {
  if (
    !Number.isInteger(modelId) ||
    modelId < -1 ||
    modelId > 0xffffffff ||
    !Number.isFinite(radius) ||
    radius < 0 ||
    !position.every(Number.isFinite)
  )
    return null;

  return { modelId: modelId === 0xffffffff ? -1 : modelId, position: [...position], radius };
}

/** Index once per grid rebuild: a placement tests only wildcard rules and rules for its model. */
export function buildingRemovalFilter(removals: readonly BuildingRemoval[]): (instance: IplInstance) => boolean {
  const byModel = new Map<number, BuildingRemoval[]>();
  for (const removal of removals) {
    const rules = byModel.get(removal.modelId) ?? [];
    rules.push(removal);
    byModel.set(removal.modelId, rules);
  }
  const wildcard = byModel.get(-1) ?? [];

  return (instance) =>
    isBuildingRemoved(instance, wildcard) || isBuildingRemoved(instance, byModel.get(instance.id) ?? []);
}

/** GTA World.cpp FindObjectsOfTypeInRangeSectorList tests the entity origin, in 3D.
 * LODs are placements with their own IDs: removing HD does not remove a shared/different LOD. */
export function isBuildingRemoved(instance: IplInstance, removals: readonly BuildingRemoval[]): boolean {
  return removals.some((removal) => {
    if (removal.modelId !== -1 && removal.modelId !== instance.id) return false;
    const dx = instance.position[0] - removal.position[0];
    const dy = instance.position[1] - removal.position[1];
    const dz = instance.position[2] - removal.position[2];

    return dx * dx + dy * dy + dz * dz <= removal.radius * removal.radius;
  });
}
