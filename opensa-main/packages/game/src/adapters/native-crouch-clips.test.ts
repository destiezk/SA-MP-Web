import type { IfpAnimation } from '@opensa/renderware';

import { Bone, Object3D } from 'three';
import { describe, expect, it } from 'vitest';

import { AnimationController, retargetClip } from '../character/animation-controller';
import { buildNativePedClip } from './native-crouch-clips';

function animation(name = 'WEAPON_crouch'): IfpAnimation {
  return {
    bones: [
      {
        boneId: 0,
        frames: [
          { rotation: [0, 0, 0, 1], time: 0, translation: [1, 2, -0.609375] },
          { rotation: [0, 0, 0, 1], time: 48, translation: [3, 4, -0.609375] },
        ],
        name: 'Normal',
      },
    ],
    name,
  };
}

describe('native crouch clips', () => {
  describe('negative cases', () => {
    it('leaves ordinary locomotion rotation-only', () => {
      expect(buildNativePedClip(animation('walk_civi')).tracks.some((track) => track.name.endsWith('.position'))).toBe(
        false,
      );
    });
  });

  describe('positive cases', () => {
    it('preserves authored root height while suppressing planar root displacement', () => {
      const clip = buildNativePedClip(animation());
      expect(Array.from(clip.tracks.find((track) => track.name === 'Normal.position')!.values)).toEqual([
        0, 0, -0.609375, 0, 0, -0.609375,
      ]);
    });

    it('uses the actual bind position without accumulating when re-retargeted during crouch', () => {
      const root = new Object3D();
      const bone = new Bone();
      bone.name = 'ModRoot';
      bone.position.set(1, 2, 3);
      root.add(bone);
      const bones = new Map([[bone.name, bone]]);
      const clip = buildNativePedClip(animation());
      const controller = new AnimationController(root, new Map([['weapon_crouch', clip]]), bones, bone.name);
      controller.play('weapon_crouch', 0);
      for (let i = 0; i < 180; i++) controller.update(1 / 60);
      expect(bone.position.toArray()).toEqual([1, 2, 3 - 0.609375]);
      const again = retargetClip(clip, bones, bone.name);
      expect(Array.from(again.tracks.find((track) => track.name.endsWith('.position'))!.values)).toEqual([
        1,
        2,
        3 - 0.609375,
        1,
        2,
        3 - 0.609375,
      ]);
      controller.dispose();
      expect(bone.position.toArray()).toEqual([1, 2, 3]);
    });
  });
});
