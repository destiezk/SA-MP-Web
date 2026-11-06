import { afterEach, describe, expect, it } from 'vitest';

import { SystemRegistry } from '../core/system';
import { frameCount, frameSection, installFrameStats, timedSection, FrameStats } from './frame-stats';

/** A controllable clock and heap: `spend(ms, bytes)` is "work happened". */
function fakes(heap: boolean | number = true): {
  heapBytes: () => number;
  spend: (ms: number, bytes?: number) => void;
  deps: { now: () => number; usedHeapBytes: () => null | number };
  gc: (bytes: number) => void;
} {
  let now = 1000;
  let used = 50_000_000;

  return {
    deps: { now: () => now, usedHeapBytes: () => (heap === false ? null : used) },
    gc: (bytes) => {
      used -= bytes;
    },
    heapBytes: () => used,
    spend: (ms, bytes = 0) => {
      now += ms;
      used += bytes;
    },
  };
}

function fakeGame(registry = new SystemRegistry()): {
  game: Record<string, unknown>;
  pipelineCalls: number[];
  plugins: { name: string; update?: (context: unknown) => void }[];
  registry: SystemRegistry;
} {
  const pipelineCalls: number[] = [];
  const plugins: { name: string; update?: (context: unknown) => void }[] = [];

  return {
    game: {
      cameraController: { update: (): void => undefined },
      pipeline: { render: (): void => void pipelineCalls.push(1) },
      plugins,
      renderer: { info: { memory: { geometries: 11, textures: 22 }, programs: [1, 2, 3], render: { calls: 33, triangles: 4400 } } },
      systems: registry,
    },
    pipelineCalls,
    plugins,
    registry,
  };
}

afterEach(() => {
  // a test that leaves stats enabled must not leak into the next one
  new FrameStats().enable();
  new FrameStats().disable();
});

describe('frame stats', () => {
  describe('negative cases (off by default)', () => {
    it('installs a disabled object and wraps nothing until enabled', () => {
      const f = fakes();
      const { game, registry } = fakeGame();
      const target: { __opensaFrameStats?: FrameStats } = {};
      const stats = installFrameStats(target, '', f.deps);
      stats.attach(game);
      expect(target.__opensaFrameStats).toBe(stats);
      expect(stats.enabled()).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(registry, 'update')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(registry, 'fixedUpdate')).toBe(false);
      expect(stats.snapshot()).toMatchObject({ enabled: false, frames: 0, rows: [] });
    });

    it('only ?framestats=1 enables it', () => {
      for (const search of ['', '?framestats=0', '?framestats=true', '?other=1', '?framestats=']) {
        const stats = installFrameStats({}, search, fakes().deps);
        expect(stats.enabled()).toBe(false);
      }
      const on = installFrameStats({}, '?a=b&framestats=1', fakes().deps);
      expect(on.enabled()).toBe(true);
      on.disable();
    });

    it('frameSection / frameCount / timedSection are plain pass-throughs while disabled', () => {
      expect(frameSection('x', () => 42)).toBe(42);
      frameCount('x');
      const wrapped = timedSection('x', (a: number, b: number) => a + b);
      expect(wrapped(2, 3)).toBe(5);
      const stats = installFrameStats({}, '', fakes().deps);
      stats.enable();
      expect(stats.snapshot().rows).toEqual([]);
      stats.disable();
    });

    it('explains what it cannot instrument instead of throwing', () => {
      const stats = new FrameStats(fakes().deps);
      stats.attach({});
      stats.enable();
      const reasons = stats.snapshot().unsupported.join('|');
      expect(reasons).toContain('systems');
      expect(reasons).toContain('camera');
      expect(reasons).toContain('render');
      expect(reasons).toContain('plugins');
      stats.disable();
      const unattached = new FrameStats(fakes().deps);
      unattached.enable();
      expect(unattached.snapshot().unsupported[0]).toContain('attach');
      unattached.disable();
    });

    it('disable() puts every original method back and stops counting', () => {
      const f = fakes();
      const { game, plugins, registry } = fakeGame();
      const pluginUpdate = (): void => undefined;
      plugins.push({ name: 'p', update: pluginUpdate });
      const stats = new FrameStats(f.deps);
      stats.attach(game);
      registry.add({ name: 's', update: () => f.spend(1, 100) });
      stats.enable();
      registry.update(0.016);
      expect(stats.snapshot().rows.some((row) => row.name === 's')).toBe(true);
      stats.disable();
      expect(Object.prototype.hasOwnProperty.call(registry, 'update')).toBe(false);
      expect(plugins[0].update).toBe(pluginUpdate);
      const before = stats.snapshot().frames;
      registry.update(0.016);
      expect(stats.snapshot().frames).toBe(before);
    });

    it('drops a heap sample that went negative (a GC inside the section) instead of subtracting allocation', () => {
      const f = fakes();
      const { game, registry } = fakeGame();
      const stats = new FrameStats(f.deps);
      stats.attach(game);
      registry.add({ name: 'gcd', update: () => f.gc(5_000_000) });
      registry.add({ name: 'alloc', update: () => f.spend(1, 2000) });
      stats.enable();
      for (let i = 0; i < 10; i++) registry.update(0.016);
      const snapshot = stats.snapshot();
      expect(snapshot.heap.gcDrops).toBe(10);
      expect(snapshot.rows.find((row) => row.name === 'gcd')).toMatchObject({ allocKB: 0, allocSamples: 0, calls: 10 });
      expect(snapshot.rows.find((row) => row.name === 'alloc')?.allocKB).toBeCloseTo((2000 * 10) / 1024, 5);
      stats.disable();
    });

    it('records times only when the browser has no performance.memory', () => {
      const f = fakes(false);
      const { game, registry } = fakeGame();
      const stats = new FrameStats(f.deps);
      stats.attach(game);
      registry.add({ name: 's', update: () => f.spend(2) });
      stats.enable();
      registry.update(0.016);
      const snapshot = stats.snapshot();
      expect(snapshot.heap).toMatchObject({ supported: false, usedMB: null, frameDeltaKBPerSecond: null });
      expect(snapshot.rows.find((row) => row.name === 's')).toMatchObject({ allocKB: 0, allocSamples: 0, totalMs: 2 });
      stats.disable();
    });

    it('lets an exception through but still records the call', () => {
      const f = fakes();
      const stats = new FrameStats(f.deps);
      stats.enable();
      expect(() =>
        stats.time('boom', () => {
          f.spend(3);
          throw new Error('x');
        }),
      ).toThrow('x');
      expect(stats.snapshot().rows[0]).toMatchObject({ calls: 1, name: 'boom', totalMs: 3 });
      stats.disable();
    });
  });

  describe('positive cases', () => {
    it('attributes time and allocation per system, per phase, ranked by allocation rate', () => {
      const f = fakes();
      const { game, registry } = fakeGame();
      const stats = new FrameStats(f.deps);
      stats.attach(game);
      const seen: number[] = [];
      registry.add({ name: 'big', update: (delta) => { seen.push(delta); f.spend(2, 40_000); } });
      registry.add({ name: 'small', fixedUpdate: () => f.spend(0.5, 1_000), update: () => f.spend(1, 1_000) });
      registry.add({ name: 'fixed-only', fixedUpdate: () => f.spend(0.25, 8_000) });
      stats.enable();
      for (let i = 0; i < 100; i++) {
        registry.fixedUpdate(1 / 60);
        registry.update(0.016);
        f.spend(13);
      }
      expect(seen).toHaveLength(100);
      expect(seen[0]).toBe(0.016); // arguments reach the system unchanged
      const snapshot = stats.snapshot();
      expect(snapshot.frames).toBe(100);
      const row = (name: string, phase: string): FrameStatsRowLike => snapshot.rows.find((r) => r.name === name && r.phase === phase)!;
      expect(row('big', 'update')).toMatchObject({ calls: 100, totalMs: 200 });
      expect(row('big', 'update').allocKB).toBeCloseTo((40_000 * 100) / 1024, 3);
      expect(row('small', 'update').allocKB).toBeCloseTo((1_000 * 100) / 1024, 3);
      expect(row('small', 'fixed').totalMs).toBeCloseTo(50, 5);
      expect(row('fixed-only', 'fixed').allocKB).toBeCloseTo((8_000 * 100) / 1024, 3);
      expect(snapshot.rows.map((r) => `${r.phase}:${r.name}`)).toEqual(['update:big', 'fixed:fixed-only', 'update:small', 'fixed:small']);
      expect(row('big', 'update').msPerFrame).toBeCloseTo(2, 5);
      expect(row('big', 'update').allocKBPerFrame).toBeCloseTo(40_000 / 1024, 3);
      stats.disable();
    });

    it('times plugins (including ones added after enable), the camera, the render submit and counts the frame interval', () => {
      const f = fakes();
      const { game, pipelineCalls, plugins, registry } = fakeGame();
      const stats = new FrameStats(f.deps);
      stats.attach(game);
      plugins.push({ name: 'early', update: () => f.spend(1, 10) });
      stats.enable();
      const camera = game.cameraController as { update: (d: number) => void };
      const pipeline = game.pipeline as { render: () => void };
      for (let i = 0; i < 5; i++) {
        registry.update(0.016);
        plugins[0].update?.({});
        camera.update(0.016);
        pipeline.render();
        f.spend(15);
      }
      const snapshot = stats.snapshot();
      const names = snapshot.rows.map((r) => `${r.phase}:${r.name}`);
      expect(names).toEqual(expect.arrayContaining(['plugin:early', 'camera:camera-controller', 'render:render-pipeline (CPU submit)']));
      expect(pipelineCalls).toHaveLength(5); // the real render still ran every time
      plugins.push({ name: 'late', update: () => f.spend(2, 20) });
      plugins[1].update?.({}); // not wrapped yet: nothing recorded
      expect(stats.snapshot().rows.find((r) => r.name === 'late')).toBeUndefined();
      registry.update(0.016); // the next frame boundary wraps it
      plugins[1].update?.({});
      expect(stats.snapshot().rows.find((r) => r.name === 'late')?.calls).toBe(1);
      expect(snapshot.frameIntervalMs.max).toBeGreaterThan(14);
      stats.disable();
    });

    it('marks named sections, counts events, and reports renderer info', () => {
      const f = fakes();
      const { game } = fakeGame();
      const stats = new FrameStats(f.deps);
      stats.attach(game);
      stats.enable();
      const poll = timedSection('radar.poll', (n: number) => { f.spend(0.4, 26_000); return n * 2; });
      expect(poll(21)).toBe(42);
      expect(frameSection('radar.repaint', () => { f.spend(0.1, 2_000); return 'ok'; })).toBe('ok');
      frameCount('hud.render');
      frameCount('hud.render');
      const snapshot = stats.snapshot();
      expect(snapshot.counters).toEqual({ 'hud.render': 2 });
      expect(snapshot.rows.find((r) => r.name === 'radar.poll')).toMatchObject({ calls: 1, phase: 'section' });
      expect(snapshot.renderInfo).toEqual({ calls: 33, geometries: 11, programs: 3, textures: 22, triangles: 4400 });
      stats.disable();
      expect(frameSection('radar.repaint', () => 7)).toBe(7); // disabled again: plain call
    });

    it('subtracts the calibrated cost of reading the heap, and reports the smallest step it saw', () => {
      let now = 0;
      let used = 10_000_000;
      let reads = 0;
      const deps = {
        now: () => now,
        usedHeapBytes: () => {
          reads++;
          used += 48; // every read allocates 48 bytes, like `performance.memory`
          return used;
        },
      };
      const stats = new FrameStats(deps);
      stats.enable();
      stats.time('empty', () => undefined);
      stats.time('work', () => { used += 1000; now += 1; });
      const snapshot = stats.snapshot();
      expect(snapshot.heap.readOverheadBytes).toBe(48);
      expect(snapshot.rows.find((r) => r.name === 'empty')?.allocKB).toBe(0);
      expect(snapshot.rows.find((r) => r.name === 'work')?.allocKB).toBeCloseTo(1000 / 1024, 5);
      expect(snapshot.heap.quantumBytes).toBe(48);
      expect(reads).toBeGreaterThan(0);
      stats.disable();
    });

    it('reset() starts a clean window', () => {
      const f = fakes();
      const stats = new FrameStats(f.deps);
      stats.enable();
      stats.time('a', () => f.spend(1, 100));
      stats.count('c');
      stats.reset();
      expect(stats.snapshot()).toMatchObject({ counters: {}, frames: 0, rows: [] });
      stats.disable();
    });

    it('enable() and disable() are idempotent', () => {
      const stats = new FrameStats(fakes().deps);
      stats.enable();
      stats.enable();
      expect(stats.enabled()).toBe(true);
      stats.disable();
      stats.disable();
      expect(stats.enabled()).toBe(false);
    });
  });
});

interface FrameStatsRowLike {
  allocKB: number;
  allocKBPerFrame: number;
  msPerFrame: number;
  totalMs: number;
}
