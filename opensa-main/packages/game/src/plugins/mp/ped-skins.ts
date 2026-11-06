/** A parsed `peds.ide` row — the fields the skin index needs. */
export interface PedSkinDef {
  id: number;
  /** DFF base name (no extension). */
  model: string;
}

/** SA-MP skin (ped) ModelID -> peds.ide model name, e.g. 287 -> 'WMYARMY'. */
export type PedSkinIndex = Map<number, string>;

/**
 * Build the ModelID -> model-name index from parsed `peds.ide` defs. The app
 * layer parses the text (`parsePedDefs` — the game core must not import the
 * renderware parsers directly); empty input yields an empty index, and callers
 * then always use the fallback skin.
 */
export function buildPedSkinIndex(defs: Iterable<PedSkinDef>): PedSkinIndex {
  const index: PedSkinIndex = new Map();

  for (const def of defs) {
    if (!index.has(def.id)) {
      index.set(def.id, def.model);
    }
  }

  return index;
}

/** Resolve a remote player's skin name, falling back to the shared default (e.g. the game's main character). */
export function resolvePedSkin(index: PedSkinIndex, modelId: null | number | undefined, fallback: string): string {
  const name = modelId === null || modelId === undefined ? undefined : index.get(modelId);

  return name ?? fallback;
}
