import type { RemoteFootSync } from '@samp-web/mp-sync/incoming-foot.js';
import type { AnimationData } from '@samp-web/netcode/index.js';

import { AnimationClip, Group, type Mesh, QuaternionKeyframeTrack } from 'three';
import { describe, expect, it, vi } from 'vitest';

import type { RigController, RigPose } from './remote-ped-rig';

import { animationLibrariesSnapshot } from './animation-library-diagnostics';
import { ANIMATION_LIBRARIES_ENABLED } from './animation-library-flag';
import { createAnimationLibraryStore } from './animation-library-store';
import { RemotePedRig, resetReportedAnimations } from './remote-ped-rig';
import { RemotePlayerEntity } from './remote-player';
import { libraryClipOfSpecialAction } from './special-action-animations';

/** Real table ids (see animation-index.test.ts). */
const ID = {
  carryCrry: 259,
  danceLoop: 405,
  fatIdle: 454,
  handsup: 1169,
  idleStance: 1189,
  pissLoop: 984,
  stripCash: 1470,
};

const BANKS: Record<string, [string, number][]> = {
  'bar.ifp': [['dnk_stndm_loop', 2]],
  'carry.ifp': [['crry_prtial', 2]],
  'dancing.ifp': [['dance_loop', 2]],
  'gangs.ifp': [['smkcig_prtl', 2]],
  'paulnmac.ifp': [['piss_loop', 2]],
};

const IDLE: RigPose = {
  aiming: false,
  dead: false,
  enteringVehicle: false,
  seated: null,
  specialAction: 0,
  speed: 0,
};

function clipOf(name: string, duration: number): AnimationClip {
  return new AnimationClip(name, duration, [
    new QuaternionKeyframeTrack('Pelvis.quaternion', [0, duration], [0, 0, 0, 1, 0, 0, 0, 1]),
  ]);
}

function foot(overrides: Partial<RemoteFootSync> = {}): RemoteFootSync {
  return {
    AnimationFlags: 0,
    AnimationID: 0,
    HealthArmour: { x: 100, y: 0 },
    Keys: 0,
    LeftRight: 0,
    PlayerID: 1,
    Position: { x: 0, y: 0, z: 13 },
    Rotation: { w: 1, x: 0, y: 0, z: 0 },
    SpecialAction: 0,
    SurfingData: { id: 0, offset: { x: 0, y: 0, z: 0 }, type: 0 },
    UpDown: 0,
    Velocity: { x: 0, y: 0, z: 0 },
    WeaponAdditionalKey: 0,
    ...overrides,
  };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function setup(options: { hold?: string[]; withStore?: boolean } = {}): {
  fail: (ifp: string) => void;
  loadAnimations: ReturnType<typeof vi.fn<(ifp: string) => Promise<ReadonlyMap<string, AnimationClip>>>>;
  release: (ifp: string) => Promise<void>;
  rig: RemotePedRig;
  store: ReturnType<typeof createAnimationLibraryStore>;
  warn: ReturnType<typeof vi.fn<(message: string) => void>>;
} {
  resetReportedAnimations();
  const holds = new Set(options.hold ?? []);
  const held = new Map<string, { reject: (error: Error) => void; resolve: () => void }>();
  const loadAnimations = vi.fn((ifp: string) => {
    const bank = BANKS[ifp];
    if (bank === undefined) {
      return Promise.reject(new Error(`no bank ${ifp}`));
    }
    const loaded: ReadonlyMap<string, AnimationClip> = new Map(
      bank.map(([name, length]) => [name, clipOf(name, length)]),
    );
    if (!holds.has(ifp)) {
      return Promise.resolve(loaded);
    }

    return new Promise<ReadonlyMap<string, AnimationClip>>((resolve, reject) => {
      held.set(ifp, { reject, resolve: (): void => resolve(loaded) });
    });
  });
  const store = createAnimationLibraryStore({
    hasLibrary: (ifp) => ifp in BANKS || ifp === 'fat.ifp',
    loadAnimations,
  });
  const warn = vi.fn<(message: string) => void>();
  const controller: RigController = {
    duration: (name) => store.clips.get(name.toLowerCase())?.duration ?? (name === 'handsup' ? 2 : 0),
    play: () => undefined,
    setSpeed: () => undefined,
    update: () => undefined,
  };
  const rig = new RemotePedRig(controller, { libraries: options.withStore === false ? undefined : store, warn });

  return {
    fail: (ifp): void => held.get(ifp)?.reject(new Error('network')),
    loadAnimations,
    release: async (ifp): Promise<void> => {
      holds.delete(ifp);
      held.get(ifp)?.resolve();
      await settle();
    },
    rig,
    store,
    warn,
  };
}

const SCRIPT: AnimationData = {
  delta: 4.1,
  freeze: false,
  lib: 'PED',
  lockX: false,
  lockY: false,
  loop: true,
  name: 'handsup',
  time: 0,
};

describe('foot-sync AnimationID on a rig', () => {
  describe('negative cases', () => {
    it('does nothing without a library store (flag off): no request, no report, pose-driven clip', async () => {
      const h = setup({ withStore: false });

      h.rig.setAnimationId(ID.danceLoop, 0);
      h.rig.setAnimationId(ID.carryCrry, 10);
      await settle();

      expect(h.rig.apply(IDLE, 20, 0.016).source).toBe('locomotion');
      expect(h.rig.poseAnimationState()).toEqual({ animationId: 0, id: 'none', special: 'none' });
      expect(h.loadAnimations).not.toHaveBeenCalled();
      expect(h.warn).not.toHaveBeenCalled();
    });

    it.each([0, -1, 1.5, Number.NaN, 1813, 65_535])('id %s plays nothing and requests nothing', async (id) => {
      const h = setup();

      h.rig.setAnimationId(id, 0);
      await settle();

      expect(h.rig.apply(IDLE, 10, 0.016).source).toBe('locomotion');
      expect(h.loadAnimations).not.toHaveBeenCalled();
      expect(h.warn).not.toHaveBeenCalled();
    });

    it.each([ID.idleStance, ID.handsup, 1130, 1195])(
      'PED-library id %i stays pose-driven (no fetch, no clip)',
      async (id) => {
        const h = setup();

        h.rig.setAnimationId(id, 0);
        await settle();

        expect(h.rig.apply(IDLE, 10, 0.016).source).toBe('locomotion');
        expect(h.rig.poseAnimationState().id).toBe('ignored');
        expect(h.loadAnimations).not.toHaveBeenCalled();
      },
    );

    it('a denied library (PAULNMAC:PISS_LOOP, STRIP) is silent, never fetched and plays nothing', async () => {
      const h = setup();

      h.rig.setAnimationId(ID.pissLoop, 0);
      h.rig.setAnimationId(ID.stripCash, 5);
      await settle();

      expect(h.rig.apply(IDLE, 10, 0.016).source).toBe('locomotion');
      expect(h.rig.poseAnimationState().id).toBe('unsupported');
      expect(h.loadAnimations).not.toHaveBeenCalled();
      expect(h.warn).not.toHaveBeenCalled();
    });

    it('an off-list library (FAT) is reported once as not enabled and never fetched', async () => {
      const h = setup();

      h.rig.setAnimationId(ID.fatIdle, 0);
      h.rig.setAnimationId(0, 1);
      h.rig.setAnimationId(ID.fatIdle, 2);
      await settle();

      expect(h.loadAnimations).not.toHaveBeenCalled();
      expect(h.warn.mock.calls).toEqual([
        ['ApplyAnimation: library "fat" is not enabled by the animation library policy'],
      ]);
    });

    it('an RPC 86 script keeps priority over the id clip, which resumes after RPC 87', async () => {
      const h = setup();
      h.rig.setAnimationId(ID.danceLoop, 0);
      await settle();
      expect(h.rig.apply(IDLE, 10, 0.016)).toMatchObject({ clip: 'dancing:dance_loop', source: 'animation' });

      expect(h.rig.applyScripted(SCRIPT, 20)).toBe(true);
      expect(h.rig.apply(IDLE, 30, 0.016)).toMatchObject({ clip: 'handsup', source: 'scripted' });

      h.rig.clearScripted();
      expect(h.rig.apply(IDLE, 40, 0.016)).toMatchObject({ clip: 'dancing:dance_loop', source: 'animation' });
    });

    it('returning to id 0 ends it', async () => {
      const h = setup();
      h.rig.setAnimationId(ID.danceLoop, 0);
      await settle();
      expect(h.rig.apply(IDLE, 10, 0.016).source).toBe('animation');

      h.rig.setAnimationId(0, 20);

      expect(h.rig.apply(IDLE, 30, 0.016).source).toBe('locomotion');
      expect(h.rig.poseAnimationState()).toEqual({ animationId: 0, id: 'none', special: 'none' });
    });

    it('a vehicle seat and a death end it, and the same id re-applies once the ped is on foot / alive again', async () => {
      const h = setup();
      h.rig.setAnimationId(ID.danceLoop, 0);
      await settle();
      expect(h.rig.apply(IDLE, 10, 0.016).source).toBe('animation');

      expect(h.rig.apply({ ...IDLE, seated: 'driver' }, 20, 0.016).source).toBe('seated');
      expect(h.rig.apply(IDLE, 30, 0.016).source).toBe('locomotion'); // out of the seat: nothing resurrects
      h.rig.setAnimationId(ID.danceLoop, 40); // the next foot sync still carries the id
      expect(h.rig.apply(IDLE, 50, 0.016).source).toBe('animation');

      h.rig.apply({ ...IDLE, dead: true }, 60, 0.016);
      expect(h.rig.apply(IDLE, 70, 0.016).source).toBe('locomotion');
      h.rig.setAnimationId(ID.danceLoop, 80);
      expect(h.rig.apply(IDLE, 90, 0.016).source).toBe('animation');
    });

    it('an id replaced or cleared while its library loads never plays when the library arrives', async () => {
      const h = setup({ hold: ['dancing.ifp'] });
      h.rig.setAnimationId(ID.danceLoop, 0);
      expect(h.rig.poseAnimationState().id).toBe('pending');
      expect(h.rig.apply(IDLE, 10, 0.016).source).toBe('locomotion');

      h.rig.setAnimationId(0, 20);
      await h.release('dancing.ifp');

      expect(h.rig.apply(IDLE, 30, 0.016).source).toBe('locomotion');
      expect(h.store.statusOf('dancing')).toBe('ready');
    });

    it('a load failure drops the id state once (reported once) and repeated foot syncs do not refetch', async () => {
      const h = setup({ hold: ['dancing.ifp'] });
      h.rig.setAnimationId(ID.danceLoop, 0);
      h.fail('dancing.ifp');
      await settle();

      for (let frame = 0; frame < 5; frame += 1) {
        h.rig.setAnimationId(ID.danceLoop, 10 + frame);
        expect(h.rig.apply(IDLE, 10 + frame, 0.016).source).toBe('locomotion');
      }

      expect(h.rig.poseAnimationState().id).toBe('unsupported');
      expect(h.loadAnimations).toHaveBeenCalledTimes(1);
      expect(h.warn.mock.calls).toEqual([['ApplyAnimation: library "dancing" failed to load']]);
    });

    it('an id whose clip the loaded library lacks is reported once and plays nothing', async () => {
      const h = setup();
      await h.store.request('CARRY');

      h.rig.setAnimationId(260, 0); // CARRY:liftup, not in the fake bank
      h.rig.setAnimationId(0, 1);
      h.rig.setAnimationId(260, 2);

      expect(h.rig.apply(IDLE, 10, 0.016).source).toBe('locomotion');
      expect(h.warn.mock.calls).toEqual([['ApplyAnimation: unknown clip "liftup" in library "carry"']]);
    });
  });

  describe('positive cases', () => {
    it('plays a non-PED id clip looping, through the store, and asks the library once for repeated syncs', async () => {
      const h = setup({ hold: ['carry.ifp'] });

      h.rig.setAnimationId(ID.carryCrry, 100);
      h.rig.setAnimationId(ID.carryCrry, 116);
      expect(h.rig.apply(IDLE, 120, 0.016).source).toBe('locomotion'); // loading
      await h.release('carry.ifp');

      expect(h.rig.apply(IDLE, 200, 0.016)).toMatchObject({
        clip: 'carry:crry_prtial',
        loop: true,
        source: 'animation',
      });
      expect(h.rig.apply(IDLE, 999_999, 0.016)).toMatchObject({ clip: 'carry:crry_prtial', source: 'animation' }); // no end
      expect(h.loadAnimations).toHaveBeenCalledTimes(1);
      expect(h.rig.poseAnimationState()).toEqual({ animationId: ID.carryCrry, id: 'playing', special: 'none' });
    });

    it('a changed id switches the clip', async () => {
      const h = setup();
      h.rig.setAnimationId(ID.danceLoop, 0);
      await settle();
      h.rig.setAnimationId(ID.carryCrry, 10);
      await settle();

      expect(h.rig.apply(IDLE, 20, 0.016)).toMatchObject({ clip: 'carry:crry_prtial', source: 'animation' });
    });
  });
});

describe('special actions with library clips on a rig', () => {
  describe('negative cases', () => {
    it('without a store the library special actions stay on the marker cube (flag off)', () => {
      const h = setup({ withStore: false });

      expect(h.rig.apply({ ...IDLE, specialAction: 25 }, 0, 0.016).source).toBe('locomotion');
      expect(h.rig.supportsSpecialAction(25)).toBe(false);
      expect(h.rig.libraryActionReady()).toBe(false);
    });

    it.each([5, 6, 7, 8, 24, 2, 9, 99])(
      'special action %i is unmapped: nothing requested, no clip, no report',
      async (action) => {
        const h = setup();

        expect(libraryClipOfSpecialAction(action)).toBeNull();
        expect(h.rig.apply({ ...IDLE, specialAction: action }, 0, 0.016).source).toBe('locomotion');
        await settle();

        expect(h.rig.supportsSpecialAction(action)).toBe(false);
        expect(h.loadAnimations).not.toHaveBeenCalled();
        expect(h.warn).not.toHaveBeenCalled();
      },
    );

    it('PISSING (68) maps to PAULNMAC:piss_loop but the policy keeps it denied: silent, no fetch, no clip', async () => {
      const h = setup();

      expect(libraryClipOfSpecialAction(68)).toEqual({ clip: 'piss_loop', lib: 'paulnmac' });
      expect(h.rig.apply({ ...IDLE, specialAction: 68 }, 0, 0.016).source).toBe('locomotion');
      await settle();

      expect(h.rig.supportsSpecialAction(68)).toBe(false);
      expect(h.loadAnimations).not.toHaveBeenCalled();
      expect(h.warn).not.toHaveBeenCalled();
      expect(h.rig.poseAnimationState().special).toBe('unsupported');
    });

    it('the ped.ifp specials (handsup 10) keep their PED route and never touch the store', async () => {
      const h = setup();

      expect(h.rig.apply({ ...IDLE, specialAction: 10 }, 0, 0.016)).toMatchObject({
        clip: 'handsup',
        source: 'special',
      });
      await settle();
      expect(h.loadAnimations).not.toHaveBeenCalled();
    });

    it('the id clip outranks the special-action clip, and an RPC 86 script outranks both', async () => {
      const h = setup();
      await h.store.request('DANCING');
      h.rig.setAnimationId(ID.danceLoop, 0);
      await settle();

      expect(h.rig.apply({ ...IDLE, specialAction: 25 }, 10, 0.016)).toMatchObject({ clip: 'dancing:dance_loop' });
      await settle();
      h.rig.applyScripted(SCRIPT, 20);
      expect(h.rig.apply({ ...IDLE, specialAction: 25 }, 30, 0.016)).toMatchObject({
        clip: 'handsup',
        source: 'scripted',
      });
    });

    it('ending the special action (back to 0) ends the clip', async () => {
      const h = setup();
      h.rig.apply({ ...IDLE, specialAction: 25 }, 0, 0.016);
      await settle();
      expect(h.rig.apply({ ...IDLE, specialAction: 25 }, 10, 0.016).source).toBe('special');

      expect(h.rig.apply(IDLE, 20, 0.016).source).toBe('locomotion');
      expect(h.rig.libraryActionReady()).toBe(false);
    });
  });

  describe('positive cases', () => {
    it.each([
      [25, 'carry:crry_prtial'],
      [21, 'gangs:smkcig_prtl'],
      [20, 'bar:dnk_stndm_loop'],
      [22, 'bar:dnk_stndm_loop'],
      [23, 'bar:dnk_stndm_loop'],
    ])('special action %i plays %s once its library is loaded and stops the marker cube', async (action, clip) => {
      const h = setup();
      const pose = { ...IDLE, specialAction: action };

      expect(h.rig.apply(pose, 0, 0.016).source).toBe('locomotion'); // library not loaded yet
      expect(h.rig.supportsSpecialAction(action)).toBe(false);
      await settle();

      expect(h.rig.apply(pose, 100, 0.016)).toMatchObject({ clip, loop: true, source: 'special' });
      expect(h.rig.supportsSpecialAction(action)).toBe(true);
      expect(h.rig.libraryActionReady()).toBe(true);
      expect(h.rig.poseAnimationState().special).toBe('playing');
    });
  });
});

describe('RemotePlayerEntity with foot-sync animation ids', () => {
  function entityWith(h: ReturnType<typeof setup>): RemotePlayerEntity {
    const entity = new RemotePlayerEntity('remote', null);
    entity.attach(new Group(), h.rig);

    return entity;
  }

  const markerOf = (entity: RemotePlayerEntity): Mesh => (entity as unknown as { specialMarker: Mesh }).specialMarker;

  describe('negative cases', () => {
    it('plays nothing for a foot sync with PED, zero or denied ids, and nothing without a store', async () => {
      const off = setup({ withStore: false });
      const entityOff = entityWith(off);
      entityOff.applyFoot(foot({ AnimationID: ID.danceLoop }), 100);
      entityOff.update(200);
      expect(off.rig.decisionOf()?.source).toBe('locomotion');

      const on = setup();
      const entity = entityWith(on);
      for (const id of [0, ID.idleStance, ID.pissLoop]) {
        entity.applyFoot(foot({ AnimationID: id }), 100);
        entity.update(200);
        await settle();
        expect(on.rig.decisionOf()?.source).toBe('locomotion');
      }
      expect(on.loadAnimations).not.toHaveBeenCalled();
      expect(on.warn).not.toHaveBeenCalled();
    });

    it('boarding a vehicle and dying end the animation; foot sync again brings it back', async () => {
      const h = setup();
      const entity = entityWith(h);
      entity.applyFoot(foot({ AnimationID: ID.danceLoop }), 100);
      await settle();
      entity.update(200);
      expect(h.rig.decisionOf()?.source).toBe('animation');

      entity.applyDeath(300);
      entity.update(310);
      expect(h.rig.decisionOf()?.source).not.toBe('animation');

      entity.applyFoot(foot({ AnimationID: ID.danceLoop }), 400); // respawn sync, same id
      entity.update(410);
      expect(h.rig.decisionOf()?.source).toBe('animation');
    });

    it('an owner script (RPC 86) already playing is not replaced by the id clip', async () => {
      const h = setup();
      const entity = entityWith(h);
      entity.applyScriptedAnimation(SCRIPT, 50);
      entity.applyFoot(foot({ AnimationID: ID.danceLoop }), 100);
      await settle();
      entity.update(200);

      expect(h.rig.decisionOf()).toMatchObject({ clip: 'handsup', source: 'scripted' });
      entity.clearScriptedAnimation();
      entity.update(300);
      expect(h.rig.decisionOf()).toMatchObject({ clip: 'dancing:dance_loop', source: 'animation' });
    });
  });

  describe('positive cases', () => {
    it('foot sync animation id plays on the rig and survives a skin change (new rig)', async () => {
      const first = setup();
      const entity = entityWith(first);
      entity.applyFoot(foot({ AnimationID: ID.danceLoop }), 100);
      await settle();
      entity.update(200);
      expect(first.rig.decisionOf()?.source).toBe('animation');

      const second = setup();
      second.store.request('DANCING').catch(() => undefined);
      await settle();
      entity.attach(new Group(), second.rig);
      entity.update(300);

      expect(second.rig.decisionOf()).toMatchObject({ clip: 'dancing:dance_loop', source: 'animation' });
    });

    it('a library special action replaces the marker cube once the clip plays', async () => {
      const h = setup();
      const entity = entityWith(h);

      entity.applyFoot(foot({ SpecialAction: 25 }), 100);
      expect(markerOf(entity).visible).toBe(true); // the cube stands in while the library loads
      entity.update(110);
      await settle();
      entity.update(200);

      expect(h.rig.decisionOf()).toMatchObject({ clip: 'carry:crry_prtial', source: 'special' });
      expect(markerOf(entity).visible).toBe(false);

      entity.applyFoot(foot({ SpecialAction: 0 }), 300);
      entity.update(310);
      expect(markerOf(entity).visible).toBe(false);
    });

    it('dances (5) and cuffed (24) keep the marker cube', () => {
      const h = setup();
      const entity = entityWith(h);

      for (const action of [5, 24]) {
        entity.applyFoot(foot({ SpecialAction: action }), 100);
        entity.update(200);
        expect(markerOf(entity).visible).toBe(true);
      }
    });
  });
});

describe('animationLibrariesSnapshot pose counts', () => {
  describe('negative cases', () => {
    it('are all zero without a store and carry no ids or names', () => {
      const snapshot = animationLibrariesSnapshot(
        undefined,
        [],
        [{ animationId: 405, id: 'playing', special: 'none' }],
      );

      expect(snapshot.poseAnimations.rigsWithAnimationId).toBe(0);
      expect(JSON.stringify(snapshot.poseAnimations)).not.toMatch(/405|dance/);
    });
  });

  describe('positive cases', () => {
    it('counts rigs per channel state', () => {
      const store = createAnimationLibraryStore({
        hasLibrary: () => true,
        loadAnimations: () => Promise.resolve(new Map()),
      });
      const { poseAnimations } = animationLibrariesSnapshot(
        store,
        [],
        [
          { animationId: 405, id: 'playing', special: 'none' },
          { animationId: 259, id: 'pending', special: 'playing' },
          { animationId: 1189, id: 'ignored', special: 'unsupported' },
          { animationId: 0, id: 'none', special: 'none' },
        ],
      );

      expect(poseAnimations.rigsWithAnimationId).toBe(3);
      expect(poseAnimations.animationId).toEqual({ ignored: 1, none: 1, pending: 1, playing: 1, unsupported: 0 });
      expect(poseAnimations.special).toEqual({ ignored: 0, none: 2, pending: 0, playing: 1, unsupported: 1 });
    });
  });
});

describe('slice 3.1: the flag-on data plane', () => {
  // The host builds the store and passes it to every rig only while the flag is on; these proofs
  // pin the shipped flag state so reverting it fails here instead of silently un-proving the route.
  function flagOnEntity(h: ReturnType<typeof setup>): RemotePlayerEntity {
    expect(ANIMATION_LIBRARIES_ENABLED).toBe(true);
    const entity = new RemotePlayerEntity('remote', null);
    entity.attach(new Group(), h.rig);

    return entity;
  }

  describe('negative cases', () => {
    it('a PED-library foot-sync AnimationID still stays pose-driven (no fetch, no clip)', async () => {
      const h = setup();
      const entity = flagOnEntity(h);

      entity.applyFoot(foot({ AnimationID: ID.idleStance }), 100);
      entity.update(200);
      await settle();

      expect(h.rig.decisionOf()?.source).toBe('locomotion');
      expect(h.rig.poseAnimationState().id).toBe('ignored');
      expect(h.loadAnimations).not.toHaveBeenCalled();
    });
  });

  describe('positive cases', () => {
    it('a non-PED foot-sync AnimationID resolves to a library clip and applies to the rig', async () => {
      const h = setup({ hold: ['dancing.ifp'] });
      const entity = flagOnEntity(h);

      entity.applyFoot(foot({ AnimationID: ID.danceLoop }), 100);
      entity.update(110);
      expect(h.rig.decisionOf()?.source).toBe('locomotion'); // the clip is pending while dancing.ifp loads

      await h.release('dancing.ifp');
      entity.update(200);

      expect(h.rig.decisionOf()).toMatchObject({ clip: 'dancing:dance_loop', source: 'animation' });
      expect(h.rig.poseAnimationState()).toEqual({ animationId: ID.danceLoop, id: 'playing', special: 'none' });
    });

    it('a special action (carry 25) from a foot sync plays its library clip once the store is ready', async () => {
      const h = setup({ hold: ['carry.ifp'] });
      const entity = flagOnEntity(h);

      entity.applyFoot(foot({ SpecialAction: 25 }), 100);
      entity.update(110);
      expect(h.rig.decisionOf()?.source).toBe('locomotion'); // carry.ifp still loading

      await h.release('carry.ifp');
      entity.update(200);

      expect(h.rig.decisionOf()).toMatchObject({ clip: 'carry:crry_prtial', source: 'special' });
      expect(h.rig.libraryActionReady()).toBe(true);
    });
  });
});
