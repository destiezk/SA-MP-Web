/**
 * Opt-in frame cost counters for a live browser run: `window.__opensaFrameStats`.
 *
 * Off by default. Until `enable()` (or `?framestats=1` in the page URL) nothing is wrapped and the only cost is the idle
 * hook object; `frameSection` / `frameCount` calls in app code reduce to one boolean check. When enabled it records, per
 * frame, the CPU time of every game system (`update` and `fixedUpdate`), every plugin `update`, the camera controller and
 * the render pipeline submit, plus named sections the app marks (the radar poll, ...), and approximates the JS heap each
 * of them allocates.
 *
 * Allocation is APPROXIMATE and Chrome-only: it is the growth of `performance.memory.usedJSHeapSize` across the section.
 * Chrome quantises that number (launch with `--enable-precise-memory-info` for byte resolution; `heap.quantumBytes` reports
 * the smallest step seen), a garbage collection inside a section makes its delta negative (that sample is dropped and counted in
 * `gcDrops`), and reading `performance.memory` allocates a few dozen bytes itself (calibrated and subtracted, see
 * `heap.readOverheadBytes`). Treat it as a ranking over thousands of frames, not as an exact byte count. Without
 * `performance.memory` only times are recorded.
 *
 * Reaching into `Game` uses its private members (`systems`, `plugins`, `pipeline`, `renderer`) through a guarded cast:
 * if a member is missing the snapshot says which part is unsupported instead of failing.
 */

export type FrameStatsPhase = 'camera' | 'fixed' | 'plugin' | 'render' | 'section' | 'update';

export interface FrameStatsRow {
  allocKB: number;
  allocKBPerFrame: number;
  allocKBPerSecond: number;
  /** Calls whose heap delta was usable (not dropped by a GC). */
  allocSamples: number;
  avgMs: number;
  calls: number;
  maxMs: number;
  msPerFrame: number;
  name: string;
  phase: FrameStatsPhase;
  totalMs: number;
}

export interface FrameStatsSnapshot {
  counters: Record<string, number>;
  enabled: boolean;
  frameIntervalMs: { avg: number; max: number; over33: number };
  frames: number;
  heap: {
    frameDeltaKBPerSecond: null | number;
    gcDrops: number;
    quantumBytes: null | number;
    readOverheadBytes: null | number;
    supported: boolean;
    usedMB: null | number;
  };
  renderInfo: null | { calls: number; geometries: number; programs: number; textures: number; triangles: number };
  rows: FrameStatsRow[];
  seconds: number;
  unsupported: string[];
}

export interface FrameStatsApi {
  count(name: string, by?: number): void;
  disable(): void;
  enable(): void;
  enabled(): boolean;
  reset(): void;
  snapshot(): FrameStatsSnapshot;
  time<T>(name: string, fn: () => T): T;
}

interface Row {
  allocBytes: number;
  allocSamples: number;
  calls: number;
  maxMs: number;
  name: string;
  phase: FrameStatsPhase;
  totalMs: number;
}

interface SystemLike {
  fixedUpdate?(step: number): void;
  name?: string;
  update?(delta: number): void;
}
interface RegistryLike {
  fixedUpdate: (step: number) => void;
  systems: SystemLike[];
  update: (delta: number) => void;
}
interface PluginLike {
  name?: string;
  update?(context: unknown): void;
}
interface GameLike {
  cameraController?: { update(delta: number): void };
  pipeline?: { render(): void };
  plugins?: PluginLike[];
  renderer?: { info?: RendererInfo };
  systems?: RegistryLike;
}
interface RendererInfo {
  memory?: { geometries?: number; textures?: number };
  programs?: unknown[] | null;
  render?: { calls?: number; triangles?: number };
}
interface MemoryLike {
  usedJSHeapSize?: number;
}

/** Everything injectable, so tests run without a browser. */
export interface FrameStatsDeps {
  now?: () => number;
  /** A fresh heap reading (bytes) or null; the real one reads `performance.memory`. */
  usedHeapBytes?: () => null | number;
}

/** The singleton the app-level helpers consult. */
let active: FrameStats | null = null;

/** Count a named event (a React render, a poll tick) while frame stats are enabled; otherwise one comparison. */
export function frameCount(name: string): void {
  active?.count(name);
}

/** Time and attribute allocation of `fn` as a named section while enabled; otherwise just calls it. */
export function frameSection<T>(name: string, fn: () => T): T {
  return active === null ? fn() : active.time(name, fn);
}

/** Wrap a function once so each call is a section (the wrapper is a plain forward while disabled). */
export function timedSection<Args extends unknown[], Result>(
  name: string,
  fn: (...args: Args) => Result,
): (...args: Args) => Result {
  return (...args) => (active === null ? fn(...args) : active.time(name, () => fn(...args)));
}

export class FrameStats implements FrameStatsApi {
  private readonly counters = new Map<string, number>();
  private frameDeltaBytes = 0;
  private frameHeapPrev: null | number = null;
  private frameIntervalMax = 0;
  private frameIntervalOver33 = 0;
  private frameIntervalSum = 0;
  private frameIntervals = 0;
  private frames = 0;
  private gcDrops = 0;
  private lastFrameAt: null | number = null;
  private on = false;
  private quantum: null | number = null;
  private readOverhead = 0;
  private readonly restore: (() => void)[] = [];
  private readonly rows = new Map<string, Row>();
  private startedAt = 0;
  private readonly unsupported = new Set<string>();
  private readonly wrappedPlugins = new WeakSet<object>();
  private readonly deps: Required<FrameStatsDeps>;
  private game: GameLike | null = null;

  constructor(deps: FrameStatsDeps = {}) {
    this.deps = {
      now: deps.now ?? ((): number => performance.now()),
      usedHeapBytes: deps.usedHeapBytes ?? realHeapBytes,
    };
  }

  /** Attach to a `Game` (its private members, guarded). Call once after the game exists; enabling later instruments it. */
  attach(game: unknown): void {
    this.game = game as GameLike;
    if (this.on) this.instrument();
  }

  count(name: string, by = 1): void {
    if (!this.on) return;
    this.counters.set(name, (this.counters.get(name) ?? 0) + by);
  }

  disable(): void {
    if (!this.on) return;
    this.on = false;
    for (const undo of this.restore.splice(0).reverse()) undo();
    if (active === this) active = null;
  }

  enable(): void {
    if (this.on) return;
    this.on = true;
    active = this;
    this.calibrate();
    this.reset();
    this.instrument();
  }

  enabled(): boolean {
    return this.on;
  }

  reset(): void {
    this.rows.clear();
    this.counters.clear();
    this.frames = 0;
    this.gcDrops = 0;
    this.frameDeltaBytes = 0;
    this.frameHeapPrev = null;
    this.frameIntervalMax = 0;
    this.frameIntervalOver33 = 0;
    this.frameIntervalSum = 0;
    this.frameIntervals = 0;
    this.lastFrameAt = null;
    this.quantum = null;
    this.startedAt = this.deps.now();
  }

  snapshot(): FrameStatsSnapshot {
    const seconds = Math.max((this.deps.now() - this.startedAt) / 1000, 1e-9);
    const frames = Math.max(this.frames, 1);
    const heapNow = this.deps.usedHeapBytes();
    const rows = [...this.rows.values()].map(
      (row): FrameStatsRow => ({
        allocKB: row.allocBytes / 1024,
        allocKBPerFrame: row.allocBytes / 1024 / frames,
        allocKBPerSecond: row.allocBytes / 1024 / seconds,
        allocSamples: row.allocSamples,
        avgMs: row.calls === 0 ? 0 : row.totalMs / row.calls,
        calls: row.calls,
        maxMs: row.maxMs,
        msPerFrame: row.totalMs / frames,
        name: row.name,
        phase: row.phase,
        totalMs: row.totalMs,
      }),
    );
    rows.sort((a, b) => b.allocKBPerSecond - a.allocKBPerSecond || b.msPerFrame - a.msPerFrame);

    return {
      counters: Object.fromEntries(this.counters),
      enabled: this.on,
      frameIntervalMs: {
        avg: this.frameIntervals === 0 ? 0 : this.frameIntervalSum / this.frameIntervals,
        max: this.frameIntervalMax,
        over33: this.frameIntervalOver33,
      },
      frames: this.frames,
      heap: {
        frameDeltaKBPerSecond: heapNow === null ? null : this.frameDeltaBytes / 1024 / seconds,
        gcDrops: this.gcDrops,
        quantumBytes: this.quantum,
        readOverheadBytes: heapNow === null ? null : this.readOverhead,
        supported: heapNow !== null,
        usedMB: heapNow === null ? null : heapNow / 1048576,
      },
      renderInfo: this.renderInfo(),
      rows,
      seconds,
      unsupported: [...this.unsupported],
    };
  }

  time<T>(name: string, fn: () => T): T {
    return this.measure(name, 'section', fn);
  }

  private calibrate(): void {
    // Back-to-back reads: whatever the second read sees above the first is the probe's own allocation.
    const deltas: number[] = [];
    let previous = this.deps.usedHeapBytes();
    for (let i = 0; i < 200 && previous !== null; i++) {
      const next = this.deps.usedHeapBytes();
      if (next === null) break;
      if (next > previous) deltas.push(next - previous);
      previous = next;
    }
    deltas.sort((a, b) => a - b);
    this.readOverhead = deltas.length === 0 ? 0 : deltas[Math.floor(deltas.length / 2)];
  }

  private frameStarted(): void {
    const now = this.deps.now();
    this.frames++;
    if (this.lastFrameAt !== null) {
      const interval = now - this.lastFrameAt;
      this.frameIntervals++;
      this.frameIntervalSum += interval;
      this.frameIntervalMax = Math.max(this.frameIntervalMax, interval);
      if (interval > 33.4) this.frameIntervalOver33++;
    }
    this.lastFrameAt = now;
    const heap = this.deps.usedHeapBytes();
    if (heap !== null) {
      if (this.frameHeapPrev !== null) {
        const delta = heap - this.frameHeapPrev;
        if (delta >= 0) this.frameDeltaBytes += Math.max(0, delta - this.readOverhead);
      }
      this.frameHeapPrev = heap;
    }
  }

  private instrument(): void {
    const game = this.game;
    if (game === null) {
      this.unsupported.add('game: attach(game) was not called');

      return;
    }
    this.unsupported.clear();
    const registry = game.systems;
    if (registry !== undefined && Array.isArray(registry.systems)) {
      this.patch(registry, 'update', (delta: number): void => {
        this.frameStarted();
        this.wrapNewPlugins();
        for (const system of registry.systems) {
          if (system.update !== undefined) this.measure(system.name ?? '(unnamed)', 'update', () => system.update?.(delta));
        }
      });
      this.patch(registry, 'fixedUpdate', (step: number): void => {
        for (const system of registry.systems) {
          if (system.fixedUpdate !== undefined) {
            this.measure(system.name ?? '(unnamed)', 'fixed', () => system.fixedUpdate?.(step));
          }
        }
      });
    } else {
      this.unsupported.add('systems: Game.systems is not a SystemRegistry (frame loop not instrumented)');
    }
    const camera = game.cameraController;
    if (camera !== undefined && typeof camera.update === 'function') {
      const original = camera.update;
      this.patch(camera, 'update', (delta: number): void =>
        this.measure('camera-controller', 'camera', () => original.call(camera, delta)),
      );
    } else {
      this.unsupported.add('camera: Game.cameraController missing');
    }
    const pipeline = game.pipeline;
    if (pipeline !== undefined && typeof pipeline.render === 'function') {
      const original = pipeline.render;
      this.patch(pipeline, 'render', (): void =>
        this.measure('render-pipeline (CPU submit)', 'render', () => original.call(pipeline)),
      );
    } else {
      this.unsupported.add('render: Game.pipeline missing');
    }
    if (!Array.isArray(game.plugins)) this.unsupported.add('plugins: Game.plugins missing');
    this.wrapNewPlugins();
  }

  /** Replace `target[key]` (own or inherited) and remember how to put it back exactly. */
  private patch<Target extends object, Key extends keyof Target>(target: Target, key: Key, replacement: Target[Key]): void {
    const own = Object.prototype.hasOwnProperty.call(target, key);
    const original = target[key];
    target[key] = replacement;
    this.restore.push(() => {
      if (own) target[key] = original;
      else delete target[key];
    });
  }

  private measure<T>(name: string, phase: FrameStatsPhase, fn: () => T): T {
    if (!this.on) return fn();
    const key = `${phase}:${name}`;
    let row = this.rows.get(key);
    if (row === undefined) {
      row = { allocBytes: 0, allocSamples: 0, calls: 0, maxMs: 0, name, phase, totalMs: 0 };
      this.rows.set(key, row);
    }
    const heapBefore = this.deps.usedHeapBytes();
    const start = this.deps.now();
    try {
      return fn();
    } finally {
      const elapsed = this.deps.now() - start;
      const heapAfter = heapBefore === null ? null : this.deps.usedHeapBytes();
      row.calls++;
      row.totalMs += elapsed;
      if (elapsed > row.maxMs) row.maxMs = elapsed;
      if (heapBefore !== null && heapAfter !== null) {
        const delta = heapAfter - heapBefore;
        if (delta < 0) this.gcDrops++;
        else {
          if (delta > 0 && (this.quantum === null || delta < this.quantum)) this.quantum = delta;
          row.allocBytes += Math.max(0, delta - this.readOverhead);
          row.allocSamples++;
        }
      }
    }
  }

  private renderInfo(): FrameStatsSnapshot['renderInfo'] {
    const info = this.game?.renderer?.info;
    if (info === undefined) return null;

    return {
      calls: info.render?.calls ?? 0,
      geometries: info.memory?.geometries ?? 0,
      programs: info.programs?.length ?? 0,
      textures: info.memory?.textures ?? 0,
      triangles: info.render?.triangles ?? 0,
    };
  }

  private wrapNewPlugins(): void {
    const plugins = this.game?.plugins;
    if (!Array.isArray(plugins)) return;
    for (const plugin of plugins) {
      if (typeof plugin.update !== 'function' || this.wrappedPlugins.has(plugin)) continue;
      this.wrappedPlugins.add(plugin);
      const original = plugin.update;
      this.patch(plugin, 'update', (context: unknown): void =>
        this.measure(plugin.name ?? '(unnamed plugin)', 'plugin', () => original.call(plugin, context)),
      );
      this.restore.push(() => this.wrappedPlugins.delete(plugin));
    }
  }
}

function realHeapBytes(): null | number {
  if (typeof performance === 'undefined') return null;
  const memory = (performance as unknown as { memory?: MemoryLike }).memory;

  return typeof memory?.usedJSHeapSize === 'number' ? memory.usedJSHeapSize : null;
}

/**
 * Create the stats object, publish it as `window.__opensaFrameStats` and enable it when the page URL asks for it
 * (`?framestats=1`). Returns the object (also for the host to `attach(game)` to).
 */
export function installFrameStats(
  target: { __opensaFrameStats?: FrameStatsApi },
  search = '',
  deps: FrameStatsDeps = {},
): FrameStats {
  const stats = new FrameStats(deps);
  target.__opensaFrameStats = stats;
  if (new URLSearchParams(search).get('framestats') === '1') stats.enable();

  return stats;
}
