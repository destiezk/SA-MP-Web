import { Bone, Group, Matrix4, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { resolvePedBoneWorldMatrix, SAMP_PED_BONES } from './gta-sa-ped-bones';

function model(id = 5): { bone: Bone; root: Group } {
  const root = new Group();
  const bone = new Bone();
  bone.name = 'arbitrary-mod-name';
  bone.userData.hanimId = id;
  root.add(bone);

  return { bone, root };
}

describe('SA-MP attachment bone resolution', () => {
  describe('negative cases', () => {
    it('rejects unknown IDs and missing native tags rather than guessing by name or array index', () => {
      const { bone, root } = model();
      expect(resolvePedBoneWorldMatrix(root, 0)).toBeNull();
      expect(resolvePedBoneWorldMatrix(root, 19)).toBeNull();
      expect(resolvePedBoneWorldMatrix(root, 2.5)).toBeNull();
      delete bone.userData.hanimId;
      bone.name = 'Head';
      expect(resolvePedBoneWorldMatrix(root, 2)).toBeNull();
      expect(resolvePedBoneWorldMatrix(null, 2)).toBeNull();
    });

    it('hides targets whose ped/ancestors are invisible or transforms non-finite', () => {
      const { bone, root } = model();
      const parent = new Group().add(root);
      parent.visible = false;
      expect(resolvePedBoneWorldMatrix(root, 2)).toBeNull();
      parent.visible = true;
      bone.position.x = NaN;
      expect(resolvePedBoneWorldMatrix(root, 2)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('maps all 18 SA-MP IDs to native HAnim enum values with left/right limbs distinct', () => {
      expect([...SAMP_PED_BONES.values()]).toEqual([
        3, 5, 32, 22, 34, 24, 41, 51, 43, 53, 52, 42, 33, 23, 31, 21, 4, 8,
      ]);
    });

    it('returns the current animated scene-world basis including native-to-scene conversion and parent scale', () => {
      const entityRoot = new Group();
      entityRoot.rotation.x = -Math.PI / 2;
      const { bone, root } = model(34);
      entityRoot.add(root);
      root.position.set(10, 20, 30);
      root.rotation.z = Math.PI / 2;
      root.scale.setScalar(2);
      bone.position.set(1, 0, 0);
      bone.rotation.x = 0.3;
      const out = new Matrix4();
      expect(resolvePedBoneWorldMatrix(root, 5, out)).toBe(out);
      const point = new Vector3().setFromMatrixPosition(out);
      expect(point.x).toBeCloseTo(10);
      expect(point.y).toBeCloseTo(30);
      expect(point.z).toBeCloseTo(-22);
      bone.position.y = 1;
      expect(new Vector3().setFromMatrixPosition(resolvePedBoneWorldMatrix(root, 5)!).x).toBeCloseTo(8);
      expect(out.equals(bone.matrixWorld)).toBe(false); // previously returned matrix is an independent copy
    });

    it('finds a newly loaded or replaced model beneath a stable wrapper', () => {
      const wrapper = new Group();
      expect(resolvePedBoneWorldMatrix(wrapper, 2)).toBeNull();
      const original = model();
      wrapper.add(original.root);
      expect(resolvePedBoneWorldMatrix(wrapper, 2)).not.toBeNull();
      original.root.removeFromParent();
      const replacement = model();
      replacement.bone.position.x = 7;
      wrapper.add(replacement.root);
      expect(new Vector3().setFromMatrixPosition(resolvePedBoneWorldMatrix(wrapper, 2)!).x).toBe(7);
    });
  });
});
