import fs from 'node:fs';
import path from 'node:path';
import { AnimationClip, Bone, Group, Quaternion, QuaternionKeyframeTrack, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import type { Config } from '../../interfaces/config.interface';
import type { HeldWeaponModel } from '../../weapons/held-weapon-presentation';

import { AnimationController } from '../../character/animation-controller';
import { CharacterAnimationSystem } from '../../character/character-animation.system';
import { Velocity } from '../../ecs/components';
import { meleeWeaponInfo, NON_FIREARM_WEAPONS } from '../../weapons/non-firearm-weapons';
import { loadWeaponIndex, lookupWeapon } from '../../weapons/weapon-info';
import { PedWeaponVisual, type PedWeaponVisualInput, weaponUsesAimIK } from './ped-weapon-visual';
import { RemotePedRig } from './remote-ped-rig';
import { encodeWeaponState, RemoteWeaponTaskState } from './remote-weapon-task-state';

const profile = lookupWeapon(loadWeaponIndex(null), 'PISTOL')!;

function barrel(hand: Bone): Vector3 {
  return new Vector3(1, 0, 0).applyQuaternion(hand.getWorldQuaternion(new Quaternion()));
}

function fixture(): {
  bones: Map<string, Bone>;
  clips: Map<string, AnimationClip>;
  controller: AnimationController;
  hand: Bone;
  ped: Group;
  upper: Bone;
  visual: PedWeaponVisual;
} {
  const world = new Group();
  world.rotation.x = -Math.PI / 2;
  const ped = new Group();
  const model = new Group();
  ped.add(model);
  world.add(ped);
  const bones = new Map<string, Bone>();
  const add = (id: number, parent: Bone | Group): Bone => {
    const bone = new Bone();
    bone.name = `native-${id}`;
    bone.userData.hanimId = id;
    parent.add(bone);
    bones.set(bone.name, bone);

    return bone;
  };
  const pelvis = add(1, model);
  const spine = add(2, pelvis);
  const torso = add(3, spine);
  const upper = add(22, torso);
  const fore = add(23, upper);
  const hand = add(24, fore);
  const track = (bone: Bone, radians: number): QuaternionKeyframeTrack => {
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), radians).toArray();

    return new QuaternionKeyframeTrack(`${bone.name}.quaternion`, [0, 1], [...q, ...q]);
  };
  const clips = new Map(
    ['idle_stance', 'gun_stand', 'car_sit', 'colt45_fire'].map((name) => [
      name,
      new AnimationClip(name, 1, [track(upper, name === 'colt45_fire' ? 0.8 : -0.3), track(hand, 0.1)]),
    ]),
  );
  const controller = new AnimationController(ped, clips, bones);
  const visual = new PedWeaponVisual(
    ped,
    world,
    (): Promise<HeldWeaponModel> => Promise.resolve({ dispose: () => undefined, object: new Group() }),
    clips,
  );

  return { bones, clips, controller, hand, ped, upper, visual };
}

function input(overrides: Partial<PedWeaponVisualInput> = {}): PedWeaponVisualInput {
  return {
    aiming: true,
    direction: new Vector3(0, 0.3, -1).normalize(),
    lastShotMs: null,
    nowMs: 1000,
    profile,
    shotSequence: 0,
    visible: true,
    weaponId: 22,
    ...overrides,
  };
}

describe('ped weapon overlays and cached native animation', () => {
  describe('negative cases', () => {
    it('restores the remote base pose before a constant mixer sample on aim release and death', () => {
      const { controller, hand, upper, visual } = fixture();
      const rig = new RemotePedRig(controller);
      rig.setBeforePose(() => visual.restore());
      const pose = { aiming: true, dead: false, enteringVehicle: false, seated: null, specialAction: 0, speed: 0 };
      for (let frame = 0; frame < 180; frame++) {
        rig.apply(pose, 1000 + frame * 16, 0.016);
        visual.update(input({ nowMs: 1000 + frame * 16 }), true);
      }
      expect(barrel(hand).dot(input().direction)).toBeCloseTo(1, 8);
      rig.apply({ ...pose, aiming: false }, 4000, 0.2);
      visual.update(input({ aiming: false, nowMs: 4000, visible: false }), true);
      expect(upper.quaternion.angleTo(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -0.3))).toBeLessThan(
        1e-7,
      );
      expect(visual.snapshot().aimIK.applied).toBe(false);
      expect(visual.snapshot().heldWeapon.status).toBe('hidden');
      rig.apply({ ...pose, dead: true }, 4200, 0.2);
      visual.update(input({ aiming: false, nowMs: 4200, visible: false }), true);
      expect(upper.quaternion.angleTo(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -0.3))).toBeLessThan(
        1e-7,
      );
      rig.dispose();
      visual.dispose();
    });
  });

  describe('positive cases', () => {
    it('samples an explicit received crouch reload without arm IK and restores the mixer when it ends', () => {
      const { clips, controller, upper, visual } = fixture();
      const nativeReloadRotation = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.45);
      clips.set(
        'colt45_crouchreload',
        new AnimationClip('colt45_crouchreload', 1, [
          new QuaternionKeyframeTrack(
            `${upper.name}.quaternion`,
            [0, 1],
            [...nativeReloadRotation.toArray(), ...nativeReloadRotation.toArray()],
          ),
        ]),
      );
      clips.set('colt45_crouchfire', clips.get('colt45_fire')!);
      clips.set('weapon_crouch', clips.get('idle_stance')!);
      controller.addClips(clips);
      const rig = new RemotePedRig(controller);
      rig.setBeforePose(() => visual.restore());
      const task = new RemoteWeaponTaskState();
      task.receiveFoot(22, 1, false);
      task.receiveAim(encodeWeaponState(16, true), 1000);
      const pose = { aiming: false, dead: false, enteringVehicle: false, seated: null, specialAction: 1, speed: 0 };
      for (let frame = 0; frame < 30; frame++) {
        const nowMs = 1000 + frame * 16;
        rig.apply(pose, nowMs, 0.016);
        visual.update(input({ aiming: false, nowMs, ...task.snapshot(nowMs, profile) }), true);
        expect(rig.decisionOf()?.source).toBe('crouch');
        expect(visual.snapshot().weaponAnimation).toMatchObject({
          clip: 'colt45_crouchreload',
          crouching: true,
          mode: 'reload',
        });
        expect(visual.snapshot().aimIK.applied).toBe(false);
        expect(upper.quaternion.clone().normalize().angleTo(nativeReloadRotation)).toBeLessThan(1e-7);
      }
      task.receiveAim(encodeWeaponState(17, false), 1500);
      rig.apply(pose, 1500, 0.2);
      visual.update(input({ aiming: false, nowMs: 1500, ...task.snapshot(1500, profile) }), true);
      expect(visual.snapshot().weaponAnimation?.mode).toBe('idle');
      expect(upper.quaternion.angleTo(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -0.3))).toBeLessThan(
        1e-7,
      );
      rig.dispose();
      visual.dispose();
    });

    it('preserves the local upper-body sampler across repeated IK frames and restores it before a scripted pose', () => {
      const { controller, hand, ped, upper, visual } = fixture();
      const config = { gameState: 'play', movement: { runSpeed: 6, walkSpeed: 2 } } as Config;
      const eid = 17;
      Velocity.x[eid] = 0;
      Velocity.y[eid] = 0;
      Velocity.z[eid] = 0;
      Velocity.grounded[eid] = 1;
      const system = new CharacterAnimationSystem(controller, eid, ped, config);
      system.setBeforePose(() => visual.restore());
      system.setWeapon(() => ({
        acceptedShotSequence: 0,
        aiming: true,
        enabled: true,
        facing: 0,
        info: profile,
        lastAcceptedShotMs: null,
        nowMs: 1000,
        reloadDurationMs: 0,
        reloading: false,
        reloadRemainingMs: 0,
        weaponName: profile.name,
      }));
      let reference: null | Quaternion = null;
      for (let frame = 0; frame < 180; frame++) {
        system.update(0.016);
        visual.update(input({ mode: system.weaponSnapshot().mode }));
        reference ??= upper.quaternion.clone();
        expect(upper.quaternion.angleTo(reference)).toBeLessThan(1e-7);
        expect(barrel(hand).dot(input().direction)).toBeCloseTo(1, 8);
      }
      system.setScripted('car_sit');
      system.update(0.2);
      visual.update(input({ mode: system.weaponSnapshot().mode, visible: false }));
      expect(upper.quaternion.angleTo(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -0.3))).toBeLessThan(
        1e-7,
      );
      expect(visual.snapshot().aimIK.applied).toBe(false);
      visual.dispose();
      controller.dispose();
    });
  });
});

const FIREARM_IDS = [22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 38];
/** Fists plus every non-firearm id: melee, thrown, USE, spray/flame/extinguisher/camera, rockets, parachute. */
const NO_AIM_IDS = [0, ...NON_FIREARM_WEAPONS.map((weapon) => weapon.id)];

describe('aim IK is gated on the INSTANT_HIT firearm class', () => {
  describe('negative cases', () => {
    it('leaves the torso untouched for fists and every non-firearm id received without a profile, aiming or firing', () => {
      expect(NO_AIM_IDS).toHaveLength(30);
      for (const weaponId of NO_AIM_IDS) {
        const { bones, visual } = fixture();
        const torso = bones.get('native-3')!;
        for (const overrides of [
          { aiming: true, mode: 'aim' as const },
          { aiming: false, mode: 'fire' as const },
        ]) {
          visual.update(input({ profile: null, weaponId, ...overrides }));
          expect(visual.snapshot().aimIK.applied, `id ${weaponId}`).toBe(false);
          expect(torso.quaternion.angleTo(new Quaternion()), `id ${weaponId}`).toBeLessThan(1e-9);
        }
        visual.dispose();
      }
    });

    it('does not tilt the torso for a local melee swing (mode fire, aim button held) with the melee profile', () => {
      for (const name of ['KNIFE', 'BASEBALLBAT', 'KATANA', 'CHAINSAW', 'BRASSKNUCKLE']) {
        const { bones, visual } = fixture();
        const torso = bones.get('native-3')!;
        visual.update(input({ aiming: true, mode: 'fire', profile: meleeWeaponInfo(name), weaponId: 4 }));
        expect(visual.snapshot().aimIK.applied, name).toBe(false);
        expect(torso.quaternion.angleTo(new Quaternion()), name).toBeLessThan(1e-9);
        visual.dispose();
      }
    });

    it('refuses every non-INSTANT_HIT fire type of a supplied profile', () => {
      for (const fireType of ['AREA_EFFECT', 'CAMERA', 'MELEE', 'PROJECTILE', 'USE']) {
        expect(weaponUsesAimIK({ ...profile, fireType }, 22), fireType).toBe(false);
      }
    });

    it('releases a previously applied firearm IK when a melee weapon is armed', () => {
      const { bones, visual } = fixture();
      const torso = bones.get('native-3')!;
      visual.update(input({ mode: 'aim' }));
      expect(visual.snapshot().aimIK.applied).toBe(true);
      visual.restore();
      visual.update(input({ mode: 'aim', profile: meleeWeaponInfo('KNIFE'), weaponId: 4 }));
      expect(visual.snapshot().aimIK.applied).toBe(false);
      expect(torso.quaternion.angleTo(new Quaternion())).toBeLessThan(1e-9);
      visual.dispose();
    });
  });

  describe('positive cases', () => {
    it('keeps the firearm IK for a profiled pistol (barrel on the aim direction) and for every firearm id without a profile', () => {
      for (const weaponId of FIREARM_IDS) {
        expect(weaponUsesAimIK(null, weaponId), `id ${weaponId}`).toBe(true);
      }
      const { hand, visual } = fixture();
      visual.update(input({ mode: 'aim' }));
      expect(visual.snapshot().aimIK.applied).toBe(true);
      expect(barrel(hand).dot(input().direction)).toBeCloseTo(1, 8);
      visual.dispose();
    });

    it('still drives the torso IK for a firearm id received without a profile in aim and fire modes', () => {
      for (const mode of ['aim', 'fire'] as const) {
        const { bones, hand, visual } = fixture();
        const torso = bones.get('native-3')!;
        visual.update(input({ mode, profile: null, weaponId: 30 }));
        expect(visual.snapshot().aimIK.applied, mode).toBe(true);
        expect(torso.quaternion.angleTo(new Quaternion()), mode).toBeGreaterThan(1e-3);
        expect(barrel(hand).dot(input().direction), mode).toBeCloseTo(1, 8);
        visual.dispose();
      }
    });

    it('splits the weapon ids exactly into the 14 firearms and the 30 non-aiming ids', () => {
      for (let id = 0; id <= 46; id++) {
        if (id >= 19 && id <= 21) continue; // rocket/bomb bookkeeping rows, never held
        expect(weaponUsesAimIK(null, id), `id ${id}`).toBe(FIREARM_IDS.includes(id));
      }
    });
  });
});

const gameData = path.resolve('..', 'GTA San Andreas', 'data', 'weapon.dat');
const gameDataAvailable = fs.existsSync(gameData);

describe.skipIf(!gameDataAvailable)('aim IK gate against the user weapon.dat rows (skipped without game data)', () => {
  describe('positive cases', () => {
    it('allows only INSTANT_HIT rows: every firearm skill row aims, every non-firearm row does not', () => {
      const index = loadWeaponIndex(fs.readFileSync(gameData, 'latin1'));
      for (const weapon of NON_FIREARM_WEAPONS) {
        const row = lookupWeapon(index, weapon.name) ?? meleeWeaponInfo(weapon.name);
        expect(row, weapon.name).not.toBeNull();
        expect(weaponUsesAimIK(row, weapon.id), weapon.name).toBe(false);
      }
      for (const [name, bySkill] of index) {
        if (NON_FIREARM_WEAPONS.some((weapon) => weapon.name === name)) continue;
        for (const row of bySkill.values())
          expect(weaponUsesAimIK(row, 22), `${name} ${row.skill}`).toBe(row.fireType === 'INSTANT_HIT');
      }
    });
  });
});
