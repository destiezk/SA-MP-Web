/** A parsed `vehicles.ide` row — the fields the model index needs. */
export interface VehicleModelDef {
  /** SA-MP vehicle ModelID (e.g. 495). */
  id: number;
  /** DFF base name (no extension), e.g. 'sandking'. */
  model: string;
}

/** SA-MP vehicle ModelID -> vehicles.ide model name, e.g. 495 -> 'sandking'. */
export type VehicleModelIndex = Map<number, string>;

/**
 * Build the ModelID -> model-name index from parsed `vehicles.ide` defs. The
 * app layer parses the text (`parseVehicleDefs` — the game core must not
 * import the renderware parsers directly); empty input yields an empty index,
 * and callers then always use the fallback model.
 */
export function buildVehicleModelIndex(defs: Iterable<VehicleModelDef>): VehicleModelIndex {
  const index: VehicleModelIndex = new Map();

  for (const def of defs) {
    if (!index.has(def.id)) {
      index.set(def.id, def.model);
    }
  }

  return index;
}

/** Resolve a server vehicle's model name, falling back to a shared default. */
export function resolveVehicleModel(
  index: VehicleModelIndex,
  modelId: null | number | undefined,
  fallback: string,
): string {
  const name = modelId === null || modelId === undefined ? undefined : index.get(modelId);

  return name ?? fallback;
}
