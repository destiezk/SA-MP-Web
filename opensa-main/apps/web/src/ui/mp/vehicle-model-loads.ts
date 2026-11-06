/** A partial asset build can lack a server's model. Try it once per connection, not every frame. */
export function createVehicleModelLoads(onFailure: (model: string, error: unknown) => void): {
  failed: (model: string) => boolean;
  load: <T extends { despawn: () => void }>(model: string, spawn: () => Promise<T>) => Promise<null | T>;
  reportFailure: (model: string, error: unknown) => void;
  reset: () => void;
} {
  const failedModels = new Set<string>();
  let generation = 0;
  const reportFailure = (model: string, error: unknown): void => {
    if (failedModels.has(model)) return;
    failedModels.add(model);
    onFailure(model, error);
  };

  return {
    failed: (model): boolean => failedModels.has(model),
    load: async <T extends { despawn: () => void }>(model: string, spawn: () => Promise<T>): Promise<null | T> => {
      if (failedModels.has(model)) return null;
      const attemptGeneration = generation;
      try {
        const spawned = await spawn();
        if (generation !== attemptGeneration) {
          spawned.despawn();

          return null;
        }

        return spawned;
      } catch (error) {
        // An old connection's late rejection must not suppress this connection's fresh model.
        if (generation === attemptGeneration) reportFailure(model, error);

        return null;
      }
    },
    reportFailure,
    reset: (): void => {
      generation++;
      failedModels.clear();
    },
  };
}
