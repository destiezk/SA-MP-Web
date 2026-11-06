import { Object3D } from 'three';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Config } from '../interfaces/config.interface';
import type { AnimationController } from './animation-controller';

import { Velocity } from '../ecs/components';
import { CharacterAnimationSystem } from './character-animation.system';
import { parachuteLink, type ParachuteSnapshot } from './parachute';
import type { WeaponAnimationInput } from '../weapons/weapon-animation';

const EID = 1;

function character(): Object3D {
  const wrapper = new Object3D();
  wrapper.add(new Object3D()); // children[0] = inner model carrying the bob

  return wrapper;
}

/** A controller that records the clips it was told to play and reports fixed clip durations. */
function fakeController(): {
  controller: AnimationController;
  durations: Map<string, number>;
  lastClip: () => string | undefined;
  lastFade: () => number | undefined;
} {
  const plays: string[] = [];
  const fades: number[] = [];
  const durations = new Map([
    ['jump_land', 0.3],
    ['jump_launch', 0.3],
  ]);
  const controller = {
    duration: (name: string): number => durations.get(name.toLowerCase()) ?? 0,
    play: (name: string, fade?: number): void => {
      plays.push(name);
      fades.push(fade ?? 0.12);
    },
    setSpeed: (): void => undefined,
    setUpperBodyPose: (): boolean => true,
    update: (): void => undefined,
  } as unknown as AnimationController;

  return {
    controller,
    durations,
    lastClip: (): string | undefined => plays[plays.length - 1],
    lastFade: (): number | undefined => fades[fades.length - 1],
  };
}

function setVelocity(x: number, y: number, z: number, grounded: boolean): void {
  Velocity.x[EID] = x;
  Velocity.y[EID] = y;
  Velocity.z[EID] = z;
  Velocity.grounded[EID] = grounded ? 1 : 0;
}

describe('CharacterAnimationSystem', () => {
  let config: Config;
  let fake: ReturnType<typeof fakeController>;
  let system: CharacterAnimationSystem;

  beforeEach(() => {
    // idleMax = 2 * 0.35 = 0.7 ; runMin = (2 + 6) / 2 = 4
    config = { gameState: 'play', movement: { runSpeed: 6, walkSpeed: 2 } } as unknown as Config;
    fake = fakeController();
    system = new CharacterAnimationSystem(fake.controller, EID, character(), config);
    setVelocity(0, 0, 0, true);
  });

  describe('negative cases', () => {
    it('freezes the pose while paused (no clip played)', () => {
      config.gameState = 'pause';
      setVelocity(0, 5, 0, true);
      system.update(0.1);
      expect(fake.lastClip()).toBeUndefined();
    });
  });

  describe('positive cases', () => {
    it('plays native crouched idle and movement while preserving scripted priority', () => {
      system.setCrouching(() => ({ active: true, eligible: true, reason: null }));
      system.update(0.1);
      expect(fake.lastClip()).toBe('weapon_crouch');
      setVelocity(0, 2, 0, true);
      system.faceTo(0);
      system.update(0.1);
      expect(fake.lastClip()).toBe('guncrouchfwd');
      system.setScripted('car_sit');
      system.update(0.1);
      expect(fake.lastClip()).toBe('car_sit');
      system.setScripted(null);
      setVelocity(0, 0, 5, false);
      system.update(0.1);
      expect(fake.lastClip()).toBe('jump_launch');
    });

    it('plays idle below the idle threshold', () => {
      setVelocity(0, 0.3, 0, true); // 0.3 < idleMax 0.7
      system.update(0.1);
      expect(fake.lastClip()).toBe('idle_stance');
    });

    it('plays walk between idle and run thresholds', () => {
      setVelocity(0, 2, 0, true); // 0.7 < 2 < 4
      system.update(0.1);
      expect(fake.lastClip()).toBe('walk_civi');
    });

    it('plays run past the run threshold', () => {
      setVelocity(0, 5, 0, true); // > runMin 4
      system.update(0.1);
      expect(fake.lastClip()).toBe('run_civi');
    });

    it('enters the launch clip when it leaves the ground rising', () => {
      setVelocity(0, 0, 5, false); // airborne, moving up
      system.update(0.1);
      expect(fake.lastClip()).toBe('jump_launch');
    });

    it('plays a scripted clip instead of locomotion, then returns on null', () => {
      setVelocity(0, 5, 0, true); // would otherwise run
      system.setScripted('car_sit', { facing: 1 });
      system.update(0.1);
      expect(fake.lastClip()).toBe('car_sit');

      system.setScripted(null);
      system.update(0.1);
      expect(fake.lastClip()).toBe('run_civi');
    });

    it('crossfades a scripted clip with its supplied fade, falling back to the default', () => {
      system.setScripted('handsup', { fade: 1 / 4.1, loop: true }); // an owner-directed RPC 86 blend
      system.update(0.1);
      expect(fake.lastClip()).toBe('handsup');
      expect(fake.lastFade()).toBeCloseTo(1 / 4.1, 5);

      system.setScripted('car_sit'); // vehicle-seat owners pass no fade
      system.update(0.1);
      expect(fake.lastClip()).toBe('car_sit');
      expect(fake.lastFade()).toBeCloseTo(0.12, 5);
    });

    it('exposes and snaps the locomotion facing', () => {
      system.faceTo(1.2);
      expect(system.getFacing()).toBeCloseTo(1.2, 5);
    });
  });

describe('CharacterAnimationSystem parachute branch', () => {
  const EID_P = 1;
  let config: Config;
  let fake: ReturnType<typeof fakeController>;
  let system: CharacterAnimationSystem;

  const snap = (overrides: Partial<ParachuteSnapshot> = {}): ParachuteSnapshot => ({
    clip: 'para_float',
    deployed: true,
    facing: 0.75,
    landing: null,
    openProgress: 1,
    phase: 'canopy',
    pitch: 0,
    sequence: 1,
    ...overrides,
  });

  let rig: Object3D;

  beforeEach(() => {
    config = { gameState: 'play', movement: { runSpeed: 6, walkSpeed: 2 } } as unknown as Config;
    fake = fakeController();
    rig = character();
    system = new CharacterAnimationSystem(fake.controller, EID_P, rig, config);
    setVelocity(0, 5, -5, false); // would otherwise run
  });

  afterEach(() => {
    parachuteLink.snapshot = null;
    parachuteLink.armed = false;
  });

  it('plays the planner clip with the native facing while a descent is live', () => {
    fake.durations.set('para_float', 1.2);
    parachuteLink.snapshot = snap();
    system.update(0.1);
    expect(fake.lastClip()).toBe('para_float');
    expect(rig.rotation.z).toBeCloseTo(0.75, 5);
  });

  it('admits PARA clips only when they resolve: the native PED fallback, then idle', () => {
    parachuteLink.snapshot = snap({ clip: 'para_open', phase: 'deploy' });
    system.update(0.1);
    expect(fake.lastClip()).toBe('idle_stance'); // no bank, no fallback: the honest idle
    fake.durations.set('fall_skydive', 1.5);
    system.update(0.1);
    expect(fake.lastClip()).toBe('fall_skydive'); // the native IFP "PED" first frame (PLCHUTE_605)
    fake.durations.set('para_open', 1);
    system.update(0.1);
    expect(fake.lastClip()).toBe('para_open');
  });

  it('publishes the armed state from the weapon provider and resumes locomotion after landing', () => {
    fake.durations.set('para_float', 1.2);
    parachuteLink.snapshot = snap();
    system.setWeapon(
      () =>
        ({
          acceptedShotSequence: 0,
          aiming: false,
          enabled: true,
          info: { animGroup: 'PARACHUTE', flags: 0, name: 'PARACHUTE' },
          lastAcceptedShotMs: null,
          nowMs: 0,
          reloadDurationMs: 0,
          reloading: false,
          reloadRemainingMs: 0,
          shotSequence: 0,
          skillType: null,
          weaponName: 'PARACHUTE',
        }) as unknown as WeaponAnimationInput,
    );
    system.update(0.1);
    expect(parachuteLink.armed).toBe(true);
    parachuteLink.snapshot = null;
    setVelocity(0, 5, 0, true); // back on the ground running
    system.update(0.1);
    expect(fake.lastClip()).toBe('run_civi'); // ordinary locomotion takes back over
  });
});
});
