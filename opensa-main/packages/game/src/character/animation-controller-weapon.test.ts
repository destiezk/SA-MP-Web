import { AnimationClip, Bone, Group, QuaternionKeyframeTrack, VectorKeyframeTrack } from 'three';
import { describe, expect, it } from 'vitest';

import { AnimationController } from './animation-controller';

function fixture(movingArm = true): {
  animation: AnimationController;
  arm: Bone;
  leg: Bone;
  root: Group;
  rootBone: Bone;
} {
  const root = new Group();
  const rootBone = new Bone();
  rootBone.name = 'RenamedRoot';
  const arm = new Bone();
  arm.name = 'R UpperArm';
  arm.userData.hanimId = 22;
  const leg = new Bone();
  leg.name = 'L Thigh';
  leg.userData.hanimId = 41;
  root.add(rootBone);
  rootBone.add(arm, leg);
  const walk = new AnimationClip('walk', 2, [
    new VectorKeyframeTrack('Normal.position', [0, 2], [0, 0, 0, 4, 0, 0]),
    new VectorKeyframeTrack('L Thigh.position', [0, 2], [0, 0, 0, 0, 4, 0]),
    new QuaternionKeyframeTrack(
      'R UpperArm.quaternion',
      [0, 2],
      movingArm ? [0, 0, 0, 1, 0.5, 0, 0, Math.sqrt(0.75)] : [0, 0, 0, 1, 0, 0, 0, 1],
    ),
  ]);
  const fire = new AnimationClip('fire', 1, [
    new QuaternionKeyframeTrack('Normal.quaternion', [0, 1], [0, 0, 0, 1, 1, 0, 0, 0]),
    new VectorKeyframeTrack('L Thigh.position', [0, 1], [0, 99, 0, 0, 99, 0]),
    new QuaternionKeyframeTrack('R UpperArm.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 1, 0]),
  ]);

  return {
    animation: new AnimationController(
      root,
      new Map([
        ['fire', fire],
        ['walk', walk],
      ]),
      new Map([
        [arm.name, arm],
        [leg.name, leg],
        [rootBone.name, rootBone],
      ]),
      rootBone.name,
    ),
    arm,
    leg,
    root,
    rootBone,
  };
}

describe('AnimationController weapon upper-body presentation', () => {
  describe('negative cases', () => {
    it('rejects missing/invalid poses and never writes source weapon root or leg tracks', () => {
      const { animation, leg, rootBone } = fixture();
      expect(animation.setUpperBodyPose('missing')).toBe(false);
      expect(animation.setUpperBodyPose('fire', NaN)).toBe(false);
      animation.play('walk', 0);
      animation.setUpperBodyPose('fire', 0.5);
      animation.update(0.5);
      expect(rootBone.position.x).toBeCloseTo(1);
      expect(rootBone.quaternion.toArray()).toEqual([0, 0, 0, 1]);
      expect(leg.position.y).toBeCloseTo(1);
    });
  });

  describe('positive cases', () => {
    it('restores a constant cached base pose on holster after repeated frozen overlay frames', () => {
      const { animation, arm } = fixture(false);
      animation.play('walk', 0);
      animation.setUpperBodyPose('fire', 0.5);
      for (let frame = 0; frame < 12; frame += 1) animation.update(1 / 60);
      expect(arm.quaternion.z).toBeCloseTo(Math.SQRT1_2);
      animation.setUpperBodyPose(null);
      animation.update(1 / 60);
      expect(arm.quaternion.toArray()).toEqual([0, 0, 0, 1]);
    });
    it('evaluates a partial pose after locomotion while preserving phase and restoring bindings on disable', () => {
      const { animation, arm, leg } = fixture();
      animation.play('walk', 0);
      animation.setUpperBodyPose('fire', 0.5);
      animation.update(0.5);
      expect(Math.abs(arm.quaternion.z)).toBeCloseTo(Math.SQRT1_2);
      animation.update(0.25);
      expect(leg.position.y).toBeCloseTo(1.5);
      expect(Math.abs(arm.quaternion.z)).toBeCloseTo(Math.SQRT1_2);
      for (let frame = 0; frame < 10; frame += 1) {
        animation.update(1 / 60);
        expect(Math.abs(arm.quaternion.z)).toBeCloseTo(Math.SQRT1_2);
      }
      animation.setUpperBodyPose(null);
      animation.update(0.25);
      expect(Math.abs(arm.quaternion.z)).toBe(0);
      expect(arm.quaternion.x).toBeGreaterThan(0);
      expect(leg.position.y).toBeCloseTo(2 + 1 / 3);
    });

    it('rebuilds only the requested partial clip when its demanded bank is replaced', () => {
      const { animation, arm, leg } = fixture();
      animation.play('walk', 0);
      animation.setUpperBodyPose('fire', 0.5);
      animation.update(0.25);
      animation.addClips(
        new Map([
          [
            'fire',
            new AnimationClip('fire', 1, [
              new QuaternionKeyframeTrack('R UpperArm.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
            ]),
          ],
        ]),
      );
      animation.setUpperBodyPose('fire', 0.5);
      animation.update(0.25);
      expect(arm.quaternion.toArray()).toEqual([0, 0, 0, 1]);
      expect(leg.position.y).toBeCloseTo(1);
    });

    it('copies partial phase to a replacement rig and disposes retired bindings', () => {
      const previous = fixture();
      const replacement = fixture();
      previous.animation.play('walk', 0);
      previous.animation.setUpperBodyPose('fire', 0.6);
      previous.animation.update(0.5);
      replacement.animation.copyStateFrom(previous.animation);
      expect(replacement.animation.upperBodySnapshot()).toEqual({ clip: 'fire', time: 0.6 });
      expect(replacement.leg.position.y).toBeCloseTo(1);
      expect(replacement.arm.quaternion.z).toBeCloseTo(previous.arm.quaternion.z);
      previous.animation.dispose();
      previous.arm.quaternion.identity();
      previous.animation.update(1);
      expect(previous.arm.quaternion.z).toBe(0);
    });
  });
});
