import type { Object3D } from 'three';

/** Loads the unpainted, shareable template of one component model (its paint markers intact). */
export type ComponentModelLoader = (id: number) => Promise<Object3D>;

const DEFAULT_LIMIT = 48;
/** A failed load is not retried for this long (a missing asset must not refetch every tick). */
const FAILURE_COOLDOWN_MS = 30_000;

interface Entry {
  failedUntil: number;
  template: null | Object3D;
}

/**
 * Bounded least-recently-used cache of component templates, shared by every car. A template is only ever
 * cloned (see `instantiateTemplate`): it is never added to a scene, so no car owns or disposes it. Concurrent
 * requests for one id share one load; a failed load is remembered for a cooldown.
 */
export class TuningTemplateCache {
  /** Entries currently held (diagnostics / tests). */
  get size(): number {
    return this.entries.size;
  }
  private readonly entries = new Map<number, Entry>();

  private readonly loading = new Map<number, Promise<null | Object3D>>();

  constructor(
    private readonly load: ComponentModelLoader,
    private readonly limit = DEFAULT_LIMIT,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** The template, or null when the model cannot be loaded (also while a recent failure cools down). */
  async get(id: number): Promise<null | Object3D> {
    const cached = this.entries.get(id);
    if (cached !== undefined && (cached.template !== null || cached.failedUntil > this.now())) {
      this.entries.delete(id);
      this.entries.set(id, cached);

      return cached.template;
    }
    let pending = this.loading.get(id);
    if (pending === undefined) {
      pending = this.load(id).then(
        (template) => this.store(id, { failedUntil: 0, template }),
        () => this.store(id, { failedUntil: this.now() + FAILURE_COOLDOWN_MS, template: null }),
      );
      this.loading.set(id, pending);
      void pending.finally(() => this.loading.delete(id));
    }

    return pending;
  }

  private store(id: number, entry: Entry): null | Object3D {
    this.entries.delete(id);
    this.entries.set(id, entry);
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) break;
      this.entries.delete(oldest.value);
    }

    return entry.template;
  }
}
