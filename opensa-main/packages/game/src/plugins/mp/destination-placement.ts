import type { Vec3 } from '../../interfaces/world-adapter.interface';

export interface DestinationReadiness {
  pendingObjectIds: readonly number[];
  ready: boolean;
  version: string;
}

export interface DestinationSnapshot {
  error: null | string;
  generation: number;
  pendingObjectIds: readonly number[];
  source: DestinationSource | null;
  state: 'failed' | 'idle' | 'preparing' | 'ready';
  target: null | Vec3;
}

export type DestinationSource = 'debug' | 'interior' | 'offline' | 'server' | 'spawn';

interface DestinationDeps {
  onError: (error: unknown) => void;
  place: (position: Vec3) => void;
  prepareAt: (position: Vec3, signal: AbortSignal) => Promise<void>;
  readinessAt: (position: Vec3) => DestinationReadiness;
  retryAt: (position: Vec3) => void;
  setPending: (pending: boolean) => void;
  settle: (position: Vec3, source: DestinationSource) => void;
}

interface Preparation {
  abort: AbortController;
  candidateVersion: null | string;
  completed: boolean;
  source: DestinationSource;
  target: Vec3;
}

/** Places once, suspends movement while dependencies load, then releases the latest destination. */
export class DestinationPlacement {
  private active: null | Preparation = null;
  private readonly deps: DestinationDeps;
  private readonly listeners = new Set<() => void>();
  private status: DestinationSnapshot = {
    error: null,
    generation: 0,
    pendingObjectIds: [],
    source: null,
    state: 'idle',
    target: null,
  };

  constructor(deps: DestinationDeps) {
    this.deps = deps;
  }

  cancel(): void {
    this.active?.abort.abort();
    this.active = null;
    this.publish({ error: null, pendingObjectIds: [], source: null, state: 'idle', target: null });
    this.deps.setPending(false);
  }

  isPending(): boolean {
    return this.status.state === 'preparing' || this.status.state === 'failed';
  }

  request(position: Vec3, source: DestinationSource): void {
    if (!position.every(Number.isFinite)) return;
    this.active?.abort.abort();
    const target: Vec3 = [...position];
    const preparation: Preparation = {
      abort: new AbortController(),
      candidateVersion: null,
      completed: false,
      source,
      target,
    };
    this.active = preparation;
    this.publish({
      error: null,
      generation: this.status.generation + 1,
      pendingObjectIds: [],
      source,
      state: 'preparing',
      target,
    });
    this.deps.setPending(true);
    this.deps.place(target);
    this.prepare(preparation);
  }

  retry(): void {
    if (this.status.state !== 'failed' || this.active === null) return;
    const { source, target } = this.active;
    this.deps.retryAt(target);
    this.request(target, source);
  }

  snapshot(): DestinationSnapshot {
    return {
      ...this.status,
      pendingObjectIds: [...this.status.pendingObjectIds],
      target: this.status.target === null ? null : [...this.status.target],
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  /** Called once per rendered frame, after object transforms and collision streaming. */
  update(): void {
    const active = this.active;
    if (active === null || this.status.state !== 'preparing') return;
    const readiness = this.deps.readinessAt(active.target);
    if (readiness.pendingObjectIds.join(',') !== this.status.pendingObjectIds.join(',')) {
      this.publish({ pendingObjectIds: [...readiness.pendingObjectIds] });
    }
    if (!readiness.ready) {
      active.candidateVersion = null;
      // A world revision or late object burst may invalidate a completed preparation.
      if (active.completed) {
        active.completed = false;
        this.prepare(active);
      }

      return;
    }
    if (!active.completed) return;
    // Observe the same complete revision over a frame boundary before allowing physics.
    if (active.candidateVersion !== readiness.version) {
      active.candidateVersion = readiness.version;

      return;
    }
    this.deps.settle(active.target, active.source);
    this.publish({ pendingObjectIds: [], state: 'ready' });
    this.deps.setPending(false);
  }

  private prepare(active: Preparation): void {
    void this.deps.prepareAt(active.target, active.abort.signal).then(
      () => {
        if (this.active === active && !active.abort.signal.aborted) active.completed = true;
      },
      (error: unknown) => {
        if (this.active !== active || active.abort.signal.aborted) return;
        this.publish({
          error: errorDetails(error),
          state: 'failed',
        });
        this.deps.onError(error);
      },
    );
  }

  private publish(patch: Partial<DestinationSnapshot>): void {
    this.status = { ...this.status, ...patch };
    for (const listener of this.listeners) listener();
  }
}

function errorDetails(error: unknown, seen = new Set<unknown>()): string {
  if (!(error instanceof Error)) return String(error);
  if (seen.has(error)) return '[cyclic error cause]';
  seen.add(error);
  const cause: unknown = (error as Error & { cause?: unknown }).cause;

  return `${error.stack ?? error.message}${cause === undefined ? '' : `\nCaused by: ${errorDetails(cause, seen)}`}`;
}
