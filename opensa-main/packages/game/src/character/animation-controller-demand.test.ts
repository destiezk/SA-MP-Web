import { AnimationClip, Bone, Group, VectorKeyframeTrack } from 'three';
import { describe, expect, it } from 'vitest';

import { AnimationController } from './animation-controller';

function fixture(): { animation: AnimationController; rootBone: Bone; spine: Bone } {
  const root = new Group();
  const rootBone = new Bone();
  rootBone.name = 'RenamedRoot';
  const spine = new Bone();
  spine.name = 'Spine1';
  root.add(rootBone);
  rootBone.add(spine);
  const walk = new AnimationClip('walk', 2, [new VectorKeyframeTrack('Normal.position', [0, 2], [0, 0, 0, 4, 0, 0])]);
  const animation = new AnimationController(
    root,
    new Map([['walk', walk]]),
    new Map([
      [rootBone.name, rootBone],
      [spine.name, spine],
    ]),
    rootBone.name,
  );

  return { animation, rootBone, spine };
}

function rideClip(): AnimationClip {
  return new AnimationClip('BIKEs_Ride', 1, [
    new VectorKeyframeTrack('Normal.position', [0, 1], [0, 0, 0, 0, 2, 0]),
    new VectorKeyframeTrack('Spine 1.position', [0, 1], [0, 0, 0, 0, 0, 4]),
    new VectorKeyframeTrack('MissingBone.position', [0, 1], [0, 0, 0, 9, 9, 9]),
  ]);
}

describe('AnimationController demanded clip banks', () => {
  describe('negative cases', () => {
    it('keeps the current phase when an empty bank arrives or an unknown clip is requested', () => {
      const { animation, rootBone } = fixture();
      animation.play('walk', 0);
      animation.update(0.5);
      expect(rootBone.position.x).toBeCloseTo(1);
      animation.addClips(new Map());
      animation.play('missing', 0);
      animation.update(0.25);
      expect(rootBone.position.x).toBeCloseTo(1.5);
      expect(animation.duration('missing')).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('retargets a demanded native bank onto renamed bones and retains borrowed source clips', () => {
      const { animation, rootBone, spine } = fixture();
      const source = rideClip();
      animation.addClips(new Map([['BIKEs_Ride', source]]));
      expect(animation.duration('bikes_ride')).toBe(1);
      animation.play('BIKES_RIDE', 0);
      animation.update(0.5);
      expect(rootBone.position.toArray()).toEqual([0, 1, 0]);
      expect(spine.position.toArray()).toEqual([0, 0, 2]);
      expect(source.tracks.map((track) => track.name)).toEqual([
        'Normal.position',
        'Spine 1.position',
        'MissingBone.position',
      ]);
      expect(Array.from(source.tracks[0].values)).toEqual([0, 0, 0, 0, 2, 0]);
    });

    it('preserves current locomotion phase and playback speed while a vehicle bank arrives', () => {
      const { animation, rootBone } = fixture();
      animation.play('walk', 0);
      animation.setSpeed(2);
      animation.update(0.25);
      expect(rootBone.position.x).toBeCloseTo(1);
      animation.addClips(new Map([['bikes_ride', rideClip()]]));
      expect(rootBone.position.x).toBeCloseTo(1);
      animation.update(0.25);
      expect(rootBone.position.x).toBeCloseTo(2);
      animation.play('bikes_ride', 0);
      animation.update(0.25);
      expect(rootBone.position.toArray()).toEqual([0, 0.5, 0]);
    });
  });
});
