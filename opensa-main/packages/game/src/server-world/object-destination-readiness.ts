export type ObjectDestinationFailure = Readonly<{ error: unknown; modelId: number; objectId: number }>;

export type ObjectDestinationPreparationOptions = Readonly<{ radius?: number; signal?: AbortSignal }>;

/** Settled assets do not promise a floor: missing/empty/disabled authored COL remains non-solid. */
export type ObjectDestinationReadiness = Readonly<{
  errors: readonly ObjectDestinationFailure[];
  failed: readonly number[];
  fingerprint: string;
  generation: number;
  nonSolid: readonly number[];
  objects: readonly number[];
  pending: readonly number[];
  ready: boolean;
  revision: number;
}>;

/** Wakes preparation when an RPC or asset completion changes its current dependencies. */
export class ObjectDestinationChanges {
  generation = 0;
  revision = 0;
  private readonly listeners = new Set<() => void>();

  changed(): void {
    this.revision++;
    for (const listener of [...this.listeners]) listener();
  }

  clear(): void {
    this.generation++;
    this.changed();
  }

  hasWaiters(): boolean {
    return this.listeners.size > 0;
  }

  async prepare(read: () => ObjectDestinationReadiness, signal?: AbortSignal): Promise<ObjectDestinationReadiness> {
    const generation = this.generation;
    for (;;) {
      if (signal?.aborted || generation !== this.generation) throw abortError();
      const state = read();
      if (state.failed.length > 0) throw new ObjectDestinationPreparationError(state.errors);
      if (state.ready) {
        // Include synchronously queued CreateObject bursts; the host must recheck after a complete frame.
        await Promise.resolve();
        if (signal?.aborted || generation !== this.generation) throw abortError();
        const current = read();
        if (current.ready && current.fingerprint === state.fingerprint) return current;
      } else await this.wait(signal);
    }
  }

  private wait(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const finish = (): void => {
        this.listeners.delete(finish);
        signal?.removeEventListener('abort', abort);
        resolve();
      };
      const abort = (): void => {
        this.listeners.delete(finish);
        signal?.removeEventListener('abort', abort);
        reject(abortError());
      };
      this.listeners.add(finish);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
  }
}

export class ObjectDestinationPreparationError extends Error {
  readonly cause: unknown;

  constructor(readonly failures: readonly ObjectDestinationFailure[]) {
    super(
      `Server object collision preparation failed: ${failures.map(({ modelId, objectId }) => `${objectId} (model ${modelId})`).join(', ')}`,
    );
    this.cause = failures[0]?.error;
    this.name = 'ObjectDestinationPreparationError';
  }
}

function abortError(): DOMException {
  return new DOMException('Server object destination preparation was cancelled', 'AbortError');
}
