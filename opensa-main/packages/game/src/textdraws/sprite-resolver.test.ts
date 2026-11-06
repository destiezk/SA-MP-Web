import { describe, expect, it, vi } from 'vitest';

import {
  createSpriteResolver as createSpriteResolverReal,
  cssUrlOf,
  HIDDEN_IMAGE,
  parseSpriteName,
  type SpriteRaster,
  type SpriteResolverOptions,
  type SpriteTxd,
  tintRaster,
} from './sprite-resolver';
import { spriteView, WHITE } from './test-draws';

const PIXEL: SpriteRaster = { height: 1, pixels: new Uint8ClampedArray([200, 100, 50, 255]), width: 1 };
const URL_OF = (tag: string): string => `url("data:image/png;base64,${tag}")`;

/** Encoder fake: tags the data URL with the first pixel so tint/identity is visible. */
const encode: SpriteResolverOptions['encode'] = (raster) =>
  `data:image/png;base64,${[...raster.pixels.slice(0, 4)].join('-')}`;

/** A manually settled loader so tests control when loads finish. */
function deferredLoader() {
  const calls: string[] = [];
  const settle = new Map<string, (txd: null | SpriteTxd) => void>();
  const fail = new Map<string, (error: Error) => void>();
  const loadTxd = vi.fn((name: string) => {
    calls.push(name);

    return new Promise<null | SpriteTxd>((resolve, reject) => {
      settle.set(name, resolve);
      fail.set(name, reject);
    });
  });

  return { calls, fail, loadTxd, settle };
}

function txdWith(textures: Record<string, SpriteRaster>): SpriteTxd {
  return { raster: (name) => textures[name] ?? null };
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('parseSpriteName', () => {
  describe('negative cases', () => {
    it.each([
      '',
      'white',
      ':white',
      'ld_spac:',
      'a:b:c',
      ' : ',
      'ld/x:white',
      'ld_spac:..\\x',
      '../a:b',
      'a:b/c',
      '.hid:x',
      'x'.repeat(65) + ':a',
    ])('rejects %j', (text) => {
      expect(parseSpriteName(text)).toBeNull();
    });

    it('rejects control characters and quotes that could escape a url()', () => {
      expect(parseSpriteName('ld"x:a')).toBeNull();
      expect(parseSpriteName('ld_x:a\nb')).toBeNull();
      expect(parseSpriteName('ld_x:a)')).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('lowercases and trims, keeping the txd/texture split', () => {
      expect(parseSpriteName('  LD_POOL:Ball ')).toEqual({ texture: 'ball', txd: 'ld_pool' });
      expect(parseSpriteName('ld_beat : up')).toEqual({ texture: 'up', txd: 'ld_beat' });
    });
  });
});

describe('tintRaster / cssUrlOf', () => {
  describe('negative cases', () => {
    it('returns the same raster (no copy) for an opaque white tint', () => {
      expect(tintRaster(PIXEL, WHITE)).toBe(PIXEL);
    });

    it('refuses strings that are not image data URLs or could break the url()', () => {
      expect(cssUrlOf('https://example.test/a.png')).toBeNull();
      expect(cssUrlOf('data:text/html,<b>')).toBeNull();
      expect(cssUrlOf('data:image/png;base64,AA")x')).toBeNull();
      expect(cssUrlOf('data:image/png;base64,AA\\')).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('modulates every channel including alpha, like a vertex colour', () => {
      const out = tintRaster(PIXEL, { a: 128, b: 255, g: 0, r: 255 });

      expect([...out.pixels]).toEqual([200, 0, 50, 128]);
      expect(PIXEL.pixels[1]).toBe(100);
    });

    it('wraps a data image URL', () => {
      expect(cssUrlOf('data:image/png;base64,AAAA')).toBe('url("data:image/png;base64,AAAA")');
    });
  });
});

/** Tests that count loader calls synchronously start loads immediately; the deferral itself has its own test. */
const createSpriteResolver = (options: SpriteResolverOptions): ReturnType<typeof createSpriteResolverReal> =>
  createSpriteResolverReal({ defer: (callback) => callback(), ...options });

describe('createSpriteResolver', () => {
  describe('negative cases', () => {
    it('never starts a load inside the resolve call (React render): only on a later turn, once per burst', async () => {
      const { calls, loadTxd } = deferredLoader();
      const resolve = createSpriteResolverReal({ encode, loadTxd });
      for (let i = 0; i < 30; i += 1) resolve(spriteView(`txd${i}:a`));

      expect(calls).toEqual([]);
      await flush();

      expect(calls).toEqual(['txd0', 'txd1']);
    });

    it('hides a malformed name and never calls the loader', () => {
      const { loadTxd } = deferredLoader();
      const resolve = createSpriteResolver({ encode, loadTxd });

      expect(resolve(spriteView('no-colon'))).toBe(HIDDEN_IMAGE);
      expect(resolve(spriteView('../x:y'))).toBe(HIDDEN_IMAGE);
      expect(loadTxd).not.toHaveBeenCalled();
    });

    it('hides an unknown txd (loader says null) and keeps hiding without reloading', async () => {
      const loader = vi.fn(() => Promise.resolve(null));
      const resolve = createSpriteResolver({ encode, loadTxd: loader });

      expect(resolve(spriteView('nosuch:thing'))).toBe(HIDDEN_IMAGE);
      await flush();

      expect(resolve(spriteView('nosuch:thing'))).toBe(HIDDEN_IMAGE);
      expect(resolve(spriteView('nosuch:other'))).toBe(HIDDEN_IMAGE);
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('hides an unknown texture of a loaded txd', async () => {
      const resolve = createSpriteResolver({ encode, loadTxd: () => Promise.resolve(txdWith({ ball: PIXEL })) });
      resolve(spriteView('ld_pool:ball'));
      await flush();

      expect(resolve(spriteView('ld_pool:nosuch'))).toBe(HIDDEN_IMAGE);
    });

    it('shows nothing (never the name) when the load rejects or throws synchronously', async () => {
      const rejecting = createSpriteResolver({ encode, loadTxd: () => Promise.reject(new Error('net')) });
      const throwing = createSpriteResolver({
        encode,
        loadTxd: () => {
          throw new Error('boom');
        },
      });
      rejecting(spriteView('ld_pool:ball'));
      throwing(spriteView('ld_pool:ball'));
      await flush();

      expect(rejecting(spriteView('ld_pool:ball'))).toBe(HIDDEN_IMAGE);
      expect(throwing(spriteView('ld_pool:ball'))).toBe(HIDDEN_IMAGE);
    });

    it('hides when the texture raster is malformed (zero size, short pixel buffer) or decoding throws', async () => {
      const bad: SpriteTxd = {
        raster: (name) => {
          if (name === 'zero') return { height: 0, pixels: new Uint8ClampedArray(0), width: 0 };
          if (name === 'short') return { height: 4, pixels: new Uint8ClampedArray(4), width: 4 };
          throw new Error('corrupt');
        },
      };
      const resolve = createSpriteResolver({ encode, loadTxd: () => Promise.resolve(bad) });
      resolve(spriteView('t:zero'));
      await flush();

      for (const name of ['t:zero', 't:short', 't:throws']) {
        expect(resolve(spriteView(name))).toBe(HIDDEN_IMAGE);
      }
    });

    it('hides when the encoder fails, throws, or returns something unsafe', async () => {
      for (const bad of [
        () => null,
        () => 'https://x/a.png',
        () => {
          throw new Error('canvas');
        },
      ]) {
        const resolve = createSpriteResolver({ encode: bad, loadTxd: () => Promise.resolve(txdWith({ a: PIXEL })) });
        resolve(spriteView('t:a'));
        await flush();

        expect(resolve(spriteView('t:a'))).toBe(HIDDEN_IMAGE);
      }
    });

    it('does not fetch-storm: 200 sprites of one txd load it once, 40 txds load at most 2 at a time', async () => {
      const { calls, loadTxd, settle } = deferredLoader();
      const resolve = createSpriteResolver({ encode, loadTxd, maxConcurrentLoads: 2 });
      for (let i = 0; i < 200; i += 1) resolve(spriteView(`ld_pool:tex${i}`));
      for (let i = 0; i < 40; i += 1) resolve(spriteView(`txd${i}:a`));

      expect(calls).toEqual(['ld_pool', 'txd0']);
      settle.get('ld_pool')?.(null);
      await flush();

      expect(calls).toHaveLength(3);
      expect(calls.filter((name) => name === 'ld_pool')).toHaveLength(1);
    });

    it('bounds the queue: a flood of distinct txd names is hidden, not queued without limit', () => {
      const { calls, loadTxd } = deferredLoader();
      const resolve = createSpriteResolver({ encode, loadTxd, maxConcurrentLoads: 1, maxQueuedLoads: 3 });
      for (let i = 0; i < 5000; i += 1) resolve(spriteView(`flood${i}:a`));

      expect(calls).toEqual(['flood0']);
      expect(loadTxd).toHaveBeenCalledTimes(1);
    });

    it('retries a REJECTED load only after the retry window, at most maxRetries times; an ABSENT txd is never retried', async () => {
      let clock = 1_000;
      const rejecting = vi.fn(() => Promise.reject<null | SpriteTxd>(new Error('net')));
      const absent = vi.fn(() => Promise.resolve(null));
      const options = { encode, now: () => clock, retryAfterMs: 30_000, setTimer: () => 0 };
      const flaky = createSpriteResolver({ ...options, loadTxd: rejecting });
      const gone = createSpriteResolver({ ...options, loadTxd: absent });
      flaky(spriteView('t:a'));
      gone(spriteView('t:a'));
      await flush();
      clock += 29_999;
      flaky(spriteView('t:a'));
      await flush();

      expect(rejecting).toHaveBeenCalledTimes(1);
      for (let attempt = 0; attempt < 6; attempt += 1) {
        clock += 100_000;
        flaky(spriteView('t:a'));
        gone(spriteView('t:a'));
        await flush();
      }

      expect(rejecting).toHaveBeenCalledTimes(3);
      expect(absent).toHaveBeenCalledTimes(1);
    });

    it('evicts tinted images beyond its entry cap instead of growing (oldest re-encodes, newest does not)', async () => {
      const encoder = vi.fn(encode);
      const resolve = createSpriteResolver({
        encode: encoder,
        loadTxd: () => Promise.resolve(txdWith({ a: PIXEL })),
        maxImages: 16,
      });
      resolve(spriteView('big:a'));
      await flush();
      const tint = (i: number) => ({ a: 255, b: i, g: 0, r: 255 });
      for (let i = 0; i < 100; i += 1) resolve(spriteView('big:a', tint(i)));
      const afterFlood = encoder.mock.calls.length;
      resolve(spriteView('big:a', tint(99)));

      expect(encoder).toHaveBeenCalledTimes(afterFlood);
      resolve(spriteView('big:a', tint(0)));

      expect(encoder).toHaveBeenCalledTimes(afterFlood + 1);
    });

    it('evicts by total size too: one huge image never stays cached', async () => {
      const encoder = vi.fn(
        (raster: SpriteRaster) => `data:image/png;base64,${'A'.repeat(raster.pixels.length * 100)}`,
      );
      const resolve = createSpriteResolver({
        encode: encoder,
        loadTxd: () => Promise.resolve(txdWith({ a: PIXEL })),
        maxImageChars: 50,
      });
      resolve(spriteView('t:a'));
      await flush();
      resolve(spriteView('t:a'));
      resolve(spriteView('t:a'));

      expect(encoder).toHaveBeenCalledTimes(2);
    });

    it('returns nothing and ignores late loads after dispose', async () => {
      const { loadTxd, settle } = deferredLoader();
      const resolve = createSpriteResolver({ encode, loadTxd });
      const listener = vi.fn();
      resolve.subscribe(listener);
      resolve(spriteView('t:a'));
      resolve.dispose();
      settle.get('t')?.(txdWith({ a: PIXEL }));
      await flush();

      expect(listener).not.toHaveBeenCalled();
      expect(resolve(spriteView('t:a'))).toBe(HIDDEN_IMAGE);
    });
  });

  describe('positive cases', () => {
    it('keeps the solid fast path: no load, gradient tinted by the letter colour', () => {
      const { loadTxd } = deferredLoader();
      const resolve = createSpriteResolver({ encode, loadTxd });

      expect(resolve(spriteView('LD_SPAC:white', { a: 255, b: 0, g: 0, r: 255 }))).toBe(
        'linear-gradient(rgba(255, 0, 0, 1.000), rgba(255, 0, 0, 1.000))',
      );
      expect(loadTxd).not.toHaveBeenCalled();
    });

    it('loads lazily on first use, notifies once, then returns the tinted image (case-insensitive)', async () => {
      const { calls, loadTxd, settle } = deferredLoader();
      const resolve = createSpriteResolver({ encode, loadTxd });
      const listener = vi.fn();
      resolve.subscribe(listener);

      expect(calls).toEqual([]);
      expect(resolve(spriteView('LD_POOL:Ball'))).toBe(HIDDEN_IMAGE);
      expect(calls).toEqual(['ld_pool']);
      settle.get('ld_pool')?.(txdWith({ ball: PIXEL }));
      await flush();

      expect(listener).toHaveBeenCalledTimes(1);
      expect(resolve(spriteView('ld_pool:BALL'))).toBe(URL_OF('200-100-50-255'));
      expect(calls).toEqual(['ld_pool']);
    });

    it('tints by LetterColour and caches per tint (hover recolour gets its own entry)', async () => {
      const resolve = createSpriteResolver({ encode, loadTxd: () => Promise.resolve(txdWith({ up: PIXEL })) });
      resolve(spriteView('ld_beat:up'));
      await flush();

      expect(resolve(spriteView('ld_beat:up', { a: 255, b: 0, g: 0, r: 0 }))).toBe(URL_OF('0-0-0-255'));
      expect(resolve(spriteView('ld_beat:up', { a: 150, b: 255, g: 255, r: 255 }))).toBe(URL_OF('200-100-50-150'));
      expect(resolve(spriteView('ld_beat:up'))).toBe(URL_OF('200-100-50-255'));
    });

    it('re-encodes nothing on repeated renders of the same sprite and tint', async () => {
      const encoder = vi.fn(encode);
      const resolve = createSpriteResolver({ encode: encoder, loadTxd: () => Promise.resolve(txdWith({ up: PIXEL })) });
      resolve(spriteView('ld_beat:up'));
      await flush();
      for (let i = 0; i < 50; i += 1) resolve(spriteView('ld_beat:up'));

      expect(encoder).toHaveBeenCalledTimes(1);
    });

    it('follows a text change to another texture of an already loaded txd without reloading', async () => {
      const loader = vi.fn(() =>
        Promise.resolve(txdWith({ a: PIXEL, b: { ...PIXEL, pixels: new Uint8ClampedArray([1, 2, 3, 255]) } })),
      );
      const resolve = createSpriteResolver({ encode, loadTxd: loader });
      resolve(spriteView('t:a'));
      await flush();

      expect(resolve(spriteView('t:b'))).toBe(URL_OF('1-2-3-255'));
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('evicts a loaded txd over the soft cap only once it has been idle (then it reloads on demand)', async () => {
      let clock = 0;
      const loader = vi.fn((name: string) => Promise.resolve(name.length > 0 ? txdWith({ a: PIXEL }) : null));
      const resolve = createSpriteResolver({ encode, idleMs: 5000, loadTxd: loader, maxTxds: 2, now: () => clock });
      for (const name of ['t1', 't2']) {
        resolve(spriteView(`${name}:a`, { a: 9, b: 9, g: 9, r: 9 }));
        await flush();
      }
      clock = 6000;
      resolve(spriteView('t3:a', { a: 9, b: 9, g: 9, r: 9 }));
      await flush();
      resolve(spriteView('t1:a', { a: 7, b: 7, g: 7, r: 7 })); // t1 was idle: evicted, reloads
      await flush();

      expect(loader.mock.calls.map(([name]) => name)).toEqual(['t1', 't2', 't3', 't1']);
    });

    it('never evicts txds that are in use even over the soft cap (no thrash): 5 fresh txds with maxTxds 2 load once each', async () => {
      const loader = vi.fn(() => Promise.resolve(txdWith({ a: PIXEL })));
      const resolve = createSpriteResolver({ encode, loadTxd: loader, maxTxds: 2, now: () => 0 });
      for (let round = 0; round < 3; round += 1) {
        for (let i = 0; i < 5; i += 1) resolve(spriteView(`t${i}:a`, { a: 9 + round, b: 9, g: 9, r: 9 }));
        await flush();
      }

      expect(loader).toHaveBeenCalledTimes(5);
    });

    it('does not notify when a load settles to "absent" (nothing visible changed), but does when one succeeds', async () => {
      const listener = vi.fn();
      const absent = createSpriteResolver({ encode, loadTxd: () => Promise.resolve(null) });
      absent.subscribe(listener);
      absent(spriteView('gone:a'));
      await flush();

      expect(listener).not.toHaveBeenCalled();
      const present = createSpriteResolver({ encode, loadTxd: () => Promise.resolve(txdWith({ a: PIXEL })) });
      present.subscribe(listener);
      present(spriteView('here:a'));
      await flush();

      expect(listener).toHaveBeenCalledTimes(1);
    });
  });
});
