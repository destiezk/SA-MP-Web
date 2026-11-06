import { AnimationClip, Bone, Group, QuaternionKeyframeTrack, VectorKeyframeTrack } from 'three';
import { describe, expect, it } from 'vitest';

import type { Config } from '../interfaces/config.interface';
import type { WeaponAnimationInput } from '../weapons/weapon-animation';

import { Velocity } from '../ecs/components';
import { loadWeaponIndex, lookupWeapon } from '../weapons/weapon-info';
import { AnimationController } from './animation-controller';
import { CharacterAnimationSystem } from './character-animation.system';

const EID = 71;
function setup(): {
  arm: Bone;
  controller: AnimationController;
  input: WeaponAnimationInput;
  leg: Bone;
  player: Group;
  system: CharacterAnimationSystem;
} {
  const arm = new Bone(),
    leg = new Bone(),
    model = new Group(),
    player = new Group(),
    root = new Bone();
  root.name = 'Normal';
  arm.name = 'R UpperArm';
  leg.name = 'L Thigh';
  arm.userData.hanimId = 22;
  leg.userData.hanimId = 41;
  player.add(model);
  model.add(root);
  root.add(arm, leg);
  const base = ['idle_stance', 'walk_civi', 'run_civi', 'jump_launch', 'jump_glide', 'jump_land', 'car_sit'].map(
    (name) =>
      [
        name,
        new AnimationClip(name, 1, [
          new VectorKeyframeTrack('L Thigh.position', [0, 1], [0, 0, 0, 0, 2, 0]),
          new QuaternionKeyframeTrack('R UpperArm.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
        ]),
      ] as const,
  );
  const fire = new AnimationClip('colt45_fire', 1, [
    new QuaternionKeyframeTrack('R UpperArm.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 1, 0]),
  ]);
  const controller = new AnimationController(
    player,
    new Map([...base, ['colt45_fire', fire]]),
    new Map([
      [arm.name, arm],
      [leg.name, leg],
      [root.name, root],
    ]),
    root.name,
  );
  const system = new CharacterAnimationSystem(controller, EID, player, {
    gameState: 'play',
    movement: { runSpeed: 6, walkSpeed: 2 },
  } as Config);
  Velocity.x[EID] = 0;
  Velocity.y[EID] = 2;
  Velocity.z[EID] = 0;
  Velocity.grounded[EID] = 1;
  const input: WeaponAnimationInput = {
    acceptedShotSequence: 0,
    aiming: true,
    enabled: true,
    facing: 1.2,
    info: lookupWeapon(loadWeaponIndex(null), 'PISTOL'),
    lastAcceptedShotMs: null,
    nowMs: 1000,
    reloadDurationMs: 1000,
    reloading: false,
    reloadRemainingMs: 0,
    weaponName: 'PISTOL',
  };
  system.setWeapon(() => input);

  return { arm, controller, input, leg, player, system };
}

describe('CharacterAnimationSystem weapon presentation priority', () => {
  describe('negative cases', () => {
    it('keeps scripted bike/car animation above weapon layers and consumes their accepted-shot edge', () => {
      const { controller, input, system } = setup();
      system.setScripted('car_sit');
      input.acceptedShotSequence = 1;
      input.lastAcceptedShotMs = input.nowMs;
      system.update(0.1);
      expect(system.weaponSnapshot().mode).toBe('idle');
      expect(controller.upperBodySnapshot()).toBeNull();
      expect(controller.snapshot()?.clip).toBe('car_sit');
      system.setScripted(null);
      system.update(0.1);
      expect(system.weaponSnapshot().mode).toBe('aim');
    });

    it('keeps swimming above weapon presentation and clears disabled/holstered layers', () => {
      const { controller, input, system } = setup();
      system.update(0.1);
      expect(controller.upperBodySnapshot()?.clip).toBe('colt45_fire');
      system.setSwimming(() => ({
        active: true,
        breathFraction: 1,
        breathSeconds: 20,
        clip: 'swim_tread',
        pitch: 0,
        state: 'tread',
        submerged: false,
        waterHeight: 0,
      }));
      system.update(0.1);
      expect(controller.upperBodySnapshot()).toBeNull();
      system.setSwimming(() => null);
      input.enabled = false;
      system.update(0.1);
      expect(system.weaponSnapshot().mode).toBe('idle');
      system.setWeapon(null);
      system.update(0.1);
      expect(controller.upperBodySnapshot()).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('keeps leg locomotion advancing beneath native aim while facing the actual aim yaw', () => {
      const { arm, controller, leg, player, system } = setup();
      system.update(0.1);
      const before = leg.position.y;
      expect(system.weaponSnapshot()).toMatchObject({ clip: 'colt45_fire', loaded: true, mode: 'aim' });
      expect(arm.quaternion.z).not.toBe(0);
      system.update(0.1);
      expect(leg.position.y).toBeGreaterThan(before);
      expect(controller.snapshot()?.clip).toBe('walk_civi');
      expect(player.rotation.z).toBeCloseTo(1.2);
    });
  });
});
