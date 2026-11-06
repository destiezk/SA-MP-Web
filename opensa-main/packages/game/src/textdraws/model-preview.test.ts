import { describe, expect, it, vi } from 'vitest';

import type { ModelPreviewParams, PreviewRenderer, PreviewSubject } from './model-preview';

import { createModelPreviewResolver, PREVIEW_PLACEHOLDER_IMAGE, previewParamsOf } from './model-preview';
import { HIDDEN_IMAGE } from './sprite-resolver';
import { modelView } from './test-draws';

interface FakeSubject extends PreviewSubject {
  disposed: number;
  model: number;
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

function harness(overrides: Partial<Parameters<typeof createModelPreviewResolver<FakeSubject>>[0]> = {}) {
  const frames = manualFrames();
  const subjects: FakeSubject[] = [];
  const loads: number[] = [];
  const renders: { disposedAtRender: number; model: number; params: ModelPreviewParams }[] = [];
  const rendererDisposed = vi.fn();
  const created = vi.fn();
  const renderer: PreviewRenderer<FakeSubject> = {
    dispose: rendererDisposed,
    render: (subject, params) => {
      renders.push({ disposedAtRender: subject.disposed, model: subject.model, params });

      return `data:image/png;base64,M${subject.model}R${params.rotation.z}`;
    },
  };
  const resolve = createModelPreviewResolver<FakeSubject>({
    createRenderer: () => {
      created();

      return renderer;
    },
    frame: frames.frame,
    loadModel: (model) => {
      loads.push(model);
      const subject: FakeSubject = {
        dispose() {
          subject.disposed += 1;
        },
        disposed: 0,
        model,
      };
      subjects.push(subject);

      return Promise.resolve(subject);
    },
    ...overrides,
  });

  return { created, frames, loads, renderer, rendererDisposed, renders, resolve, subjects };
}

/** Frames the test pumps by hand (one call = one animation frame). */
function manualFrames() {
  const pending: (() => void)[] = [];
  let scheduled = 0;

  return {
    frame: (callback: () => void): (() => void) => {
      scheduled += 1;
      pending.push(callback);

      return (): void => {
        const index = pending.indexOf(callback);
        if (index >= 0) pending.splice(index, 1);
      };
    },
    pending: () => pending.length,
    runFrame: async (): Promise<void> => {
      const callbacks = pending.splice(0);
      for (const callback of callbacks) callback();
      await flush();
    },
    scheduled: () => scheduled,
  };
}

const tile = (model: number, rz = 0) => modelView({ Model: model, Rotation: { x: 0, y: 0, z: rz } });

describe('previewParamsOf', () => {
  describe('negative cases', () => {
    it.each([-1, 1.5, Number.NaN, 70_000])('rejects model id %s', (Model) => {
      expect(previewParamsOf(tile(0).draw && { ...tile(0).draw, Model })).toBeNull();
    });

    it('rejects non-finite or absurd rotation and zoom', () => {
      const base = tile(1).draw;

      expect(previewParamsOf({ ...base, Zoom: Number.NaN })).toBeNull();
      expect(previewParamsOf({ ...base, Rotation: { x: Infinity, y: 0, z: 0 } })).toBeNull();
      expect(previewParamsOf({ ...base, Rotation: { x: 0, y: 1e9, z: 0 } })).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('clamps zoom and rounds float noise so equal-looking requests share one key', () => {
      const base = tile(7).draw;
      const a = previewParamsOf({ ...base, Rotation: { x: -16.0000001, y: 0, z: -55 }, Zoom: 0.9400001 });
      const b = previewParamsOf({ ...base, Rotation: { x: -16, y: 0, z: -55 }, Zoom: 0.94 });

      expect(a?.key).toBe(b?.key);
      expect(previewParamsOf({ ...base, Zoom: 0 })?.params.zoom).toBe(0.05);
      expect(previewParamsOf({ ...base, Zoom: 1e6 })?.params.zoom).toBe(20);
    });
  });
});

describe('createModelPreviewResolver', () => {
  describe('negative cases', () => {
    it('returns the hidden image (never "Model N") for an invalid request and schedules nothing', () => {
      const { frames, resolve } = harness();

      expect(resolve(tile(-5))).toBe(HIDDEN_IMAGE);
      expect(frames.scheduled()).toBe(0);
    });

    it('does not create the renderer, or load, until a frame runs (lazy)', () => {
      const { created, loads, resolve } = harness();
      resolve(tile(1));

      expect(created).not.toHaveBeenCalled();
      expect(loads).toEqual([]);
    });

    it('shows the neutral placeholder (never a blank tile) for a model that does not exist, with no retry', async () => {
      let clock = 0;
      const loadModel = vi.fn(() => Promise.resolve(null));
      const { frames, resolve } = harness({ loadModel, now: () => clock, retryAfterMs: 1000 });
      resolve(tile(3));
      await frames.runFrame();
      await frames.runFrame();

      expect(resolve(tile(3))).toBe(PREVIEW_PLACEHOLDER_IMAGE);
      expect(resolve(tile(3))).toBe(PREVIEW_PLACEHOLDER_IMAGE);
      expect(frames.pending()).toBe(0);
      expect(loadModel).toHaveBeenCalledTimes(1);
      clock = 10 * 60_000;
      resolve(tile(3));
      await frames.runFrame();

      expect(loadModel).toHaveBeenCalledTimes(1);
    });

    it('fails every pending rotation of an unbuildable model together (one load, not N)', async () => {
      const loadModel = vi.fn(() => Promise.resolve(null));
      const { frames, resolve } = harness({ loadModel });
      for (let rz = 0; rz < 10; rz += 1) resolve(tile(9, rz));
      await frames.runFrame();
      await frames.runFrame();

      expect(loadModel).toHaveBeenCalledTimes(1);
    });

    it('treats a loader that throws or rejects as a failure and shows the placeholder', async () => {
      const { frames, resolve } = harness({
        loadModel: () => {
          throw new Error('sync');
        },
      });
      const rejecting = harness({ loadModel: () => Promise.reject(new Error('async')) });
      resolve(tile(1));
      rejecting.resolve(tile(1));
      await frames.runFrame();
      await rejecting.frames.runFrame();

      expect(resolve(tile(1))).toBe(PREVIEW_PLACEHOLDER_IMAGE);
      expect(rejecting.resolve(tile(1))).toBe(PREVIEW_PLACEHOLDER_IMAGE);
    });

    it('disables previews (all hidden, subjects freed) when the renderer cannot be created', async () => {
      const { frames, resolve, subjects } = harness({
        createRenderer: () => {
          throw new Error('no WebGL');
        },
      });
      resolve(tile(1));
      await frames.runFrame();
      await frames.runFrame();

      expect(resolve(tile(2))).toBe(PREVIEW_PLACEHOLDER_IMAGE);
      expect(subjects[0].disposed).toBe(1);
    });

    it('treats a render that returns null or an unsafe string as a failure', async () => {
      for (const output of [null, 'https://x/a.png']) {
        const { frames, resolve } = harness({
          createRenderer: () => ({ dispose: vi.fn(), render: () => output }),
        });
        resolve(tile(1));
        await frames.runFrame();
        await frames.runFrame();

        expect(resolve(tile(1))).toBe(PREVIEW_PLACEHOLDER_IMAGE);
      }
    });

    it('never renders more than maxRendersPerFrame per frame and loads at most maxConcurrentLoads at once', async () => {
      const { frames, loads, renders, resolve } = harness({ maxConcurrentLoads: 2, maxRendersPerFrame: 2 });
      for (let model = 0; model < 21; model += 1) resolve(tile(model));
      let maxRendersInFrame = 0;
      for (let i = 0; i < 40 && frames.pending() > 0; i += 1) {
        const before = renders.length;
        await frames.runFrame();
        maxRendersInFrame = Math.max(maxRendersInFrame, renders.length - before);
      }

      expect(maxRendersInFrame).toBeLessThanOrEqual(2);
      expect(renders).toHaveLength(21);
      expect(new Set(loads).size).toBe(21);
    });

    it('renders at most maxRendersPerFrame even when many rotations of one loaded model are ready', async () => {
      const { frames, renders, resolve } = harness({ maxRendersPerFrame: 2 });
      for (let rz = 0; rz < 10; rz += 1) resolve(tile(1, rz));
      await frames.runFrame(); // starts the single load
      const perFrame: number[] = [];
      for (let i = 0; i < 10 && frames.pending() > 0; i += 1) {
        const before = renders.length;
        await frames.runFrame();
        perFrame.push(renders.length - before);
      }

      expect(renders).toHaveLength(10);
      expect(Math.max(...perFrame)).toBe(2);
    });

    it('bounds the queue and lets the newest request win (a spinning preview)', async () => {
      const { frames, renders, resolve } = harness({ maxQueued: 3 });
      for (let rz = 0; rz < 500; rz += 1) resolve(tile(1, rz));
      for (let i = 0; i < 10; i += 1) await frames.runFrame();

      expect(renders.length).toBeLessThanOrEqual(5);
      expect(renders.map((r) => r.params.rotation.z)).toContain(499);
    });

    it('keeps the cache within its caps for thousands of distinct rotations', async () => {
      const { frames, renders, resolve } = harness({ maxCachedImages: 8, maxQueued: 1000 });
      for (let rz = 0; rz < 200; rz += 1) resolve(tile(1, rz));
      for (let i = 0; i < 300; i += 1) await frames.runFrame();
      const before = renders.length;
      resolve(tile(1, 0)); // evicted long ago
      resolve(tile(1, 199)); // still cached
      await frames.runFrame();

      expect(renders.length - before).toBe(1);
    });

    it('frees everything on dispose and ignores a load that finishes afterwards', async () => {
      let finish: (subject: FakeSubject) => void = () => undefined;
      const late: FakeSubject = { dispose: () => (late.disposed += 1), disposed: 0, model: 5 };
      const { frames, rendererDisposed, resolve, subjects } = harness({
        loadModel: () =>
          new Promise<FakeSubject>((done) => {
            finish = done;
          }),
      });
      resolve(tile(5));
      await frames.runFrame();
      resolve.dispose();
      finish(late);
      await flush();

      expect(late.disposed).toBe(1);
      expect(resolve(tile(5))).toBe(HIDDEN_IMAGE);
      expect(frames.pending()).toBe(0);
      expect(subjects).toHaveLength(0);
      expect(rendererDisposed).not.toHaveBeenCalled();
    });
  });

  describe('positive cases', () => {
    it('renders 21 skin tiles through ONE renderer, caches them, and notifies subscribers', async () => {
      const { created, frames, renders, resolve } = harness();
      const listener = vi.fn();
      resolve.subscribe(listener);
      for (let model = 0; model < 21; model += 1) resolve(tile(model));
      for (let i = 0; i < 40 && frames.pending() > 0; i += 1) await frames.runFrame();

      expect(created).toHaveBeenCalledTimes(1);
      expect(renders).toHaveLength(21);
      expect(listener).toHaveBeenCalled();
      expect(resolve(tile(3))).toBe('url("data:image/png;base64,M3R0")');
      expect(renders).toHaveLength(21);
    });

    it('passes rotation, zoom and colours to the loader/renderer and keys the cache by them', async () => {
      const loadModel = vi.fn((model: number) => Promise.resolve({ dispose: () => undefined, disposed: 0, model }));
      const { frames, renders, resolve } = harness({ loadModel });
      const view = modelView({
        Color1: 16,
        Color2: 0,
        Model: 560,
        Rotation: { x: -4, y: 0, z: -19 },
        Zoom: 0.94,
      });
      resolve(view);
      await frames.runFrame();
      await frames.runFrame();

      expect(loadModel).toHaveBeenCalledWith(560, { color1: 16, color2: 0 });
      expect(renders[0].params).toMatchObject({ rotation: { x: -4, y: 0, z: -19 }, zoom: 0.94 });
      expect(resolve(view)).toMatch(/^url\("data:image\/png/);
      expect(resolve(modelView({ ...view.draw, Zoom: 2 }))).toBe(HIDDEN_IMAGE);
    });

    it('reuses a loaded model for other rotations (one load, several renders) and disposes it once evicted', async () => {
      const { frames, loads, resolve, subjects } = harness({ maxSubjects: 1 });
      resolve(tile(1, 0));
      resolve(tile(1, 90));
      for (let i = 0; i < 5; i += 1) await frames.runFrame();

      expect(loads).toEqual([1]);
      resolve(tile(2, 0));
      for (let i = 0; i < 5; i += 1) await frames.runFrame();

      expect(subjects.map((s) => s.disposed)).toEqual([1, 0]);
    });

    it('keeps an evicted model alive until the last job that claimed it has rendered', async () => {
      let finishB: (subject: FakeSubject) => void = () => undefined;
      const modelB: FakeSubject = { dispose: () => (modelB.disposed += 1), disposed: 0, model: 2 };
      const modelA: FakeSubject = { dispose: () => (modelA.disposed += 1), disposed: 0, model: 1 };
      const { frames, renders, resolve } = harness({
        loadModel: (model) =>
          model === 1
            ? Promise.resolve(modelA)
            : new Promise<FakeSubject>((done) => {
                finishB = done;
              }),
        maxRendersPerFrame: 1,
        maxSubjects: 1,
      });
      resolve(tile(1, 0));
      resolve(tile(1, 90));
      resolve(tile(1, 180));
      resolve(tile(2, 0));
      await frames.runFrame(); // starts both loads; A resolves, B stays pending
      await frames.runFrame(); // first A job renders, the other two claim A
      finishB(modelB); // caches B, evicts A while two jobs still hold it
      await flush();
      for (let i = 0; i < 8; i += 1) await frames.runFrame();

      expect(renders.map((r) => r.model).sort()).toEqual([1, 1, 1, 2]);
      expect(renders.every((r) => r.disposedAtRender === 0)).toBe(true);
      expect(modelA.disposed).toBe(1);
    });

    it('never disposes a subject another job still holds', async () => {
      const { frames, renders, resolve, subjects } = harness({ maxRendersPerFrame: 1, maxSubjects: 1 });
      resolve(tile(1, 0));
      resolve(tile(2, 0));
      resolve(tile(1, 90));
      for (let i = 0; i < 12; i += 1) await frames.runFrame();

      expect(renders).toHaveLength(3);
      expect(renders.every((r) => r.disposedAtRender === 0)).toBe(true);
      expect(subjects.every((s) => s.disposed <= 1)).toBe(true);
      expect(subjects.filter((s) => s.disposed === 0).length).toBeLessThanOrEqual(1); // only the cached one survives
    });
  });
});

async function drain(frames: ReturnType<typeof manualFrames>, max = 60): Promise<void> {
  for (let i = 0; i < max && frames.pending() > 0; i += 1) await frames.runFrame();
}

/** A timer fake: jobs fire when the test advances time. */
function fakeTimers() {
  let at = 0;
  const timers: { at: number; callback: () => void; handle: number }[] = [];
  let next = 1;

  return {
    advance(ms: number): void {
      at += ms;
      for (const timer of timers.filter((t) => t.at <= at)) {
        timers.splice(timers.indexOf(timer), 1);
        timer.callback();
      }
    },
    clear: (handle: unknown): void => {
      const index = timers.findIndex((t) => t.handle === handle);
      if (index >= 0) timers.splice(index, 1);
    },
    now: (): number => at,
    pending: (): number => timers.length,
    set: (callback: () => void, ms: number): unknown => {
      timers.push({ at: at + ms, callback, handle: next });

      return next++;
    },
  };
}

describe('createModelPreviewResolver: failures are never final blanks', () => {
  describe('negative cases', () => {
    it('shows the placeholder while a failed attempt waits for its retry, and stops retrying after maxRetries', async () => {
      const timers = fakeTimers();
      const loadModel = vi.fn(() => Promise.reject(new Error('asset missing')));
      const { frames, resolve } = harness({
        clearTimer: timers.clear,
        loadModel,
        maxRetries: 3,
        now: timers.now,
        retryAfterMs: 1000,
        setTimer: timers.set,
      });
      resolve(tile(5));
      await drain(frames);

      expect(resolve(tile(5))).toBe(PREVIEW_PLACEHOLDER_IMAGE);
      for (let attempt = 0; attempt < 6; attempt += 1) {
        timers.advance(10_000);
        resolve(tile(5));
        await drain(frames);
      }

      expect(loadModel).toHaveBeenCalledTimes(3);
      expect(resolve(tile(5))).toBe(PREVIEW_PLACEHOLDER_IMAGE);
      expect(timers.pending()).toBe(0);
    });

    it('does not cache an empty render as the final image', async () => {
      let drawn = false;
      const { frames, resolve } = harness({
        createRenderer: () => ({ dispose: vi.fn(), render: () => (drawn ? 'data:image/png;base64,REAL' : null) }),
        now: () => 0,
        retryAfterMs: 0,
      });
      resolve(tile(1));
      await drain(frames);

      expect(resolve(tile(1))).toBe(PREVIEW_PLACEHOLDER_IMAGE);
      drawn = true;
      resolve(tile(1));
      await drain(frames);

      expect(resolve(tile(1))).toBe('url("data:image/png;base64,REAL")');
    });
  });

  describe('positive cases', () => {
    it('retries after the delay: a timer notifies subscribers, the next ask loads again, and the real image replaces the placeholder', async () => {
      const timers = fakeTimers();
      let attempts = 0;
      const { frames, resolve } = harness({
        clearTimer: timers.clear,
        loadModel: (model) => {
          attempts += 1;
          if (attempts === 1) return Promise.reject(new Error('chunk not ready'));
          const subject: FakeSubject = { dispose: () => undefined, disposed: 0, model };

          return Promise.resolve(subject);
        },
        now: timers.now,
        retryAfterMs: 1000,
        setTimer: timers.set,
      });
      const listener = vi.fn();
      resolve.subscribe(listener);
      resolve(tile(2));
      await drain(frames);

      expect(resolve(tile(2))).toBe(PREVIEW_PLACEHOLDER_IMAGE);
      listener.mockClear();
      timers.advance(1001);

      expect(listener).toHaveBeenCalled();
      resolve(tile(2));
      await drain(frames);

      expect(resolve(tile(2))).toMatch(/^url\("data:image\/png/);
      expect(resolve.stats().retries).toBe(1);
    });
  });
});

describe('createModelPreviewResolver: frame budget, hidden tiles, memory, counters', () => {
  describe('negative cases', () => {
    it('stops starting renders once the frame budget is spent (but always renders at least one)', async () => {
      let time = 0;
      const { frames, renders, resolve } = harness({
        budgetMs: 4,
        clock: () => time,
        createRenderer: () => ({
          dispose: vi.fn(),
          render: () => {
            time += 3; // each render costs 3 ms
            renders.push({ disposedAtRender: 0, model: 0, params: {} as ModelPreviewParams });

            return 'data:image/png;base64,X';
          },
        }),
        maxRendersPerFrame: 10,
      });
      for (let rz = 0; rz < 8; rz += 1) resolve(tile(1, rz));
      await frames.runFrame(); // the single load starts
      const perFrame: number[] = [];
      for (let i = 0; i < 20 && frames.pending() > 0; i += 1) {
        const before = renders.length;
        await frames.runFrame();
        perFrame.push(renders.length - before);
      }

      expect(renders).toHaveLength(8);
      expect(Math.max(...perFrame)).toBe(2); // 3 ms < 4 ms allows a 2nd, 6 ms >= 4 ms stops
    });

    it('one very slow render (10 ms) still makes progress: exactly one per frame', async () => {
      let time = 0;
      const rendered: number[] = [];
      const { frames, resolve } = harness({
        budgetMs: 4,
        clock: () => time,
        createRenderer: () => ({
          dispose: vi.fn(),
          render: () => {
            time += 10;
            rendered.push(time);

            return 'data:image/png;base64,X';
          },
        }),
        maxRendersPerFrame: 10,
      });
      for (let rz = 0; rz < 3; rz += 1) resolve(tile(1, rz));
      await frames.runFrame();
      await frames.runFrame();

      expect(rendered).toHaveLength(1);
      await frames.runFrame();

      expect(rendered).toHaveLength(2);
    });

    it('staggers model loads: at most one load starts per frame even with free slots', async () => {
      const { frames, loads, resolve } = harness({ maxConcurrentLoads: 4 });
      for (let model = 10; model < 16; model += 1) resolve(tile(model));
      await frames.runFrame();

      expect(loads).toHaveLength(1);
      await frames.runFrame();

      expect(loads.length).toBeLessThanOrEqual(3);
    });

    it('does not render tiles that stopped asking (hidden / off-screen): stale queued requests are dropped', async () => {
      const timers = fakeTimers();
      const { frames, renders, resolve } = harness({ now: timers.now, setTimer: timers.set, staleMs: 1000 });
      for (let model = 0; model < 6; model += 1) resolve(tile(model));
      timers.advance(1500); // nobody re-asks: the tiles were hidden
      await drain(frames);

      expect(renders).toHaveLength(0);
      expect(resolve.stats().dropped).toBe(6);
    });

    it('keeps requests that are re-asked (visible tiles) and re-queues dropped ones when asked again', async () => {
      const timers = fakeTimers();
      const { frames, renders, resolve } = harness({ now: timers.now, setTimer: timers.set, staleMs: 1000 });
      resolve(tile(1));
      resolve(tile(2));
      timers.advance(800);
      resolve(tile(1)); // still visible
      timers.advance(400); // tile 2 is now 1200 ms old
      await drain(frames);

      expect(renders.map((r) => r.model)).toEqual([1]);
      resolve(tile(2));
      await drain(frames);

      expect(renders.map((r) => r.model).sort()).toEqual([1, 2]);
    });

    it('caps the loaded-model pool by estimated bytes and disposes evicted models', async () => {
      const made: FakeSubject[] = [];
      const { frames, resolve } = harness({
        loadModel: (model) => {
          const subject: FakeSubject & { bytes: number } = {
            bytes: 30,
            dispose: () => (subject.disposed += 1),
            disposed: 0,
            model,
          };
          made.push(subject);

          return Promise.resolve(subject);
        },
        maxSubjectBytes: 50,
        maxSubjects: 10,
      });
      for (let model = 0; model < 5; model += 1) resolve(tile(model));
      await drain(frames);

      expect(resolve.stats().subjectBytes).toBeLessThanOrEqual(50);
      expect(resolve.stats().subjects).toBe(1);
      expect(made.filter((m) => m.disposed === 0)).toHaveLength(1);
      expect(made.every((m) => m.disposed <= 1)).toBe(true);
    });
  });

  describe('positive cases', () => {
    it('exposes counters: renders, loads, failures, evictions, ms spent, bytes, queue, gpu', async () => {
      let time = 0;
      const { frames, resolve } = harness({
        clock: () => (time += 1),
        createRenderer: () => ({
          dispose: vi.fn(),
          render: () => 'data:image/png;base64,X',
          stats: () => ({ geometries: 2, programs: 1, textures: 3 }),
        }),
        loadModel: (model) => {
          if (model === 99) return Promise.resolve(null);
          const subject: FakeSubject & { bytes: number } = { bytes: 100, dispose: () => undefined, disposed: 0, model };

          return Promise.resolve(subject);
        },
        maxCachedImages: 2,
      });
      for (const model of [1, 2, 3, 99]) resolve(tile(model));
      await drain(frames);
      const stats = resolve.stats();

      expect(stats.renders).toBe(3);
      expect(stats.loads).toBe(4);
      expect(stats.failures).toBe(1);
      expect(stats.unsupported).toBe(1);
      expect(stats.evictions).toBeGreaterThanOrEqual(1);
      expect(stats.msSpent).toBeGreaterThan(0);
      expect(stats.maxFrameMs).toBeGreaterThan(0);
      expect(stats.images).toBe(2);
      expect(stats.gpu).toEqual({ geometries: 2, programs: 1, textures: 3 });
      expect(stats.queued).toBe(0);
    });
  });
});

describe('createModelPreviewResolver: context loss, unrenderable models, id floods', () => {
  /** A renderer fake whose context can be lost/restored by the test. */
  function lossyRenderer() {
    const state = { lost: false };
    let silent = false;
    const listeners = new Set<(lost: boolean) => void>();
    const renderer = {
      dispose: vi.fn(),
      isLost: () => state.lost,
      render: () => (state.lost ? null : 'data:image/png;base64,OK'),
      watchContext: (listener: (lost: boolean) => void) => {
        listeners.add(listener);

        return (): void => {
          listeners.delete(listener);
        };
      },
    };

    return {
      lose: (): void => {
        state.lost = true;
        if (!silent) for (const listener of listeners) listener(true);
      },
      loseSilently: (): void => {
        silent = true;
        state.lost = true; // the render call sees the loss BEFORE the event arrives
      },
      renderer,
      restore: (): void => {
        state.lost = false;
        for (const listener of listeners) listener(false);
      },
    };
  }

  describe('negative cases', () => {
    it('a lost GL context does not burn the retry budget: after the restore every key renders again', async () => {
      const timers = fakeTimers();
      const gl = lossyRenderer();
      const { frames, resolve } = harness({
        clearTimer: () => undefined,
        createRenderer: () => gl.renderer,
        maxRetries: 3,
        now: timers.now,
        retryAfterMs: 1000,
        setTimer: timers.set,
      });
      resolve(tile(1));
      await drain(frames); // renders once, creating the renderer
      gl.lose();
      for (const rz of [1, 2, 3, 4, 5, 6]) {
        resolve(tile(1, rz));
        await drain(frames);
        timers.advance(100_000);
      }

      expect(resolve(tile(1, 1))).not.toBe(PREVIEW_PLACEHOLDER_IMAGE); // still "pending", never a counted failure
      expect(resolve.stats().failures).toBe(0);
      gl.restore();
      resolve(tile(1, 1));
      await drain(frames);

      expect(resolve(tile(1, 1))).toMatch(/^url\("data:image\/png/);
      expect(resolve.stats().renders).toBeGreaterThan(1);
    });

    it('a render attempted before the loss event arrives is not counted as a failure (no retries burnt, placeholder not shown)', async () => {
      const gl = lossyRenderer();
      const { frames, resolve } = harness({ createRenderer: () => gl.renderer, now: () => 0, retryAfterMs: 1e9 });
      resolve(tile(1));
      await drain(frames);
      gl.loseSilently();
      resolve(tile(1, 5));
      await drain(frames);

      expect(resolve.stats().failures).toBe(0);
      expect(resolve(tile(1, 5))).not.toBe(PREVIEW_PLACEHOLDER_IMAGE);
      expect(resolve.stats().lostSkips).toBe(1);
    });

    it('a frame already scheduled when the context is lost does nothing (paused)', async () => {
      const gl = lossyRenderer();
      const { frames, loads, resolve } = harness({ createRenderer: () => gl.renderer });
      resolve(tile(1));
      await drain(frames);
      resolve(tile(2)); // schedules a frame
      gl.lose();
      const before = loads.length;
      await frames.runFrame();

      expect(loads.length).toBe(before);
    });

    it('does no rendering or loading while the context is lost (paused, no frame spinning)', async () => {
      const gl = lossyRenderer();
      const { frames, loads, resolve } = harness({ createRenderer: () => gl.renderer });
      resolve(tile(1));
      await drain(frames);
      gl.lose();
      const before = loads.length;
      resolve(tile(2));
      resolve(tile(3));
      await frames.runFrame();
      await frames.runFrame();

      expect(loads.length).toBe(before);
      expect(frames.pending()).toBe(0);
    });

    it('forgets transient failures on restore (they are retried at once) but keeps "no such model" verdicts', async () => {
      const gl = lossyRenderer();
      const attempts = { flaky: 0, gone: 0 };
      const { frames, resolve } = harness({
        createRenderer: () => gl.renderer,
        loadModel: (model) => {
          if (model === 99) {
            attempts.gone += 1;

            return Promise.resolve(null);
          }
          if (model === 2) {
            attempts.flaky += 1;

            return attempts.flaky < 3
              ? Promise.reject(new Error('chunk'))
              : Promise.resolve({ dispose: () => undefined, disposed: 0, model } as FakeSubject);
          }

          return Promise.resolve({ dispose: () => undefined, disposed: 0, model } as FakeSubject);
        },
        now: () => 0,
        retryAfterMs: 1e9, // the timer retry would never come: only the restore can reset it
      });
      resolve(tile(1)); // creates the renderer (so the context watcher is attached)
      resolve(tile(2));
      resolve(tile(99));
      await drain(frames);

      expect(resolve(tile(2))).toBe(PREVIEW_PLACEHOLDER_IMAGE);
      expect(resolve(tile(99))).toBe(PREVIEW_PLACEHOLDER_IMAGE);
      gl.lose();
      gl.restore();
      resolve(tile(2));
      resolve(tile(99));
      await drain(frames);

      expect(attempts.flaky).toBe(2);
      expect(attempts.gone).toBe(1);
    });

    it('an unrenderable model (empty / NaN bounds) is a permanent placeholder with ONE attempt, not three retries', async () => {
      const timers = fakeTimers();
      const render = vi.fn(() => {
        throw Object.assign(new Error('empty bounds'), { unrenderable: true });
      });
      const { frames, resolve } = harness({
        clearTimer: () => undefined,
        createRenderer: () => ({ dispose: vi.fn(), render }),
        now: timers.now,
        retryAfterMs: 1000,
        setTimer: timers.set,
      });
      resolve(tile(4));
      await drain(frames);

      expect(resolve(tile(4))).toBe(PREVIEW_PLACEHOLDER_IMAGE);
      for (let i = 0; i < 5; i += 1) {
        timers.advance(100_000);
        resolve(tile(4));
        await drain(frames);
      }

      expect(render).toHaveBeenCalledTimes(1);
      expect(timers.pending()).toBe(0);
    });

    it('admits only a bounded number of never-seen model ids per second (a server cycling ids cannot flood loads)', async () => {
      const timers = fakeTimers();
      const { frames, loads, resolve } = harness({
        maxConcurrentLoads: 100,
        maxLoadsPerFrame: 100,
        maxNewModelsPerSecond: 10,
        maxQueued: 5000,
        now: timers.now,
        setTimer: timers.set,
        staleMs: 1e9,
      });
      for (let model = 0; model < 500; model += 1) resolve(tile(model));
      await drain(frames);

      expect(loads.length).toBeLessThanOrEqual(10);
      timers.advance(1000);
      for (let model = 0; model < 500; model += 1) resolve(tile(model));
      await drain(frames);

      expect(loads.length).toBeLessThanOrEqual(20);
    });
  });
});
