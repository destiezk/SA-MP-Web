import { describe, expect, it, vi } from 'vitest';

import type { PreviewSubject } from './model-preview';

import { createModelPreviewResolver } from './model-preview';
import { createSpriteResolver, type SpriteTxd } from './sprite-resolver';
import { modelView, spriteView } from './test-draws';

/** Reviewer's probe (batch 5): the layer re-asks EVERY name after each notify; this must settle, not loop. */
const MAX_RENDERS = 300;
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function fakeTimers() {
  let at = 0;
  let armed = 0;
  const timers: { at: number; callback: () => void }[] = [];

  return {
    advance(ms: number): void {
      at += ms;
      for (const timer of timers.filter((t) => t.at <= at)) {
        timers.splice(timers.indexOf(timer), 1);
        timer.callback();
      }
    },
    armed: (): number => armed,
    now: (): number => at,
    pending: (): number => timers.length,
    set: (callback: () => void, ms: number): unknown => {
      armed += 1;
      timers.push({ at: at + ms, callback });

      return armed;
    },
  };
}

const names = (count: number): string[] => Array.from({ length: count }, (_, i) => `custom${i}:tex`);

async function spriteChurn(count: number, loadTxd: () => Promise<null | SpriteTxd>, secondsPerRender = 0) {
  const timers = fakeTimers();
  const loader = vi.fn(loadTxd);
  const resolver = createSpriteResolver({
    defer: (callback) => callback(),
    encode: () => null,
    loadTxd: loader,
    now: timers.now,
    setTimer: timers.set,
  });
  let dirty = false;
  resolver.subscribe(() => {
    dirty = true;
  });
  const ask = (): void => {
    for (const name of names(count)) resolver(spriteView(name));
  };
  let renders = 1;
  ask();
  while (renders < MAX_RENDERS) {
    await flush();
    timers.advance(secondsPerRender * 1000);
    if (!dirty) break;
    dirty = false;
    renders += 1;
    ask();
  }
  await flush();
  for (let unrelated = 0; unrelated < 5; unrelated += 1) {
    ask(); // re-renders for other reasons (chat, another textdraw): settled names must not be re-queued
    await flush();
  }

  return { loads: loader.mock.calls.length, renders, timers };
}

describe('sprite resolver: many distinct failing TXD names (render <-> load churn)', () => {
  describe('negative cases', () => {
    it.each([16, 17, 40])(
      '%i distinct ABSENT txds: each is asked once, the layer settles in <= 2 renders, no timers',
      async (count) => {
        const { loads, renders, timers } = await spriteChurn(count, () => Promise.resolve(null));

        expect(renders).toBeLessThan(MAX_RENDERS);
        expect(renders).toBeLessThanOrEqual(2);
        expect(loads).toBe(count);
        expect(timers.armed()).toBe(0);
      },
    );

    it.each([17, 40])(
      '%i distinct txds whose load REJECTS: one load each, at most ONE retry timer in total',
      async (count) => {
        const { loads, renders, timers } = await spriteChurn(count, () => Promise.reject(new Error('net')));

        expect(renders).toBeLessThanOrEqual(2);
        expect(loads).toBe(count);
        expect(timers.armed()).toBeLessThanOrEqual(1);
      },
    );

    it('1000 distinct failing names (hostile server): loads stay bounded per second and the layer terminates', async () => {
      const { loads, renders, timers } = await spriteChurn(1000, () => Promise.resolve(null));

      expect(renders).toBeLessThan(MAX_RENDERS);
      expect(loads).toBeLessThanOrEqual(64); // admission bound within one second of (frozen) time
      expect(timers.pending()).toBeLessThanOrEqual(1);
    });

    it('1000 distinct failing names across several seconds: every name is loaded at most once, then it settles', async () => {
      const { loads, renders } = await spriteChurn(1000, () => Promise.resolve(null), 1);

      expect(renders).toBeLessThan(MAX_RENDERS);
      expect(loads).toBeLessThanOrEqual(1000);
    });

    it('17+ DISTINCT VALID txds on screen at once do not evict each other forever', async () => {
      const pixel = { height: 1, pixels: new Uint8ClampedArray([1, 2, 3, 255]), width: 1 };
      const { loads, renders } = await spriteChurn(40, () => Promise.resolve({ raster: () => pixel }));

      expect(renders).toBeLessThan(MAX_RENDERS);
      expect(loads).toBe(40);
    });
  });

  describe('positive cases', () => {
    it('a transient failure is retried once its window passes, with a single timer, and then recovers', async () => {
      const timers = fakeTimers();
      let healthy = false;
      const pixel = { height: 1, pixels: new Uint8ClampedArray([1, 2, 3, 255]), width: 1 };
      const resolver = createSpriteResolver({
        defer: (callback) => callback(),
        encode: () => 'data:image/png;base64,QUJD',
        loadTxd: () => (healthy ? Promise.resolve({ raster: () => pixel }) : Promise.reject(new Error('net'))),
        now: timers.now,
        retryAfterMs: 1000,
        setTimer: timers.set,
      });
      const listener = vi.fn();
      resolver.subscribe(listener);
      for (const name of names(5)) resolver(spriteView(name));
      await flush();

      expect(timers.armed()).toBe(1);
      healthy = true;
      timers.advance(1001);

      expect(listener).toHaveBeenCalledTimes(1); // the one retry notify
      for (const name of names(5)) resolver(spriteView(name));
      await flush();

      expect(resolver(spriteView('custom0:tex'))).toMatch(/^url\("data:image\/png/);
    });
  });
});

interface Subject extends PreviewSubject {
  model: number;
}

describe('model preview: many distinct unsupported model ids (render <-> load churn)', () => {
  describe('negative cases', () => {
    it.each([300, 2000])('%i distinct missing ids: each is asked at most once, the layer settles', async (count) => {
      const timers = fakeTimers();
      const pending: (() => void)[] = [];
      const loadModel = vi.fn(() => Promise.resolve<null | Subject>(null));
      const resolver = createModelPreviewResolver<Subject>({
        clearTimer: () => undefined,
        createRenderer: () => ({ dispose: () => undefined, render: () => null }),
        frame: (callback) => {
          pending.push(callback);

          return (): void => {
            pending.splice(pending.indexOf(callback), 1);
          };
        },
        loadModel,
        maxConcurrentLoads: 8,
        maxLoadsPerFrame: 8,
        maxQueued: 5000,
        now: timers.now,
        setTimer: timers.set,
      });
      let dirty = false;
      resolver.subscribe(() => {
        dirty = true;
      });
      const ask = (): void => {
        for (let model = 0; model < count; model += 1) resolver(modelView({ Model: model }));
      };
      let renders = 1;
      ask();
      for (let guard = 0; guard < 4000 && renders < MAX_RENDERS; guard += 1) {
        for (const callback of pending.splice(0)) callback();
        await flush();
        timers.advance(1000);
        if (dirty) {
          dirty = false;
          renders += 1;
          ask();
        } else if (pending.length === 0) {
          break;
        }
      }

      expect(renders).toBeLessThan(MAX_RENDERS);
      expect(loadModel.mock.calls.length).toBeLessThanOrEqual(count);
      expect(timers.armed()).toBeLessThanOrEqual(1);
    });
  });
});
