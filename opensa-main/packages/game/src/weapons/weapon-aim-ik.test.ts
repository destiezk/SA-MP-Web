import type { Matrix4 } from 'three';

import { AnimationClip, Bone, Group, Quaternion, QuaternionKeyframeTrack, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { AnimationController } from '../character/animation-controller';
import { WEAPON_AIM_LIMITS, WeaponAimIK } from './weapon-aim-ik';

function barrel(hand: Bone): Vector3 {
  return new Vector3(1, 0, 0).applyQuaternion(hand.getWorldQuaternion(new Quaternion())).normalize();
}

function direction(root: Group, yaw: number, pitch: number): Vector3 {
  return new Vector3(
    -Math.sin(yaw) * Math.cos(pitch),
    Math.cos(yaw) * Math.cos(pitch),
    Math.sin(pitch),
  ).applyQuaternion(root.getWorldQuaternion(new Quaternion()));
}

function fixture(): {
  bones: Map<string, Bone>;
  fore: Bone;
  hand: Bone;
  ik: WeaponAimIK;
  left: Bone;
  leftHand: Bone;
  leg: Bone;
  pelvis: Bone;
  right: Bone;
  root: Group;
  scene: Group;
  torso: Bone;
} {
  const scene = new Group();
  scene.rotation.x = -Math.PI / 2;
  const root = new Group();
  root.rotation.z = 0.7;
  scene.add(root);
  const bones = new Map<string, Bone>();
  const add = (id: number, parent: Bone | Group, x = 0, y = 0, z = 0): Bone => {
    const bone = new Bone();
    bone.name = `native-${id}`;
    bone.userData.hanimId = id;
    bone.position.set(x, y, z);
    parent.add(bone);
    bones.set(bone.name, bone);

    return bone;
  };
  const pelvis = add(1, root);
  const spine = add(2, pelvis, 0, 0, 0.2);
  const torso = add(3, spine, 0, 0, 0.3);
  torso.rotation.y = 0.04;
  const right = add(22, torso, 0.2, 0, 0.2);
  const fore = add(23, right, 0.25);
  const hand = add(24, fore, 0.2);
  right.rotation.z = 1.1;
  fore.rotation.z = 0.25;
  const left = add(32, torso, -0.2, 0, 0.2);
  const leftFore = add(33, left, -0.25);
  const leftHand = add(34, leftFore, -0.2);
  left.rotation.z = 1.9;
  leftFore.rotation.z = -0.2;
  const leg = add(41, pelvis, 0.1, 0, -0.2);
  leg.rotation.x = 0.3;
  scene.updateMatrixWorld(true);

  return {
    bones,
    fore,
    hand,
    ik: new WeaponAimIK(root, bones),
    left,
    leftHand,
    leg,
    pelvis,
    right,
    root,
    scene,
    torso,
  };
}

function relative(from: Bone, to: Bone): Matrix4 {
  from.updateWorldMatrix(true, true);

  return from.matrixWorld.clone().invert().multiply(to.matrixWorld);
}

describe('WeaponAimIK', () => {
  describe('negative cases', () => {
    it('rejects malformed aim data and restores the authored pose on disable, reload and holster', () => {
      const { ik, right, root } = fixture();
      const original = right.quaternion.clone();
      const target = direction(root, 0.2, 0.3);
      for (const input of [
        { direction: target, enabled: false, flags: 3 },
        { direction: target, enabled: true, flags: -1 },
        { direction: target, enabled: true, flags: 0x100000000 },
        { direction: target, enabled: true, flags: NaN },
        { direction: new Vector3(), enabled: true, flags: 3 },
        { direction: new Vector3(Infinity, 1, 0), enabled: true, flags: 3 },
        { direction: target, enabled: true, flags: 3, mode: 'reload' as const },
        { direction: target, enabled: true, flags: 3, mode: 'missing' as const },
        null,
      ]) {
        ik.apply({ direction: target, enabled: true, flags: 3 });
        expect(ik.apply(input).applied).toBe(false);
        expect(right.quaternion.angleTo(original)).toBeLessThan(1e-7);
      }
    });

    it('does not mutate missing, stale or incomplete arm hierarchies', () => {
      const { bones, fore, hand, right, root } = fixture();
      const base = right.quaternion.clone();
      fore.remove(hand);
      const ik = new WeaponAimIK(root, bones);
      expect(ik.apply({ direction: direction(root, 0, 0.4), enabled: true, flags: 3 }).applied).toBe(false);
      expect(right.quaternion.angleTo(base)).toBeLessThan(1e-7);
      const stale = new WeaponAimIK(new Group(), bones);
      expect(stale.apply({ direction: new Vector3(0, 1, 0), enabled: true, flags: 3 }).applied).toBe(false);
    });

    it('does not fall back to whole-body rotation when the rifle torso is missing', () => {
      const { bones, root } = fixture();
      bones.delete('native-3');
      const ik = new WeaponAimIK(root, bones);
      const original = root.quaternion.clone();
      expect(ik.apply({ direction: direction(root, 0, 0.4), enabled: true, flags: 1 }).applied).toBe(false);
      expect(root.quaternion.equals(original)).toBe(true);
    });
  });

  describe('positive cases', () => {
    it('uses the native torso branch while ducking and preserves both authored pistol-arm poses', () => {
      const { hand, ik, left, pelvis, right, root } = fixture();
      const originalRight = right.quaternion.clone();
      const originalLeft = left.quaternion.clone();
      const originalPelvis = pelvis.quaternion.clone();
      const target = direction(root, 0.1, -0.3);
      expect(ik.apply({ crouching: true, direction: target, enabled: true, flags: 0x2802 })).toMatchObject({
        applied: true,
        branch: 'torso',
        leftApplied: false,
      });
      expect(barrel(hand).dot(target)).toBeCloseTo(1, 10);
      expect(right.quaternion.equals(originalRight)).toBe(true);
      expect(left.quaternion.equals(originalLeft)).toBe(true);
      expect(pelvis.quaternion.equals(originalPelvis)).toBe(true);
      expect(ik.apply({ crouching: false, direction: target, enabled: true, flags: 0x2802 })).toMatchObject({
        branch: 'arm',
        leftApplied: true,
      });
    });

    it('allows native rifle and minigun free aim without the CANAIM lock-on flag', () => {
      const { hand, ik, root } = fixture();
      const target = direction(root, 0.2, 0.3);
      // Original weapon.dat COUNTRYRIFLE, SNIPERRIFLE and MINIGUN respectively.
      for (const flags of [0xa008, 0xa014, 0x238, 0]) {
        expect(flags & 1).toBe(0);
        expect(ik.apply({ direction: target, enabled: true, flags })).toMatchObject({
          applied: true,
          branch: 'torso',
        });
        expect(barrel(hand).dot(target)).toBeCloseTo(1, 10);
      }
      expect(ik.apply({ direction: target, enabled: true, flags: 2 }).branch).toBe('arm');
    });

    it('aligns the actual native +X barrel to world camera/network aim under scene and player rotations', () => {
      const { hand, ik, root } = fixture();
      for (const pitch of [-0.5, 0, 0.5]) {
        for (const yaw of [-0.4, 0, 0.4]) {
          const target = direction(root, yaw, pitch);
          const state = ik.apply({ direction: target, enabled: true, flags: 3 });
          expect(state).toMatchObject({ applied: true, branch: 'arm', leftApplied: false, limited: false });
          expect(barrel(hand).dot(target)).toBeCloseTo(1, 10);
          expect(state.pitch).toBeCloseTo(pitch);
          expect(state.yaw).toBeCloseTo(yaw);
        }
      }
    });

    it('bounds out-of-envelope requests using the source executable torso limits', () => {
      const { hand, ik, root } = fixture();
      for (const [yaw, pitch] of [
        [2, 1.3],
        [-2, -1.3],
      ]) {
        const state = ik.apply({ direction: direction(root, yaw, pitch), enabled: true, flags: 1 });
        expect(state.limited).toBe(true);
        const wantedYaw = yaw > 0 ? WEAPON_AIM_LIMITS.maxYaw : WEAPON_AIM_LIMITS.minYaw;
        const wantedPitch = pitch > 0 ? WEAPON_AIM_LIMITS.maxPitch : WEAPON_AIM_LIMITS.minPitch;
        expect(state.yaw).toBe(wantedYaw);
        expect(state.pitch).toBe(wantedPitch);
        expect(barrel(hand).dot(direction(root, wantedYaw, wantedPitch))).toBeCloseTo(1, 10);
      }
    });

    it('uses the rifle common torso to preserve the full authored support-hand transform', () => {
      const { bones, hand, ik, leftHand, leg, pelvis, right, root, torso } = fixture();
      const grip = relative(hand, leftHand);
      const unchanged = [root, pelvis, leg, right].map((bone) => bone.quaternion.clone());
      const translations = [...bones.values()].map((bone) => bone.position.clone());
      const target = direction(root, 0.4, -0.45);
      const originalTorso = torso.quaternion.clone();
      expect(ik.apply({ direction: target, enabled: true, flags: 1 }).branch).toBe('torso');
      expect(barrel(hand).dot(target)).toBeCloseTo(1, 10);
      relative(hand, leftHand).elements.forEach((value, i) => expect(value).toBeCloseTo(grip.elements[i], 10));
      [root, pelvis, leg, right].forEach((bone, i) => expect(bone.quaternion.angleTo(unchanged[i])).toBeLessThan(1e-7));
      [...bones.values()].forEach((bone, i) => expect(bone.position.equals(translations[i])).toBe(true));
      ik.dispose();
      expect(torso.quaternion.angleTo(originalTorso)).toBeLessThan(1e-7);
    });

    it('corrects both arms only for the native twin-pistol flag', () => {
      const { hand, ik, left, leftHand, root } = fixture();
      const originalLeft = left.quaternion.clone();
      const target = direction(root, -0.3, 0.4);
      expect(ik.apply({ direction: target, enabled: true, flags: 0x803 }).leftApplied).toBe(true);
      expect(barrel(hand).dot(target)).toBeCloseTo(1, 10);
      expect(barrel(leftHand).dot(target)).toBeCloseTo(1, 10);
      ik.apply({ direction: target, enabled: true, flags: 3 });
      expect(left.quaternion.angleTo(originalLeft)).toBeLessThan(1e-7);
    });

    it('does not accumulate correction over repeated fire frames or overwrite a later authored pose', () => {
      const { bones, hand, ik, right, root } = fixture();
      const clip = new AnimationClip('fire', 1, [
        new QuaternionKeyframeTrack(right.name + '.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
      ]);
      const animation = new AnimationController(root, new Map([['fire', clip]]), bones);
      animation.play('fire', 0);
      const target = direction(root, 0.2, 0.4);
      let reference: null | Quaternion = null;
      for (let frame = 0; frame < 600; frame += 1) {
        ik.restore();
        animation.update(1 / 60);
        ik.apply({ direction: target, enabled: true, flags: 3, mode: 'fire' });
        reference ??= right.quaternion.clone();
        expect(right.quaternion.angleTo(reference)).toBeLessThan(1e-7);
        expect(barrel(hand).dot(target)).toBeCloseTo(1, 10);
      }
      ik.restore();
      animation.update(1 / 60);
      expect(right.quaternion.angleTo(new Quaternion())).toBeLessThan(1e-7);
      right.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), 0.4);
      const authored = right.quaternion.clone();
      ik.apply({ direction: target, enabled: true, flags: 3 });
      ik.apply(null);
      expect(right.quaternion.angleTo(authored)).toBeLessThan(1e-7);
    });
  });
});
