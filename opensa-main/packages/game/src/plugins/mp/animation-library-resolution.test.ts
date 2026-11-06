import type { ActorEvent } from '@samp-web/client/samp-session.js';
import type { AnimationData } from '@samp-web/netcode/index.js';

import { AnimationClip, Group, QuaternionKeyframeTrack } from 'three';
import { describe, expect, it, type Mock, vi } from 'vitest';

import type { LoadedPed, RigController, RigPose } from './remote-ped-rig';

import { ActorSystem } from './actors';
import { type AnimationLibraryTier } from './animation-library-policy';
import { type AnimationLibraryStore, createAnimationLibraryStore } from './animation-library-store';
import { LocalScriptedAnimation } from './local-scripted-animation';
import {
  type ClipLibrary,
  RemotePedRig,
  reportUnsupportedAnimation,
  resetReportedAnimations,
  resolveScripted,
  scriptedClipOf,
} from './remote-ped-rig';
import { RemotePlayerEntity } from './remote-player';

/** Library clip lengths (seconds) by `<stem>.ifp` then lowercase clip name. */
type Banks = Record<string, ReadonlyMap<string, number>>;

type Loader = (ifpName: string) => Promise<ReadonlyMap<string, AnimationClip>>;

const BANKS: Banks = {
  'carry.ifp': new Map([
    ['crry_prtial', 2],
    ['liftup', 1],
  ]),
  'dancing.ifp': new Map([
    ['dan_down_a', 4],
    ['dance_loop', 2],
  ]),
  'fat.ifp': new Map([['idle_tired', 1]]),
  'wop.ifp': new Map([['dance_loop', 3]]),
};

const DANCE: AnimationData = {
  delta: 4.1,
  freeze: false,
  lib: 'DANCING',
  lockX: false,
  lockY: false,
  loop: true,
  name: 'DAN_Down_A',
  time: 0,
};

const IDLE: RigPose = {
  aiming: false,
  dead: false,
  enteringVehicle: false,
  seated: null,
  specialAction: 0,
  speed: 0,
};

const DEAD: RigPose = { ...IDLE, dead: true };

interface StoreHarness {
  fail: (ifpName: string) => void;
  hasLibrary: Mock<(ifpName: string) => boolean>;
  /** Hold the load of `<stem>.ifp` until `release` / `fail`. */
  hold: (ifpName: string) => void;
  loadAnimations: Mock<Loader>;
  release: (ifpName: string) => Promise<void>;
  store: AnimationLibraryStore;
}

function animOf(overrides: Partial<AnimationData> = {}): AnimationData {
  return { ...DANCE, ...overrides };
}

function clipOf(name: string, duration: number): AnimationClip {
  return new AnimationClip(name, duration, [
    new QuaternionKeyframeTrack('Pelvis.quaternion', [0, duration], [0, 0, 0, 1, 0, 0, 0, 1]),
  ]);
}

function controllerOf(library: ClipLibrary): RigController {
  return {
    duration: (name: string): number => library.duration(name.toLowerCase()),
    play: (): void => undefined,
    setSpeed: (): void => undefined,
    update: (): void => undefined,
  };
}

/** The clip library the rigs consult: PED clips plus whatever the store holds (a stand-in for the rig's lazy retarget). */
function libraryOf(
  store: AnimationLibraryStore,
  ped: ReadonlyMap<string, number> = new Map([['handsup', 2]]),
): ClipLibrary {
  return {
    duration: (name: string): number => store.clips.get(name)?.duration ?? ped.get(name) ?? 0,
  };
}

function rigOf(store: AnimationLibraryStore | undefined, warn?: (message: string) => void): RemotePedRig {
  const library = store === undefined ? { duration: (): number => 0 } : libraryOf(store);

  return new RemotePedRig(controllerOf(library), { libraries: store, warn });
}

/** Let promise chains (the store's load, the rig's fire-and-forget request) settle. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function storeOf(
  options: { available?: readonly string[]; enabledTiers?: readonly AnimationLibraryTier[] } = {},
): StoreHarness {
  const available = options.available ?? Object.keys(BANKS);
  const held = new Map<string, { reject: (error: Error) => void; resolve: () => void }>();
  const holds = new Set<string>();
  const loadAnimations = vi.fn<Loader>((ifpName) => {
    const bank = BANKS[ifpName];
    if (bank === undefined) {
      return Promise.reject(new Error(`no bank ${ifpName}`));
    }
    const loaded: ReadonlyMap<string, AnimationClip> = new Map(
      [...bank].map(([name, length]) => [name, clipOf(name, length)]),
    );
    if (!holds.has(ifpName)) {
      return Promise.resolve(loaded);
    }

    return new Promise((resolve, reject) => {
      held.set(ifpName, { reject, resolve: (): void => resolve(loaded) });
    });
  });
  const hasLibrary = vi.fn((ifpName: string) => available.includes(ifpName));
  const store = createAnimationLibraryStore({ enabledTiers: options.enabledTiers, hasLibrary, loadAnimations });

  return {
    fail: (ifpName): void => held.get(ifpName)?.reject(new Error('network')),
    hasLibrary,
    hold: (ifpName): void => {
      holds.add(ifpName);
    },
    loadAnimations,
    release: async (ifpName): Promise<void> => {
      holds.delete(ifpName);
      held.get(ifpName)?.resolve();
      await settle();
    },
    store,
  };
}

describe('resolveScripted', () => {
  describe('negative cases', () => {
    it('without a store every non-PED library stays unsupported, exactly like scriptedClipOf', () => {
      const library = { duration: (): number => 1 };

      for (const lib of ['DANCING', 'WOP', 'FAT', '', 'PEDX']) {
        const anim = animOf({ lib });

        expect(scriptedClipOf(anim, 10, library)).toBeNull();
        expect(resolveScripted(anim, 10, library)).toEqual({ kind: 'unsupported', reason: 'no-libraries' });
      }
    });

    it.each(['SEX', 'strip', 'SnM', 'blowjobz', 'PAULNMAC'])(
      'denied library %s is blocked and never fetched',
      async (lib) => {
        const { hasLibrary, loadAnimations, store } = storeOf({ available: [`${lib.toLowerCase()}.ifp`] });

        for (const name of ['anything', 'null', '']) {
          expect(resolveScripted(animOf({ lib, name }), 0, libraryOf(store), store, { retryFailed: true })).toEqual(
            name === 'anything'
              ? { kind: 'unsupported', reason: 'blocked' }
              : { kind: 'unsupported', reason: 'preload' },
          );
        }
        await settle();

        expect(loadAnimations).not.toHaveBeenCalled();
        expect(hasLibrary).not.toHaveBeenCalled();
      },
    );

    it('a library off the allowlist (opt-in tier off) is not-allowlisted and never fetched; its preload is silent', async () => {
      const { loadAnimations, store } = storeOf();

      expect(resolveScripted(animOf({ lib: 'FAT', name: 'idle_tired' }), 0, libraryOf(store), store)).toEqual({
        kind: 'unsupported',
        reason: 'not-allowlisted',
      });
      expect(resolveScripted(animOf({ lib: 'FAT', name: 'null' }), 0, libraryOf(store), store)).toEqual({
        kind: 'unsupported',
        reason: 'preload',
      });
      await settle();

      expect(loadAnimations).not.toHaveBeenCalled();
    });

    it.each(['../x', 'dancing.ifp', 'dancing:x', 'a b', '', 'x'.repeat(25), 'ped'])(
      'the wire string %j never reaches the loader',
      async (lib) => {
        const { loadAnimations, store } = storeOf();
        const resolution = resolveScripted(animOf({ lib }), 0, libraryOf(store), store, { retryFailed: true });

        expect(resolution.kind).toBe('unsupported');
        await settle();
        expect(loadAnimations).not.toHaveBeenCalled();
      },
    );

    it('an allowlisted library missing from the manifest is unavailable (no fetch, no throw)', async () => {
      const { loadAnimations, store } = storeOf({ available: [] });

      expect(resolveScripted(animOf(), 0, libraryOf(store), store)).toEqual({
        kind: 'unsupported',
        reason: 'unavailable',
      });
      await settle();
      expect(loadAnimations).not.toHaveBeenCalled();
    });

    it('an unknown clip on a ready library is unknown-clip (the PED map is not consulted)', async () => {
      const { store } = storeOf();
      await store.request('DANCING');
      const library = {
        duration: (name: string): number => (name === 'no_such_clip' ? 5 : libraryOf(store).duration(name)),
      };

      expect(resolveScripted(animOf({ name: 'no_such_clip' }), 0, library, store)).toEqual({
        kind: 'unsupported',
        reason: 'unknown-clip',
      });
    });

    it('a failed library only retries on a fresh apply (after the retry interval), never while re-resolving a pending one', async () => {
      resetReportedAnimations();
      const clock = vi.spyOn(performance, 'now');
      try {
        clock.mockReturnValue(0);
        const { fail, hold, loadAnimations, store } = storeOf();
        hold('dancing.ifp');
        resolveScripted(animOf(), 0, libraryOf(store), store);
        fail('dancing.ifp');
        await settle();
        expect(store.statusOf('DANCING')).toBe('failed');
        loadAnimations.mockClear();

        expect(resolveScripted(animOf(), 0, libraryOf(store), store)).toEqual({
          kind: 'unsupported',
          reason: 'failed',
        });
        expect(resolveScripted(animOf(), 0, libraryOf(store), store, { retryFailed: true })).toEqual({
          kind: 'unsupported',
          reason: 'failed',
        }); // inside the interval
        expect(loadAnimations).not.toHaveBeenCalled();
        clock.mockReturnValue(10_000);
        expect(resolveScripted(animOf(), 0, libraryOf(store), store, { retryFailed: true })).toEqual({
          kind: 'pending',
          lib: 'DANCING',
        });
        expect(loadAnimations).toHaveBeenCalledTimes(1);
        await settle();
      } finally {
        clock.mockRestore();
      }
    });
  });

  describe('positive cases', () => {
    it('PED goes through the unchanged route, with or without a store (a loaded fat.ifp does not shadow idle_tired)', async () => {
      const { release, store } = storeOf({ enabledTiers: ['fighting'] });
      await store.request('FAT');
      await release('fat.ifp');
      const library = libraryOf(store, new Map([['idle_tired', 7]]));
      const anim = animOf({ lib: 'PED', name: 'IDLE_TIRED' });

      expect(store.clips.has('fat:idle_tired')).toBe(true);
      const bare = resolveScripted(anim, 10, library);
      expect(bare).toEqual({ clip: scriptedClipOf(anim, 10, library), kind: 'clip' });
      expect(resolveScripted(anim, 10, library, store)).toEqual(bare);
      expect(bare.kind === 'clip' && bare.clip.name).toBe('idle_tired');
      const fat = resolveScripted(animOf({ lib: 'FAT', name: 'idle_tired' }), 10, library, store);
      expect(fat.kind === 'clip' && fat.clip.name).toBe('fat:idle_tired');
    });

    it('the same clip name in two libraries resolves to two different keys', async () => {
      const { store } = storeOf();
      await store.request('DANCING');
      await store.request('WOP');
      const library = libraryOf(store);
      const dancing = resolveScripted(animOf({ name: 'dance_loop' }), 0, library, store);
      const wop = resolveScripted(animOf({ lib: 'WOP', name: 'dance_loop' }), 0, library, store);

      expect(dancing.kind === 'clip' && dancing.clip.name).toBe('dancing:dance_loop');
      expect(wop.kind === 'clip' && wop.clip.name).toBe('wop:dance_loop');
      expect(store.clips.get('dancing:dance_loop')).not.toBe(store.clips.get('wop:dance_loop'));
    });

    it('is case-insensitive and applies the same blend and timer rules as PED to a library clip', async () => {
      const { store } = storeOf();
      await store.request('dancing');
      const resolution = resolveScripted(
        animOf({ delta: 2, lib: 'dAnCiNg', name: 'DAN_down_A', time: 900 }),
        42,
        libraryOf(store),
        store,
      );

      expect(resolution).toEqual({
        clip: { fade: 0.5, freeze: false, loop: true, name: 'dancing:dan_down_a', startedAt: 42, time: 900 },
        kind: 'clip',
      });
    });

    it('an idle library is requested once and pending; a loading one shares the load', async () => {
      const { hold, loadAnimations, release, store } = storeOf();
      hold('carry.ifp');
      const library = libraryOf(store);
      const anim = animOf({ lib: 'CARRY', name: 'crry_prtial' });

      expect(resolveScripted(anim, 0, library, store)).toEqual({ kind: 'pending', lib: 'CARRY' });
      expect(resolveScripted(anim, 0, library, store)).toEqual({ kind: 'pending', lib: 'CARRY' });
      expect(loadAnimations).toHaveBeenCalledTimes(1);
      await release('carry.ifp');

      expect(resolveScripted(anim, 0, library, store).kind).toBe('clip');
    });

    it('a preload on an allowlisted library only requests it (silent, nothing to play)', async () => {
      const { loadAnimations, store } = storeOf();

      for (const name of ['null', 'NULL', '']) {
        expect(resolveScripted(animOf({ lib: 'CARRY', name }), 0, libraryOf(store), store)).toEqual({
          kind: 'unsupported',
          reason: 'preload',
        });
      }
      await settle();

      expect(loadAnimations).toHaveBeenCalledTimes(1);
      expect(loadAnimations).toHaveBeenCalledWith('carry.ifp');
      expect(store.statusOf('CARRY')).toBe('ready');
    });
  });
});

describe('reportUnsupportedAnimation', () => {
  describe('negative cases', () => {
    it('blocked, preload and no-libraries on a library are silent', () => {
      resetReportedAnimations();
      const warn = vi.fn();

      reportUnsupportedAnimation(animOf({ lib: 'SEX' }), warn, 'blocked');
      reportUnsupportedAnimation(animOf({ lib: 'CARRY', name: 'null' }), warn, 'preload');

      expect(warn).not.toHaveBeenCalled();
    });

    it('unknown clips are reported once per lib:name, not once per library', () => {
      resetReportedAnimations();
      const warn = vi.fn();
      const anim = animOf({ name: 'No_Such' });

      reportUnsupportedAnimation(anim, warn, 'unknown-clip');
      reportUnsupportedAnimation(animOf({ name: 'no_such' }), warn, 'unknown-clip');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith('ApplyAnimation: unknown clip "No_Such" in library "DANCING"');

      reportUnsupportedAnimation(animOf({ name: 'other_missing' }), warn, 'unknown-clip');
      reportUnsupportedAnimation(animOf({ lib: 'WOP', name: 'no_such' }), warn, 'unknown-clip');
      expect(warn).toHaveBeenCalledTimes(3);
    });

    it('stops reporting new library keys after a bound (wire strings cannot grow the set forever)', () => {
      resetReportedAnimations();
      const warn = vi.fn();

      for (let index = 0; index < 400; index += 1) {
        reportUnsupportedAnimation(animOf({ name: `junk_${index}` }), warn, 'unknown-clip');
      }

      expect(warn).toHaveBeenCalledTimes(256);
    });
  });

  describe('positive cases', () => {
    it('keeps the legacy message without a reason and the reason-specific ones with a store', () => {
      resetReportedAnimations();
      const warn = vi.fn<(message: string) => void>();

      reportUnsupportedAnimation(animOf({ lib: 'DANCING' }), warn);
      reportUnsupportedAnimation(animOf({ lib: 'DANCING' }), warn, 'no-libraries');
      reportUnsupportedAnimation(animOf({ lib: 'FAT' }), warn, 'not-allowlisted');
      reportUnsupportedAnimation(animOf({ lib: 'BEACH' }), warn, 'unavailable');
      reportUnsupportedAnimation(animOf({ lib: 'WOP' }), warn, 'failed');

      expect(warn.mock.calls.map(([message]) => message)).toEqual([
        'ApplyAnimation: library "DANCING" is not available (only PED is packed)',
        'ApplyAnimation: library "FAT" is not enabled by the animation library policy',
        'ApplyAnimation: library "BEACH" is not packed in this game build',
        'ApplyAnimation: library "WOP" failed to load',
      ]);
    });

    it('PED reports are untouched by a reason', () => {
      resetReportedAnimations();
      const warn = vi.fn();

      reportUnsupportedAnimation(animOf({ lib: 'PED', name: 'Nope' }), warn, 'unknown-clip');
      reportUnsupportedAnimation(animOf({ lib: 'PED', name: 'nope' }), warn);

      expect(warn.mock.calls).toEqual([['ApplyAnimation: unknown ped.ifp clip "Nope"']]);
    });
  });
});

describe('RemotePedRig with animation libraries', () => {
  describe('negative cases', () => {
    it('plays nothing and reports the legacy message when no store is wired (the flag-off behaviour)', () => {
      resetReportedAnimations();
      const warn = vi.fn();
      const rig = rigOf(undefined, warn);

      expect(rig.applyScripted(DANCE, 1000)).toBe(false);
      expect(rig.pendingOf()).toBeNull();
      expect(rig.apply(IDLE, 1100, 0.016).source).toBe('locomotion');
      expect(warn).toHaveBeenCalledWith('ApplyAnimation: library "DANCING" is not available (only PED is packed)');
    });

    it('a denied library is silent, retains nothing and never loads', async () => {
      resetReportedAnimations();
      const warn = vi.fn();
      const { loadAnimations, store } = storeOf();
      const rig = rigOf(store, warn);

      expect(rig.applyScripted(animOf({ lib: 'STRIP', name: 'strip_a' }), 0)).toBe(false);
      expect(rig.applyScripted(animOf({ lib: 'SEX', name: 'null' }), 0)).toBe(false);
      await settle();

      expect(rig.pendingOf()).toBeNull();
      expect(warn).not.toHaveBeenCalled();
      expect(loadAnimations).not.toHaveBeenCalled();
    });

    it('a preload sweep (CrimeGTA style) over allowlisted, off-list and denied libraries reports nothing', async () => {
      resetReportedAnimations();
      const warn = vi.fn();
      const { loadAnimations, store } = storeOf();
      const rig = rigOf(store, warn);

      for (const lib of ['CARRY', 'DANCING', 'FAT', 'STRIP', 'SWAT', 'PARACHUTE', 'TATTOOS', 'NOPE_LIB']) {
        rig.applyScripted(animOf({ lib, name: 'null' }), 0);
      }
      await settle();

      expect(warn).not.toHaveBeenCalled();
      expect(rig.pendingOf()).toBeNull();
      expect(loadAnimations.mock.calls.map(([ifp]) => ifp).sort()).toEqual(['carry.ifp', 'dancing.ifp']);
    });

    it('an unknown clip on a ready library reports once per lib:name and keeps the pose', async () => {
      resetReportedAnimations();
      const warn = vi.fn();
      const { store } = storeOf();
      await store.request('DANCING');
      const rig = rigOf(store, warn);

      expect(rig.applyScripted(animOf({ name: 'no_such_clip' }), 0)).toBe(false);
      expect(rig.applyScripted(animOf({ name: 'NO_SUCH_CLIP' }), 5)).toBe(false);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(rig.apply(IDLE, 10, 0.016).source).toBe('locomotion');
    });

    it('RPC 87 (clearScripted) cancels a pending animation: it never starts when the library arrives', async () => {
      const { hold, release, store } = storeOf();
      hold('dancing.ifp');
      const rig = rigOf(store);
      rig.applyScripted(DANCE, 1000);
      expect(rig.pendingOf()).toEqual({ lib: 'DANCING', name: 'DAN_Down_A' });

      rig.clearScripted();
      expect(rig.pendingOf()).toBeNull();
      await release('dancing.ifp');

      expect(rig.apply(IDLE, 1500, 0.016).source).toBe('locomotion');
    });

    it('a death retires a pending animation (a respawn does not replay it)', async () => {
      const { hold, release, store } = storeOf();
      hold('dancing.ifp');
      const rig = rigOf(store);
      rig.applyScripted(DANCE, 1000);

      rig.apply(DEAD, 1100, 0.016);
      expect(rig.pendingOf()).toBeNull();
      await release('dancing.ifp');

      expect(rig.apply(IDLE, 1200, 0.016).source).toBe('locomotion');
    });

    it('dispose drops the pending animation', async () => {
      const { hold, release, store } = storeOf();
      hold('dancing.ifp');
      const rig = rigOf(store);
      rig.applyScripted(DANCE, 1000);

      rig.dispose();
      await release('dancing.ifp');

      expect(rig.pendingOf()).toBeNull();
    });

    it('a load failure drops the pending animation and reports it once (no retry loop)', async () => {
      resetReportedAnimations();
      const warn = vi.fn();
      const { fail, hold, loadAnimations, store } = storeOf();
      hold('dancing.ifp');
      const rig = rigOf(store, warn);
      rig.applyScripted(DANCE, 1000);

      fail('dancing.ifp');
      await settle();
      for (let frame = 0; frame < 5; frame += 1) {
        expect(rig.apply(IDLE, 1100 + frame * 16, 0.016).source).toBe('locomotion');
      }

      expect(rig.pendingOf()).toBeNull();
      expect(warn.mock.calls).toEqual([['ApplyAnimation: library "DANCING" failed to load']]);
      expect(loadAnimations).toHaveBeenCalledTimes(1);
    });

    it('a pending animation whose clip does not exist is dropped once the library is ready (unknown-clip, reported)', async () => {
      resetReportedAnimations();
      const warn = vi.fn();
      const { hold, release, store } = storeOf();
      hold('dancing.ifp');
      const rig = rigOf(store, warn);
      rig.applyScripted(animOf({ name: 'no_such_clip' }), 1000);

      await release('dancing.ifp');
      rig.apply(IDLE, 1100, 0.016);

      expect(rig.pendingOf()).toBeNull();
      expect(warn.mock.calls).toEqual([['ApplyAnimation: unknown clip "no_such_clip" in library "DANCING"']]);
    });
  });

  describe('positive cases', () => {
    it('applies a pending animation once its library is ready, with the ORIGINAL arrival time', async () => {
      const { hold, release, store } = storeOf();
      hold('dancing.ifp');
      const rig = rigOf(store);

      expect(rig.applyScripted(animOf({ loop: false }), 1000)).toBe(true); // dan_down_a is 4 s
      expect(rig.apply(IDLE, 1100, 0.016).source).toBe('locomotion');
      await release('dancing.ifp');

      const decision = rig.apply(IDLE, 2500, 0.016);
      expect(decision).toMatchObject({ clip: 'dancing:dan_down_a', loop: false, source: 'scripted' });
      expect(rig.pendingOf()).toBeNull();
      // Timed from the arrival (1000), not from the load (2500): it is over at 5000 on the rig clock.
      expect(rig.apply(IDLE, 4999, 0.016).source).toBe('scripted');
      expect(rig.apply(IDLE, 5001, 0.016).source).toBe('locomotion');
    });

    it('a timed animation that expired while its library loaded never shows', async () => {
      const { hold, release, store } = storeOf();
      hold('carry.ifp');
      const rig = rigOf(store);
      rig.applyScripted(animOf({ lib: 'CARRY', name: 'crry_prtial', time: 1000 }), 0);

      await release('carry.ifp');

      expect(rig.apply(IDLE, 5000, 0.016).source).toBe('locomotion');
    });

    it('an already-loaded library plays at once, and a preload makes the later real animation instant', async () => {
      const { store } = storeOf();
      const rig = rigOf(store);
      rig.applyScripted(animOf({ lib: 'CARRY', name: 'null' }), 0);
      await settle();

      expect(rig.applyScripted(animOf({ lib: 'CARRY', name: 'CRRY_prtial' }), 100)).toBe(true);
      expect(rig.pendingOf()).toBeNull();
      expect(rig.apply(IDLE, 150, 0.016)).toMatchObject({ clip: 'carry:crry_prtial', source: 'scripted' });
    });

    it('a newer PED animation supersedes the pending one and plays immediately beside a loading library', async () => {
      const { hold, release, store } = storeOf();
      hold('dancing.ifp');
      const rig = rigOf(store);
      rig.applyScripted(DANCE, 0);

      expect(rig.applyScripted(animOf({ lib: 'PED', name: 'handsup' }), 10)).toBe(true);
      expect(rig.pendingOf()).toBeNull(); // the newer animation supersedes the loading one
      expect(rig.apply(IDLE, 20, 0.016)).toMatchObject({ clip: 'handsup', source: 'scripted' });
      await release('dancing.ifp');

      expect(rig.apply(IDLE, 30, 0.016)).toMatchObject({ clip: 'handsup', source: 'scripted' });
    });
  });
});

describe('RemotePlayerEntity with animation libraries', () => {
  describe('negative cases', () => {
    it('RPC 87 and death clear a pending animation held by the rig', async () => {
      const { hold, release, store } = storeOf();
      hold('dancing.ifp');
      const entity = new RemotePlayerEntity('cleared', null);
      const rig = rigOf(store);
      entity.attach(new Group(), rig);
      entity.applyScriptedAnimation(DANCE, 1000);
      expect(rig.pendingOf()).not.toBeNull();

      entity.clearScriptedAnimation();
      expect(rig.pendingOf()).toBeNull();

      entity.applyScriptedAnimation(DANCE, 1100);
      entity.applyDeath(1200);
      expect(rig.pendingOf()).toBeNull();
      await release('dancing.ifp');
      entity.update(1300);

      expect(rig.decisionOf()?.source).not.toBe('scripted');
      entity.dispose();
    });

    it('a rejected library animation is not retained for a later rig', () => {
      resetReportedAnimations();
      const { store } = storeOf();
      const entity = new RemotePlayerEntity('rejected', null);
      entity.attach(new Group(), rigOf(store));
      entity.applyScriptedAnimation(animOf({ lib: 'STRIP', name: 'strip_a' }), 1000);
      const late = rigOf(store);
      entity.attach(new Group(), late);

      expect(late.pendingOf()).toBeNull();
      expect(late.apply(IDLE, 1100, 0.016).source).toBe('locomotion');
      entity.dispose();
    });
  });

  describe('positive cases', () => {
    it('a pending animation survives a skin change (rig replacement) and plays on the new rig', async () => {
      const { hold, release, store } = storeOf();
      hold('dancing.ifp');
      const entity = new RemotePlayerEntity('skin', null);
      const first = rigOf(store);
      entity.attach(new Group(), first);
      entity.applyScriptedAnimation(DANCE, 1000);
      expect(first.pendingOf()).not.toBeNull();

      const second = rigOf(store);
      entity.attach(new Group(), second); // skin change: new model + new rig
      expect(first.pendingOf()).toBeNull(); // old rig disposed
      expect(second.pendingOf()).toEqual({ lib: 'DANCING', name: 'DAN_Down_A' });
      await release('dancing.ifp');
      entity.update(3000);

      expect(second.decisionOf()).toMatchObject({ clip: 'dancing:dan_down_a', source: 'scripted' });
      entity.dispose();
    });

    it('an animation that arrives before the model is kept, then goes pending and plays on the late rig', async () => {
      const { release, store } = storeOf();
      const entity = new RemotePlayerEntity('late', null);
      entity.applyScriptedAnimation(DANCE, 1000);
      const rig = rigOf(store);
      entity.attach(new Group(), rig);
      expect(rig.pendingOf()).not.toBeNull();

      await release('dancing.ifp');
      entity.update(2000);

      expect(rig.decisionOf()).toMatchObject({ clip: 'dancing:dan_down_a', source: 'scripted' });
      entity.dispose();
    });
  });
});

describe('ActorSystem with animation libraries', () => {
  describe('positive cases', () => {
    it('an RPC 173 library animation applied while the library loads plays once ready, on the actor clock', async () => {
      const { hold, release, store } = storeOf();
      hold('dancing.ifp');
      const rig = rigOf(store);
      const system = new ActorSystem({
        entityRoot: new Group(),
        loadPed: (): Promise<LoadedPed> => Promise.resolve({ object: new Group(), rig }),
      });
      const show: ActorEvent = {
        data: {
          ActorID: 3,
          Angle: 0,
          CustomSkin: 0,
          Health: 100,
          Invulnerable: false,
          isDL: false,
          Position: { x: 0, y: 0, z: 0 },
          SkinID: 287,
        },
        type: 'show',
      };
      system.apply(show);
      await settle();
      system.update(0.5);
      system.apply({ data: { ActorID: 3, Anim: DANCE }, type: 'animation' });
      system.update(0.5);
      expect(rig.decisionOf()?.source).toBe('locomotion');
      expect(rig.pendingOf()).not.toBeNull();

      await release('dancing.ifp');
      system.update(0.5);

      expect(rig.decisionOf()).toMatchObject({ clip: 'dancing:dan_down_a', source: 'scripted' });

      system.apply({ data: { ActorID: 3 }, type: 'clearAnimations' });
      system.update(0.5);
      expect(rig.decisionOf()?.source).toBe('locomotion');
      system.dispose();
    });
  });
});

describe('LocalScriptedAnimation with animation libraries', () => {
  describe('negative cases', () => {
    it('without a store a library animation is rejected with the legacy message (flag off)', () => {
      resetReportedAnimations();
      const warn = vi.fn();
      const owner = new LocalScriptedAnimation({ library: { duration: (): number => 1 }, warn });

      expect(owner.apply(DANCE, 1000)).toBe(false);
      expect(owner.pendingOf()).toBeNull();
      expect(owner.presentation(1001)).toBeNull();
      expect(warn).toHaveBeenCalledWith('ApplyAnimation: library "DANCING" is not available (only PED is packed)');
    });

    it('a denied library and a preload are silent, retain nothing and never load', async () => {
      resetReportedAnimations();
      const warn = vi.fn();
      const { loadAnimations, store } = storeOf();
      const owner = new LocalScriptedAnimation({ libraries: store, library: libraryOf(store), warn });

      expect(owner.apply(animOf({ lib: 'SEX', name: 'sex_1_w' }), 0)).toBe(false);
      expect(owner.apply(animOf({ lib: 'STRIP', name: 'null' }), 0)).toBe(false);
      expect(owner.apply(animOf({ lib: 'FAT', name: 'null' }), 0)).toBe(false);
      await settle();

      expect(owner.pendingOf()).toBeNull();
      expect(owner.presentation(1)).toBeNull();
      expect(warn).not.toHaveBeenCalled();
      expect(loadAnimations).not.toHaveBeenCalled();
    });

    it('clear (RPC 87, death, seat entry) cancels a pending animation', async () => {
      const { hold, release, store } = storeOf();
      hold('dancing.ifp');
      const owner = new LocalScriptedAnimation({ libraries: store, library: libraryOf(store) });
      owner.apply(DANCE, 1000);

      owner.clear();
      await release('dancing.ifp');

      expect(owner.pendingOf()).toBeNull();
      expect(owner.presentation(1500)).toBeNull();
      expect(owner.holdsLocomotion(1500)).toBe(false);
    });

    it('a load failure drops the pending animation and reports it once', async () => {
      resetReportedAnimations();
      const warn = vi.fn();
      const { fail, hold, store } = storeOf();
      hold('dancing.ifp');
      const owner = new LocalScriptedAnimation({ libraries: store, library: libraryOf(store), warn });
      owner.apply(DANCE, 1000);
      fail('dancing.ifp');
      await settle();

      expect(owner.presentation(1100)).toBeNull();
      expect(owner.presentation(1200)).toBeNull();
      expect(owner.pendingOf()).toBeNull();
      expect(warn.mock.calls).toEqual([['ApplyAnimation: library "DANCING" failed to load']]);
    });

    it('a pending animation that expired while loading never presents', async () => {
      const { hold, release, store } = storeOf();
      hold('carry.ifp');
      const owner = new LocalScriptedAnimation({ libraries: store, library: libraryOf(store) });
      owner.apply(animOf({ lib: 'CARRY', name: 'crry_prtial', time: 500 }), 1000);
      await release('carry.ifp');

      expect(owner.presentation(9000)).toBeNull();
      expect(owner.holdsLocomotion(9000)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('keeps locomotion free while pending, then presents the library clip timed from the arrival', async () => {
      const { hold, release, store } = storeOf();
      hold('dancing.ifp');
      const owner = new LocalScriptedAnimation({ libraries: store, library: libraryOf(store) });

      expect(owner.apply(DANCE, 1000)).toBe(true);
      expect(owner.pendingOf()).toEqual({ lib: 'DANCING', name: 'DAN_Down_A' });
      expect(owner.holdsLocomotion(1100)).toBe(false);
      await release('dancing.ifp');

      expect(owner.presentation(2000)).toEqual({ clip: 'dancing:dan_down_a', fade: 1 / 4.1, held: false, loop: true });
      expect(owner.snapshot(2000)).toMatchObject({ clip: 'dancing:dan_down_a', phase: 'playing', startedAt: 1000 });
      expect(owner.holdsLocomotion(2000)).toBe(true);
      owner.clear();
      expect(owner.presentation(2001)).toBeNull();
    });

    it('PED stays on the accepted route beside a store', () => {
      const { loadAnimations, store } = storeOf();
      const owner = new LocalScriptedAnimation({ libraries: store, library: libraryOf(store) });

      expect(owner.apply(animOf({ lib: 'PED', name: 'handsup' }), 500)).toBe(true);
      expect(owner.presentation(600)).toEqual({ clip: 'handsup', fade: 1 / 4.1, held: false, loop: true });
      expect(loadAnimations).not.toHaveBeenCalled();
    });
  });
});

describe('PED names cannot reach library keys', () => {
  describe('negative cases', () => {
    it.each(['dancing:dan_down_a', 'DANCING:DAN_Down_A', 'wop:dance_loop', ':', 'x:'])(
      'PED:%j is an unknown PED clip even when that library key is loaded',
      async (name) => {
        resetReportedAnimations();
        const warn = vi.fn();
        const { store } = storeOf();
        await store.request('DANCING');
        await store.request('WOP');
        const library = libraryOf(store);
        const anim = animOf({ lib: 'PED', name });

        expect(resolveScripted(anim, 0, library, store)).toEqual({ kind: 'unsupported', reason: 'unknown-clip' });
        const rig = rigOf(store, warn);
        expect(rig.applyScripted(anim, 0)).toBe(false);
        expect(rig.pendingOf()).toBeNull();
        expect(warn).toHaveBeenCalledWith(`ApplyAnimation: unknown ped.ifp clip "${name}"`);
        const owner = new LocalScriptedAnimation({ libraries: store, library });
        expect(owner.apply(anim, 0)).toBe(false);
        expect(owner.holdsLocomotion(1)).toBe(false);
      },
    );
  });

  describe('positive cases', () => {
    it('the same key through its own library still resolves', async () => {
      const { store } = storeOf();
      await store.request('DANCING');

      expect(resolveScripted(animOf({ name: 'dan_down_a' }), 0, libraryOf(store), store).kind).toBe('clip');
    });
  });
});

describe('failed library retry interval', () => {
  describe('negative cases', () => {
    it('a repeated ApplyAnimation does not refetch a failed library more than once per 10 s', async () => {
      resetReportedAnimations();
      const clock = vi.spyOn(performance, 'now');
      try {
        clock.mockReturnValue(1000);
        const warn = vi.fn();
        const { fail, hold, loadAnimations, store } = storeOf();
        hold('dancing.ifp');
        const rig = rigOf(store, warn);
        rig.applyScripted(DANCE, 0); // first request at t=1000
        fail('dancing.ifp');
        await settle();
        expect(store.statusOf('DANCING')).toBe('failed');
        expect(loadAnimations).toHaveBeenCalledTimes(1);

        for (const at of [1001, 2000, 5000, 10_999]) {
          clock.mockReturnValue(at);
          expect(rig.applyScripted(DANCE, at)).toBe(false);
        }
        expect(loadAnimations).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls).toEqual([['ApplyAnimation: library "DANCING" failed to load']]);
        rig.apply(IDLE, 11_000, 0.016); // the first, still pending animation learns the library failed
        expect(rig.pendingOf()).toBeNull();
        expect(warn).toHaveBeenCalledTimes(1);
      } finally {
        clock.mockRestore();
      }
    });

    it('the same gate throttles the local owner', async () => {
      resetReportedAnimations();
      const clock = vi.spyOn(performance, 'now');
      try {
        clock.mockReturnValue(0);
        const { fail, hold, loadAnimations, store } = storeOf();
        hold('dancing.ifp');
        const owner = new LocalScriptedAnimation({ libraries: store, library: libraryOf(store) });
        owner.apply(DANCE, 0);
        fail('dancing.ifp');
        await settle();

        clock.mockReturnValue(3000);
        expect(owner.apply(DANCE, 3000)).toBe(false);
        expect(loadAnimations).toHaveBeenCalledTimes(1);
      } finally {
        clock.mockRestore();
      }
    });
  });

  describe('positive cases', () => {
    it('a fresh ApplyAnimation after the interval retries once and plays when the retry succeeds', async () => {
      resetReportedAnimations();
      const clock = vi.spyOn(performance, 'now');
      try {
        clock.mockReturnValue(0);
        const { fail, hold, loadAnimations, release, store } = storeOf();
        hold('dancing.ifp');
        const rig = rigOf(store);
        rig.applyScripted(DANCE, 0);
        fail('dancing.ifp');
        await settle();

        clock.mockReturnValue(10_000);
        expect(rig.applyScripted(DANCE, 10_000)).toBe(true);
        expect(loadAnimations).toHaveBeenCalledTimes(2);
        await release('dancing.ifp');

        expect(rig.apply(IDLE, 10_100, 0.016)).toMatchObject({ clip: 'dancing:dan_down_a', source: 'scripted' });
      } finally {
        clock.mockRestore();
      }
    });
  });
});

describe('wire strings in library diagnostics are cut', () => {
  describe('negative cases', () => {
    it('a very long clip or library name is truncated in the message and dedupes by its prefix', () => {
      resetReportedAnimations();
      const warn = vi.fn<(message: string) => void>();
      const longName = 'x'.repeat(500);

      reportUnsupportedAnimation(animOf({ name: longName }), warn, 'unknown-clip');
      reportUnsupportedAnimation(animOf({ name: `${longName}y` }), warn, 'unknown-clip');

      expect(warn).toHaveBeenCalledTimes(1);
      const message = warn.mock.calls[0][0];
      expect(message.length).toBeLessThan(120);
      expect(message).toBe(`ApplyAnimation: unknown clip "${'x'.repeat(48)}..." in library "DANCING"`);
    });
  });

  describe('positive cases', () => {
    it('short names are reported verbatim', () => {
      resetReportedAnimations();
      const warn = vi.fn<(message: string) => void>();

      reportUnsupportedAnimation(animOf({ name: 'short' }), warn, 'unknown-clip');

      expect(warn).toHaveBeenCalledWith('ApplyAnimation: unknown clip "short" in library "DANCING"');
    });
  });
});
