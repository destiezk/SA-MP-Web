import { Bone, BufferGeometry, Group, Matrix4, MeshBasicMaterial, Skeleton, SkinnedMesh } from 'three';
import { describe, expect, it } from 'vitest';

import { nearestTargetHit } from '../../weapons/ray-hits';
import {
  classifyPedHitPoint,
  PED_BODY_PART,
  PED_HIT_PROFILE,
  type PedHitZone,
  raycastPedHitZones,
  samplePedHitZones,
} from './ped-hit-zones';

function fixture(): { bones: Map<number, Bone>; mesh: SkinnedMesh; root: Group; scene: Group } {
  const scene = new Group();
  scene.rotation.x = -Math.PI / 2;
  const root = new Group();
  scene.add(root);
  const positions = new Map<number, [number, number, number]>([
    [2, [0, 0, 0.8]],
    [3, [0, 0, 1.2]],
    [5, [0, 0, 1.7]],
    [22, [0.45, 0, 1.3]],
    [23, [0.75, 0, 1.05]],
    [32, [-0.45, 0, 1.3]],
    [33, [-0.75, 0, 1.05]],
    [42, [-0.18, 0, 0.45]],
    [43, [-0.18, 0, 0.08]],
    [52, [0.18, 0, 0.45]],
    [53, [0.18, 0, 0.08]],
  ]);
  const bones = new Map<number, Bone>();
  for (const [id, position] of positions) {
    const bone = new Bone();
    bone.userData.hanimId = id;
    bone.position.set(...position);
    bones.set(id, bone);
  }
  const mesh = new SkinnedMesh(new BufferGeometry(), new MeshBasicMaterial());
  for (const bone of bones.values()) mesh.add(bone);
  mesh.bind(new Skeleton([...bones.values()]), new Matrix4());
  root.add(mesh);

  return { bones, mesh, root, scene };
}

const sphere = (bodypart: PedHitZone['bodypart'], center: [number, number, number], radius: number): PedHitZone => ({
  bodypart,
  boneId: 5,
  center,
  radius,
});

describe('native animated ped hit zones', () => {
  describe('negative cases', () => {
    it('does not synthesize zones for missing, unskinned or hidden models', () => {
      expect(samplePedHitZones(null)).toEqual([]);
      expect(samplePedHitZones(new Group())).toEqual([]);
      expect(samplePedHitZones(new SkinnedMesh())).toEqual([]);
      const { root, scene } = fixture();
      scene.visible = false;
      expect(samplePedHitZones(root)).toEqual([]);
    });

    it('omits missing/invalid HAnim tags and never borrows a detached bone', () => {
      const { bones, root } = fixture();
      bones.get(5)!.removeFromParent();
      bones.get(32)!.userData.hanimId = undefined;
      bones.get(22)!.position.x = NaN;
      const zones = samplePedHitZones(root);
      expect(zones.some((zone) => [5, 22, 32].includes(zone.boneId))).toBe(false);
      expect(zones.some((zone) => zone.boneId === 3)).toBe(true);
    });

    it('rejects non-finite/zero/non-unit rays and malformed spheres', () => {
      const zones = [sphere(9, [0, 5, 0], 0.15)];
      expect(raycastPedHitZones([NaN, 0, 0], [0, 1, 0], 10, zones)).toBeNull();
      expect(raycastPedHitZones([0, 0, 0], [0, 0, 0], 10, zones)).toBeNull();
      expect(raycastPedHitZones([0, 0, 0], [0, 2, 0], 10, zones)).toBeNull();
      expect(raycastPedHitZones([0, 0, 0], [0, 1, 0], -1, zones)).toBeNull();
      expect(raycastPedHitZones([0, 0, 0], [0, 1, 0], Infinity, zones)).toBeNull();
      expect(raycastPedHitZones([0, 0, 0], [0, 1, 0], 10, [sphere(9, [0, 5, 0], -1)])).toBeNull();
    });

    it('misses outside the exact native head radius and does not restore the broad standing box', () => {
      const { root } = fixture();
      const zones = samplePedHitZones(root);
      const head = zones.find((zone) => zone.bodypart === 9)!;
      const origin: [number, number, number] = [head.center[0] + 0.151, -5, head.center[2]];
      expect(
        nearestTargetHit(origin, [0, 1, 0], 10, [
          {
            center: (): [number, number, number] => [0, 0, 1.2],
            halfExtents: [1, 1, 1],
            id: 1,
            kind: 'ped',
            raycast: (from, direction, distance): ReturnType<typeof raycastPedHitZones> =>
              raycastPedHitZones(from, direction, distance, zones),
          },
        ]),
      ).toBeNull();
    });

    it('does not classify a far-away point or silently expand the authored sphere', () => {
      const zones = [sphere(9, [0, 0, 0], 0.15)];
      expect(classifyPedHitPoint([0.151, 0, 0], zones)).toBeNull();
      expect(classifyPedHitPoint([NaN, 0, 0], zones)).toBeNull();
      expect(classifyPedHitPoint([0, 0, 0], zones, -1)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('retains the twelve native sphere radii, HAnim tags and SA-MP piece numbers', () => {
      expect(PED_HIT_PROFILE).toHaveLength(12);
      expect(PED_HIT_PROFILE.map((zone) => [zone.boneId, zone.bodypart, zone.offset, zone.radius])).toEqual([
        [5, 9, 0.05, 0.15],
        [3, 3, 0.2, 0.2],
        [3, 3, 0, 0.2],
        [2, 4, -0.1, 0.2],
        [32, 5, 0.06, 0.14],
        [22, 6, 0.06, 0.14],
        [33, 5, 0.05, 0.14],
        [23, 6, 0.05, 0.14],
        [42, 7, -0.1, 0.18],
        [52, 8, -0.1, 0.18],
        [43, 7, -0.18, 0.16],
        [53, 8, -0.18, 0.16],
      ]);
      expect(Object.values(PED_BODY_PART).sort()).toEqual([3, 4, 5, 6, 7, 8, 9]);
    });

    it('applies full animated bone offsets in scene space and converts to native GTA once', () => {
      const { bones, root } = fixture();
      root.position.set(2536, -1692, 14);
      bones.get(32)!.rotation.z = Math.PI / 2;
      const zones = samplePedHitZones(root);
      const arm = zones.find((zone) => zone.boneId === 32)!;
      expect(arm.center[0]).toBeCloseTo(2536 - 0.45);
      expect(arm.center[1]).toBeCloseTo(-1692 + 0.06);
      expect(arm.center[2]).toBeCloseTo(15.3);
      expect(arm.radius).toBeCloseTo(0.14);
      expect(Object.isFrozen(zones)).toBe(true);
      expect(Object.isFrozen(arm)).toBe(true);
      expect(Object.isFrozen(arm.center)).toBe(true);
    });

    it('takes immutable snapshots and follows current animated limbs outside the standing AABB', () => {
      const { bones, root } = fixture();
      const original = samplePedHitZones(root);
      const before = original.find((zone) => zone.boneId === 33)!;
      bones.get(33)!.position.set(-2, 0, 1.7);
      const moved = samplePedHitZones(root);
      const arm = moved.find((zone) => zone.boneId === 33)!;
      expect(before.center[0]).toBeCloseTo(-0.7);
      expect(arm.center[0]).toBeCloseTo(-1.95);
      expect(
        nearestTargetHit([-1.95, -5, 1.7], [0, 1, 0], 10, [
          {
            center: (): [number, number, number] => [0, 0, 0.9],
            halfExtents: [0.35, 0.35, 0.9],
            id: 2,
            kind: 'ped',
            raycast: (from, direction, distance): ReturnType<typeof raycastPedHitZones> =>
              raycastPedHitZones(from, direction, distance, moved),
          },
        ])?.bodypart,
      ).toBe(5);
    });

    it('scales radii with the actual model and conservatively encloses nonuniform/sheared transforms', () => {
      const { bones, root } = fixture();
      root.scale.setScalar(2);
      expect(samplePedHitZones(root).find((zone) => zone.bodypart === 9)?.radius).toBeCloseTo(0.3);
      root.scale.set(1, 1, 1);
      bones.get(5)!.matrixAutoUpdate = false;
      bones.get(5)!.matrix.set(1, 2, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1.7, 0, 0, 0, 1);
      expect(samplePedHitZones(root).find((zone) => zone.bodypart === 9)?.radius).toBeCloseTo(0.15 * Math.sqrt(7));
    });

    it('selects the nearest sphere, supports origin-inside hits and preserves maximum range', () => {
      const zones = [sphere(3, [0, 10, 0], 0.2), sphere(9, [0, 5, 0], 0.15)];
      const hit = raycastPedHitZones([0, 0, 0], [0, 1, 0], 20, zones);
      expect(hit?.bodypart).toBe(9);
      expect(hit?.toi).toBeCloseTo(4.85, 8);
      expect(raycastPedHitZones([0, 0, 0], [0, 1, 0], 4, zones)).toBeNull();
      expect(raycastPedHitZones([0, 5, 0], [0, 1, 0], 0, zones)).toMatchObject({ bodypart: 9, toi: 0 });
    });

    it('returns the unit outward sphere normal the coarse shotgun pattern consumes', () => {
      const zones = [sphere(3, [2, 10, 0], 0.5)];
      const hit = raycastPedHitZones([2, 0, 0], [0, 1, 0], 20, zones);

      expect(hit?.normal).toBeDefined();
      expect(Math.hypot(...hit!.normal)).toBeCloseTo(1, 8);
      expect(hit!.normal[0]).toBeCloseTo(0, 8);
      expect(hit!.normal[1]).toBeCloseTo(-1, 8); // the entry surface faces the shooter
      expect(hit!.normal[2]).toBeCloseTo(0, 8);
    });

    it('classifies native limb/head points with an explicitly bounded tolerance', () => {
      const zones = [sphere(9, [0, 0, 0], 0.15), sphere(5, [-0.5, 0, 0], 0.14)];
      expect(classifyPedHitPoint([0, 0, 0], zones)).toBe(9);
      expect(classifyPedHitPoint([-0.5, 0, 0], zones)).toBe(5);
      expect(classifyPedHitPoint([0.16, 0, 0], zones, 0.02)).toBe(9);
    });
  });
});
