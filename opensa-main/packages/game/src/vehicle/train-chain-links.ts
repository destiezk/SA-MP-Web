/** Locomotive model → carriage models it can pull. [JUDGEMENT]: freight set 569/590, streak set 570, a tram pulls none. */
const CARRIAGES_OF: ReadonlyMap<number, ReadonlySet<number>> = new Map([
  [449, new Set<number>()],
  [537, new Set([569, 590])],
  [538, new Set([570])],
]);
const CARRIAGE_MODELS: ReadonlySet<number> = new Set([569, 570, 590]);

export type TrainChainLink = {
  readonly carriageIds: readonly number[];
  readonly leaderId: number;
};

/**
 * Which streamed server vehicles form a train. The wire carries no coupling, so this follows the samp.dll note in
 * the train-track dossier (constructor [0x100b1e70,0x100b231d)): a carriage attaches to the previously created
 * train. Creation order is the ascending vehicle id; unrelated vehicles in between are skipped. A carriage of the
 * wrong set, or one with no previous train, stays unattached, and the chain ends there. [JUDGEMENT]
 * Only streamed-in vehicles are visible to the client, so a gap in the ids of a train breaks its chain.
 */
export function resolveTrainChains(vehicles: Iterable<{ id: number; modelId: number }>): TrainChainLink[] {
  const rail = new Map<number, number>();
  for (const { id, modelId } of vehicles) {
    if (CARRIAGES_OF.has(modelId) || CARRIAGE_MODELS.has(modelId)) rail.set(id, modelId);
  }
  const chains: { carriageIds: number[]; leaderId: number; open: boolean }[] = [];
  let current: (typeof chains)[number] | null = null;
  let leaderModel = 0;
  for (const id of [...rail.keys()].sort((a, b) => a - b)) {
    const modelId = rail.get(id)!;
    if (CARRIAGES_OF.has(modelId)) {
      current = { carriageIds: [], leaderId: id, open: true };
      leaderModel = modelId;
      chains.push(current);
    } else if (current?.open) {
      if (CARRIAGES_OF.get(leaderModel)!.has(modelId)) current.carriageIds.push(id);
      else current.open = false;
    }
  }

  return chains.map(({ carriageIds, leaderId }) => ({ carriageIds, leaderId }));
}
