export interface VehicleTwinLifecycle {
  claimed: boolean;
  inCurrentInterior: boolean;
  modelId: number;
  online: boolean;
  streamedGeneration?: number;
  streamedModelId: number | undefined;
  streamGeneration?: number;
}

/** A destroyed/reused server id cannot continue receiving the former physical twin's sync. */
export function vehicleTwinLifecycle(state: VehicleTwinLifecycle): 'keep' | 'release' {
  if (
    state.online &&
    state.claimed &&
    state.inCurrentInterior &&
    state.streamedModelId === state.modelId &&
    state.streamedGeneration === state.streamGeneration
  )
    return 'keep';

  // An invalid source cannot depend on a natural doorway exit: authored
  // obstructions may refuse it forever after the server removed the car.
  return 'release';
}
