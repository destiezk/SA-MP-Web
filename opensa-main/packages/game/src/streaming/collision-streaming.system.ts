import type { System } from '../core/system';
import type { Config } from '../interfaces/config.interface';
import type { Vec3, WorldAdapter } from '../interfaces/world-adapter.interface';
import type { PhysicsWorld } from '../physics/physics-world';

import { cellKey, cellOf, cellsWithin } from './grid';

/** What collision streaming needs from the adapter / physics world. */
type ColliderAdapter = Pick<WorldAdapter, 'cellSize' | 'loadCellColliders' | 'worldRevision'>;
type ColliderPhysics = Pick<PhysicsWorld, 'createStaticColliders' | 'removeBodies'>;

/**
 * Streams static map collision per grid cell around the view (the same grid the
 * renderer uses), so the player always has ground/walls without holding the whole
 * map in the physics world. Each `update`: view cell → desired cells within
 * `collisionDrawDistance` → diff the loaded set → `loadCellColliders` +
 * `createStaticColliders` for new cells (tracking their body handles), and
 * `removeBodies` for cells that left. Collision is HD-only (LODs have none) and
 * Z-up. The radius carries a margin so colliders are ready a cell before the
 * player arrives (the async load is tolerated).
 */
export class CollisionStreamingSystem implements System {
  readonly name = 'collision-streaming';

  private readonly adapter: ColliderAdapter;
  /** Breakable-prop bodies (plan 045): instance key → its cell + body handle, so a smashed prop's
   *  one static body can be dropped without disturbing the rest of its cell. */
  private readonly breakable = new Map<string, { cellKey: string; handle: number }>();
  /** Reverse of {@link breakable}: body handle → instance key, so a contact-force impact on a static
   *  body can be resolved to the prop it hit. */
  private readonly breakableByHandle = new Map<number, string>();
  private readonly config: Readonly<Config>;
  private current = new Set<string>();
  private generation = 0;
  private readonly loaded = new Map<string, number[]>();
  private readonly loading = new Map<string, Promise<void>>();
  private readonly physics: ColliderPhysics;
  private readonly preparing = new Set<{ key: string; signal?: AbortSignal }>();
  private readonly reloadWaiters = new Set<() => void>();
  private readonly viewOf: () => Vec3;
  private worldRevision: number;

  constructor(adapter: ColliderAdapter, physics: ColliderPhysics, viewOf: () => Vec3, config: Readonly<Config>) {
    this.adapter = adapter;
    this.physics = physics;
    this.viewOf = viewOf;
    this.config = config;
    this.worldRevision = adapter.worldRevision?.() ?? 0;
  }

  /** The breakable instance key of a static body handle (from a contact-force impact), if any. */
  breakableKeyOf(handle: null | number): string | undefined {
    return handle === null ? undefined : this.breakableByHandle.get(handle);
  }

  /** A completed destination cell in the current world, including an authored empty cell. */
  isReadyAt(position: Vec3): boolean {
    if (!position.every(Number.isFinite)) return false;
    if (this.worldRevision !== (this.adapter.worldRevision?.() ?? 0)) return false;
    const [cx, cy] = cellOf(position, this.adapter.cellSize);

    return this.loaded.has(cellKey(cx, cy));
  }

  /** Install the destination cell's authored colliders. Cancellation releases this
   * request's pin without cancelling a shared adapter transfer or inventing support.
   */
  async prepareAt(position: Vec3, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (!position.every(Number.isFinite)) throw new RangeError('Collision destination must be finite');
    const target: Vec3 = [...position];
    const [cx, cy] = cellOf(target, this.adapter.cellSize);
    const key = cellKey(cx, cy);
    const preparation = { key, signal };
    this.preparing.add(preparation);
    try {
      for (;;) {
        signal?.throwIfAborted();
        this.syncRevision();
        if (this.isReadyAt(target)) return;
        const generation = this.generation;
        this.current.add(key);
        try {
          await this.waitForLoad(this.load(key), generation, signal);
        } catch (error) {
          signal?.throwIfAborted();
          // An obsolete area's failure must not fail preparation of its replacement area.
          if (generation === this.generation && this.worldRevision === (this.adapter.worldRevision?.() ?? 0))
            throw error;
        }
      }
    } finally {
      this.preparing.delete(preparation);
    }
  }

  /** Drop loaded and pending collision; the next update re-streams from the adapter. */
  reload(): void {
    this.generation++;
    this.loading.clear();
    this.current.clear();
    for (const handles of this.loaded.values()) {
      this.physics.removeBodies(handles);
    }
    this.loaded.clear();
    this.breakable.clear();
    this.breakableByHandle.clear();
    for (const wake of this.reloadWaiters) wake();
  }

  /** Drop a smashed breakable prop's static body (plan 045). No-op if it is already gone (already
   *  broken, or its cell unloaded). Returns whether a body was removed. */
  removeBreakable(key: string): boolean {
    const entry = this.breakable.get(key);
    if (!entry) {
      return false;
    }
    this.breakable.delete(key);
    this.breakableByHandle.delete(entry.handle);
    this.physics.removeBodies([entry.handle]);
    const handles = this.loaded.get(entry.cellKey);
    const index = handles?.indexOf(entry.handle) ?? -1;
    if (handles && index >= 0) {
      handles.splice(index, 1); // so the cell unload doesn't double-remove the handle
    }

    return true;
  }

  /** Diagnostics for the active area's collision cells. */
  snapshot(): { bodies: number; loadedCells: number; loadingCells: number; preparingCells: number; revision: number } {
    return {
      bodies: [...this.loaded.values()].reduce((sum, bodies) => sum + bodies.length, 0),
      loadedCells: this.loaded.size,
      loadingCells: this.loading.size,
      preparingCells: this.preparingKeys().length,
      revision: this.worldRevision,
    };
  }

  update(): void {
    this.syncRevision();
    this.current = this.desiredKeys();
    for (const [key, handles] of this.loaded) {
      if (!this.current.has(key)) {
        this.physics.removeBodies(handles);
        this.loaded.delete(key);
        this.forgetBreakables(key);
      }
    }
    for (const key of this.current) {
      if (!this.loaded.has(key) && !this.loading.has(key)) {
        void this.load(key).catch(() => undefined);
      }
    }
  }

  private desiredKeys(): Set<string> {
    const cells = cellsWithin(this.viewOf(), this.config.streaming.collisionDrawDistance, this.adapter.cellSize);

    return new Set([...cells.map(([cx, cy]) => cellKey(cx, cy)), ...this.preparingKeys()]);
  }

  /** Drop a cell's breakable bookkeeping when it unloads (its bodies are removed with the cell). */
  private forgetBreakables(cellKey: string): void {
    for (const [key, entry] of this.breakable) {
      if (entry.cellKey === cellKey) {
        this.breakable.delete(key);
        this.breakableByHandle.delete(entry.handle);
      }
    }
  }

  private load(key: string): Promise<void> {
    if (this.loaded.has(key)) return Promise.resolve();
    const existing = this.loading.get(key);
    if (existing) return existing;
    const generation = this.generation;
    const revision = this.worldRevision;
    const [cx, cy] = key.split(',');
    const flight = this.adapter
      .loadCellColliders(Number(cx), Number(cy))
      .then((models) => {
        if (generation !== this.generation || revision !== (this.adapter.worldRevision?.() ?? 0)) return;
        if (this.desiredKeys().has(key) && !this.loaded.has(key)) {
          this.loaded.set(
            key,
            this.physics.createStaticColliders(models, (instanceKey, handle) => {
              this.breakable.set(instanceKey, { cellKey: key, handle });
              this.breakableByHandle.set(handle, instanceKey);
            }),
          );
        }
      })
      .finally(() => {
        if (this.loading.get(key) === flight) this.loading.delete(key);
      });
    this.loading.set(key, flight);

    return flight;
  }

  private preparingKeys(): string[] {
    return [
      ...new Set([...this.preparing].filter((request) => !request.signal?.aborted).map((request) => request.key)),
    ];
  }

  private syncRevision(): void {
    const revision = this.adapter.worldRevision?.() ?? 0;
    if (revision !== this.worldRevision) {
      this.worldRevision = revision;
      this.reload();
    }
  }

  private waitForLoad(load: Promise<void>, generation: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const cleanup = (): void => {
        this.reloadWaiters.delete(onReload);
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = (): void => {
        cleanup();
        const reason: unknown = signal?.reason;
        reject(reason instanceof Error ? reason : new DOMException('Collision preparation aborted', 'AbortError'));
      };
      const onReload = (): void => {
        cleanup();
        resolve();
      };
      this.reloadWaiters.add(onReload);
      signal?.addEventListener('abort', onAbort, { once: true });
      load.then(
        () => {
          cleanup();
          resolve();
        },
        (error: unknown) => {
          cleanup();
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
      if (signal?.aborted) onAbort();
      else if (generation !== this.generation) onReload();
    });
  }
}
