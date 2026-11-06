// eslint-disable-next-line no-restricted-imports -- contract test: the REAL `buildVehicle` rig must carry the sizes `placeWheels` reads
import { buildVehicle } from '@opensa/renderware';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { describe, expect, it, vi } from 'vitest';

import { addWheelRig } from './tuning-test-rig';
import { placeWheels, UPGRADE_WHEEL_WIDTH_DIVISOR, upgradeWheelScaleOf, WHEEL_CORNERS } from './tuning-wheel';

type Clump = Parameters<typeof buildVehicle>[0];

const makeInstance = (): Group => new Group().add(new Mesh(new BoxGeometry(), new MeshStandardMaterial()));

/** A clump with a body, the shared `wheel` atomic and the four `wheel_*_dummy` frames (the stock car convention). */
function clumpWithWheels(): Clump {
  const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const triangle = {
    flags: 2, // GeometryFlag.POSITIONS
    lights: [],
    materials: [{ color: [255, 255, 255, 255] as [number, number, number, number], texture: null, textured: false }],
    nightColors: null,
    normals: null,
    numUVLayers: 0,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    prelitColors: null,
    triangles: [{ a: 0, b: 1, c: 2, materialIndex: 0 }],
    uvLayers: [],
  };

  return {
    atomics: [
      { frameIndex: 1, geometryIndex: 0 },
      { frameIndex: 2, geometryIndex: 1 },
    ],
    frames: [
      { name: 'chassis', parentIndex: -1, position: [0, 0, 0], rotation: identity },
      { name: 'chassis_ok', parentIndex: 0, position: [0, 0, 0], rotation: identity },
      { name: 'wheel', parentIndex: 0, position: [0, 0, 0], rotation: identity },
      { name: 'wheel_lf_dummy', parentIndex: 0, position: [-0.95, 1.55, -0.25], rotation: identity },
      { name: 'wheel_rf_dummy', parentIndex: 0, position: [0.95, 1.55, -0.25], rotation: identity },
      { name: 'wheel_lb_dummy', parentIndex: 0, position: [-0.95, -1.45, -0.25], rotation: identity },
      { name: 'wheel_rb_dummy', parentIndex: 0, position: [0.95, -1.45, -0.25], rotation: identity },
    ],
    geometries: [triangle, triangle],
  };
}

describe('placeWheels', () => {
  describe('negative cases', () => {
    it('draws nothing on a body without wheel rigs', () => {
      const instance = vi.fn(makeInstance);

      expect(placeWheels(new Group(), instance)).toBe('no-wheel-rig');
      expect(instance).not.toHaveBeenCalled();
    });

    it('keeps the stock car untouched when one of the four corners has no rig', () => {
      const body = new Group();
      const rig = addWheelRig(body, undefined, ['wheel_rf_dummy', 'wheel_lf_dummy', 'wheel_rb_dummy']);

      expect(placeWheels(body, makeInstance)).toBe('no-wheel-rig');
      for (const spinner of Object.values(rig.spinners)) expect(spinner.children).toHaveLength(1);
    });

    it('does not take the per-corner wheel convention (`wheel_lf`, no vehicles.ide size to recover)', () => {
      const body = new Group();
      addWheelRig(body, undefined, ['wheel_rf', 'wheel_lf', 'wheel_rb', 'wheel_lb']);

      expect(placeWheels(body, makeInstance)).toBe('no-wheel-rig');
    });

    it('rejects a rig whose stock wheel has no usable scale', () => {
      const body = new Group();
      const rig = addWheelRig(body);
      rig.meshes.wheel_lb_dummy.scale.setScalar(0);

      expect(placeWheels(body, makeInstance)).toBe('no-wheel-rig');
    });
  });

  describe('positive cases', () => {
    it('replaces the four native wheel nodes (RF 2, LF 5, RB 4, LB 7) and never the middle axle', () => {
      expect(WHEEL_CORNERS.map((corner) => [corner.dummy, corner.node])).toEqual([
        ['wheel_rf_dummy', 2],
        ['wheel_lf_dummy', 5],
        ['wheel_rb_dummy', 4],
        ['wheel_lb_dummy', 7],
      ]);
      const body = new Group();
      const rig = addWheelRig(body, undefined, [...WHEEL_CORNERS.map((corner) => corner.dummy), 'wheel_lm_dummy']);

      const placed = placeWheels(body, makeInstance);

      expect(Array.isArray(placed) && placed.length).toBe(4);
      expect(rig.spinners.wheel_lm_dummy.children).toHaveLength(1);
    });

    it('adds one instance to each rig spinner and hands back the stock mesh it replaces', () => {
      const body = new Group();
      const rig = addWheelRig(body);

      const placed = placeWheels(body, makeInstance);

      expect(Array.isArray(placed)).toBe(true);
      for (const { group, stock } of placed as Exclude<typeof placed, string>) {
        const dummy = group.userData.wheelNode as string;
        expect(group.parent).toBe(rig.spinners[dummy]);
        expect(stock).toBe(rig.meshes[dummy]);
        expect(stock.visible).toBe(true); // hiding is the caller's job (it restores on clear)
      }
    });

    it('scales an upgrade wheel (size / 0.7, size, size) from each axle size and does not share instances', () => {
      const body = new Group();
      addWheelRig(body, { front: 0.7, rear: 0.5 });

      const placed = placeWheels(body, makeInstance) as Exclude<ReturnType<typeof placeWheels>, string>;
      const byNode = new Map(placed.map(({ group }) => [group.userData.wheelNode as string, group]));

      const front = byNode.get('wheel_rf_dummy')!.scale;
      const rear = byNode.get('wheel_lb_dummy')!.scale;
      expect([front.x, front.y, front.z].map((v) => Number(v.toFixed(6)))).toEqual([1, 0.7, 0.7]);
      expect([rear.x, rear.y, rear.z].map((v) => Number(v.toFixed(6)))).toEqual([
        Number((0.5 / UPGRADE_WHEEL_WIDTH_DIVISOR).toFixed(6)),
        0.5,
        0.5,
      ]);
      expect(new Set(placed.map(({ group }) => group)).size).toBe(4);
    });

    it('turns the left wheels half a revolution about the up axis and leaves the right ones as authored', () => {
      const body = new Group();
      addWheelRig(body);

      const placed = placeWheels(body, makeInstance) as Exclude<ReturnType<typeof placeWheels>, string>;

      for (const { group } of placed) {
        const left = (group.userData.wheelNode as string).startsWith('wheel_l');
        expect(group.rotation.z).toBeCloseTo(left ? Math.PI : 0, 6);
        expect(group.rotation.x).toBe(0);
        expect(group.rotation.y).toBe(0);
      }
    });

    it('gives upgrade wheel scale (1, 0.7, 0.7) at the sultan size 0.7 (width factor 1)', () => {
      expect(upgradeWheelScaleOf(0.7).map((v) => Number(v.toFixed(6)))).toEqual([1, 0.7, 0.7]);
    });

    it('finds the vehicles.ide sizes in the REAL buildVehicle rig (pins the in-engine boost)', () => {
      const built = buildVehicle(clumpWithWheels(), new Map(), {
        primary: [0, 0, 0],
        secondary: [0, 0, 0],
        wheelScale: [0.7, 0.5],
      });

      const placed = placeWheels(built.root, makeInstance) as Exclude<ReturnType<typeof placeWheels>, string>;
      const scales = Object.fromEntries(placed.map(({ group }) => [group.userData.wheelNode as string, group.scale.y]));

      expect(scales.wheel_lf_dummy).toBeCloseTo(0.7, 6);
      expect(scales.wheel_rf_dummy).toBeCloseTo(0.7, 6);
      expect(scales.wheel_lb_dummy).toBeCloseTo(0.5, 6);
      expect(scales.wheel_rb_dummy).toBeCloseTo(0.5, 6);
    });
  });
});
