import { AnimationClip } from 'three';
import { describe, expect, it, type Mock, vi } from 'vitest';

import { ANIMATION_LIBRARY_POLICY } from './animation-library-policy';
import { type AnimationLibraryStore, createAnimationLibraryStore } from './animation-library-store';

const clipNamed = (name: string): AnimationClip => new AnimationClip(name, 1, []);

type Banks = Record<string, readonly string[]>;
type Loader = (ifpName: string) => Promise<ReadonlyMap<string, AnimationClip>>;

function banksLoader(banks: Banks): Mock<Loader> {
  return vi.fn((ifpName: string) => {
    const names = banks[ifpName];
    if (!names) {
      return Promise.reject(new Error(`no bank ${ifpName}`));
    }

    return Promise.resolve(new Map(names.map((name) => [name.toLowerCase(), clipNamed(`${ifpName}/${name}`)])));
  });
}

/** A promise settled by hand, to hold a load in flight. */
function deferred<T>(): {
  promise: Promise<T>;
  reject: (reason: unknown) => void;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, reject, resolve };
}

function storeOver(
  banks: Banks,
  available: readonly string[] = Object.keys(banks),
): {
  hasLibrary: Mock<(ifpName: string) => boolean>;
  loadAnimations: Mock<Loader>;
  store: AnimationLibraryStore;
} {
  const loadAnimations = banksLoader(banks);
  const hasLibrary = vi.fn((ifpName: string) => available.includes(ifpName));
  const store = createAnimationLibraryStore({ hasLibrary, loadAnimations });

  return { hasLibrary, loadAnimations, store };
}

describe('createAnimationLibraryStore', () => {
  describe('negative cases', () => {
    it.each(ANIMATION_LIBRARY_POLICY.denied)('never loads or probes the denied library %s', async (stem) => {
      const { hasLibrary, loadAnimations, store } = storeOver({ [`${stem}.ifp`]: ['clip'] });

      for (const name of [stem, stem.toUpperCase()]) {
        await store.request(name);
        expect(store.statusOf(name)).toBe('blocked');
      }

      expect(loadAnimations).not.toHaveBeenCalled();
      expect(hasLibrary).not.toHaveBeenCalled();
      expect(store.clips.size).toBe(0);
    });

    it.each([
      ['PED', 'PED'],
      ['ped', 'ped'],
      ['PED bank path', 'anim/ped'],
      ['PED file name', 'ped.ifp'],
      ['parent path', '../x'],
      ['extension', 'dancing.ifp'],
      ['colon', 'dancing:x'],
      ['empty', ''],
      ['25 characters', 'a'.repeat(25)],
      ['non-ASCII', 'dancìng'],
      ['NUL byte', 'dancing\0'],
      ['not allowlisted', 'nosuchlib'],
      ['opt-in tier that is off', 'fat'],
    ])('never calls the loader for %s', async (_label, name) => {
      const { hasLibrary, loadAnimations, store } = storeOver({ 'anim/ped.ifp': ['idle_tired'], 'fat.ifp': ['x'] });

      await store.request(name);

      expect(store.statusOf(name)).toBe('blocked');
      expect(loadAnimations).not.toHaveBeenCalled();
      expect(hasLibrary).not.toHaveBeenCalled();
    });

    it('ignores a flood of arbitrary wire strings without loading or storing anything', async () => {
      const { loadAnimations, store } = storeOver({});

      for (let i = 0; i < 50; i++) {
        await store.request(`wire_lib_${i}`);
      }

      expect(loadAnimations).not.toHaveBeenCalled();
      expect(store.clips.size).toBe(0);
    });

    it('reports an allowlisted library missing from the manifest as unavailable without throwing', async () => {
      const { loadAnimations, store } = storeOver({}, []);

      await expect(store.request('dancing')).resolves.toBeUndefined();

      expect(store.statusOf('dancing')).toBe('unavailable');
      expect(loadAnimations).not.toHaveBeenCalled();
    });

    it('turns a loader rejection into failed, keeps no clips and rethrows to the caller', async () => {
      const loadAnimations = vi.fn(() => Promise.reject(new Error('range fetch failed')));
      const store = createAnimationLibraryStore({ hasLibrary: () => true, loadAnimations });

      await expect(store.request('dancing')).rejects.toThrow('range fetch failed');

      expect(store.statusOf('dancing')).toBe('failed');
      expect(store.clips.size).toBe(0);
    });

    it('turns a synchronous loader throw into failed as well', async () => {
      const loadAnimations = vi.fn((): Promise<ReadonlyMap<string, AnimationClip>> => {
        throw new Error('sync boom');
      });
      const store = createAnimationLibraryStore({ hasLibrary: () => true, loadAnimations });

      await expect(store.request('carry')).rejects.toThrow('sync boom');

      expect(store.statusOf('carry')).toBe('failed');
    });

    it('turns a loader that resolves a non-Map into failed instead of sticking in loading', async () => {
      const loadAnimations = vi.fn(() => Promise.resolve(undefined as unknown as ReadonlyMap<string, AnimationClip>));
      const store = createAnimationLibraryStore({ hasLibrary: () => true, loadAnimations });

      await expect(store.request('dancing')).rejects.toThrow();

      expect(store.statusOf('dancing')).toBe('failed');
      expect(store.clips.size).toBe(0);
      await expect(store.request('dancing')).rejects.toThrow();
      expect(loadAnimations).toHaveBeenCalledTimes(2);
    });

    it('does not retry a failed library by itself', async () => {
      const loadAnimations = vi.fn(() => Promise.reject(new Error('nope')));
      const store = createAnimationLibraryStore({ hasLibrary: () => true, loadAnimations });

      await expect(store.request('dancing')).rejects.toThrow();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(loadAnimations).toHaveBeenCalledTimes(1);
      expect(store.statusOf('dancing')).toBe('failed');
    });

    it('does not load an opt-in library when a different tier is enabled', async () => {
      const loadAnimations = banksLoader({ 'fat.ifp': ['x'] });
      const store = createAnimationLibraryStore({
        enabledTiers: ['weapons'],
        hasLibrary: () => true,
        loadAnimations,
      });

      await store.request('fat');

      expect(store.statusOf('fat')).toBe('blocked');
      expect(loadAnimations).not.toHaveBeenCalled();
    });
  });

  describe('positive cases', () => {
    it('starts idle, then loading, then ready, and loads <lib>.ifp lower-cased', async () => {
      const gate = deferred<ReadonlyMap<string, AnimationClip>>();
      const loadAnimations = vi.fn(() => gate.promise);
      const store = createAnimationLibraryStore({ hasLibrary: () => true, loadAnimations });
      expect(store.statusOf('Dancing')).toBe('idle');

      const done = store.request('Dancing');
      expect(store.statusOf('dancing')).toBe('loading');
      expect(loadAnimations).toHaveBeenCalledTimes(1);
      expect(loadAnimations).toHaveBeenCalledWith('dancing.ifp');

      gate.resolve(new Map([['dan_down_a', clipNamed('x')]]));
      await done;

      expect(store.statusOf('DANCING')).toBe('ready');
    });

    it('shares one in-flight promise between concurrent requests and loads once', async () => {
      const gate = deferred<ReadonlyMap<string, AnimationClip>>();
      const loadAnimations = vi.fn(() => gate.promise);
      const store = createAnimationLibraryStore({ hasLibrary: () => true, loadAnimations });

      const first = store.request('carry');
      const second = store.request('CARRY');
      expect(second).toBe(first);

      gate.resolve(new Map([['liftup', clipNamed('liftup')]]));
      await Promise.all([first, second]);

      expect(loadAnimations).toHaveBeenCalledTimes(1);
    });

    it('shares the failure with every concurrent caller', async () => {
      const gate = deferred<ReadonlyMap<string, AnimationClip>>();
      const store = createAnimationLibraryStore({ hasLibrary: () => true, loadAnimations: () => gate.promise });

      const first = store.request('carry');
      const second = store.request('carry');
      gate.reject(new Error('shared'));

      await expect(first).rejects.toThrow('shared');
      await expect(second).rejects.toThrow('shared');
      expect(store.statusOf('carry')).toBe('failed');
    });

    it('loads a ready library only once', async () => {
      const { loadAnimations, store } = storeOver({ 'carry.ifp': ['liftup'] });

      await store.request('carry');
      await store.request('carry');
      await store.request('CARRY');

      expect(loadAnimations).toHaveBeenCalledTimes(1);
      expect(store.statusOf('carry')).toBe('ready');
    });

    it('retries after a failure when the caller requests again', async () => {
      const ok = new Map([['liftup', clipNamed('liftup')]]);
      const loadAnimations = vi
        .fn<(ifpName: string) => Promise<ReadonlyMap<string, AnimationClip>>>()
        .mockRejectedValueOnce(new Error('first'))
        .mockResolvedValueOnce(ok);
      const store = createAnimationLibraryStore({ hasLibrary: () => true, loadAnimations });

      await expect(store.request('carry')).rejects.toThrow('first');
      expect(store.statusOf('carry')).toBe('failed');

      await store.request('carry');

      expect(store.statusOf('carry')).toBe('ready');
      expect(loadAnimations).toHaveBeenCalledTimes(2);
      expect(store.clips.get('carry:liftup')).toBe(ok.get('liftup'));
    });

    it('keys clips as lower-case lib:name and keeps same-named clips of several libraries separate', async () => {
      const { store } = storeOver({
        'dancing.ifp': ['dance_loop', 'DAN_Down_A'],
        'gfunk.ifp': ['dance_loop'],
        'runningman.ifp': ['dance_loop'],
        'wop.ifp': ['dance_loop'],
      });

      await Promise.all(['dancing', 'GFUNK', 'runningman', 'wop'].map((lib) => store.request(lib)));

      const loops = ['dancing', 'gfunk', 'runningman', 'wop'].map((lib) =>
        store.clips.get(store.keyOf(lib, 'dance_loop')),
      );
      expect(loops.every((clip) => clip !== undefined)).toBe(true);
      expect(new Set(loops).size).toBe(4);
      expect(store.keyOf('DANCING', 'DAN_Down_A')).toBe('dancing:dan_down_a');
      expect(store.clips.has('dancing:dan_down_a')).toBe(true);
      expect(store.clips.size).toBe(5);
    });

    it('only ever holds lib:name keys, so a PED-colliding clip name stays under its library', async () => {
      const { loadAnimations, store } = storeOver({ 'gangs.ifp': ['idle_tired', 'swim_tread'] });

      await store.request('gangs');

      expect([...store.clips.keys()].sort()).toEqual(['gangs:idle_tired', 'gangs:swim_tread']);
      expect(store.clips.has('idle_tired')).toBe(false);
      expect(loadAnimations).not.toHaveBeenCalledWith('anim/ped.ifp');
    });

    it('loads an opt-in library once its tier is enabled', async () => {
      const loadAnimations = banksLoader({ 'fat.ifp': ['walk_fat'] });
      const store = createAnimationLibraryStore({
        enabledTiers: ['fighting'],
        hasLibrary: () => true,
        loadAnimations,
      });

      await store.request('FAT');

      expect(store.statusOf('fat')).toBe('ready');
      expect(store.clips.has('fat:walk_fat')).toBe(true);
    });
  });
});
