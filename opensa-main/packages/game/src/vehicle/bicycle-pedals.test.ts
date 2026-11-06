import { Group, Object3D, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { BicyclePedals } from './bicycle-pedals';
import { VehicleRig } from './vehicle-rig';

function bicycle(): { chainset: Object3D; left: Object3D; right: Object3D; root: Group } {
  const root = new Group();
  root.position.set(20, 30, 40);
  root.rotation.z = 0.5;
  const chainset = new Object3D();
  chainset.name = 'chainset';
  chainset.position.set(0, -0.2, -0.3);
  const left = new Object3D();
  left.name = 'pedal_l';
  left.position.set(-0.16, -0.2, -0.45);
  const right = new Object3D();
  right.name = 'pedal_r';
  right.position.set(0.16, -0.2, -0.15);
  root.add(chainset, left, right);

  return { chainset, left, right, root };
}

describe('native bicycle chainset and pedals', () => {
  describe('negative cases', () => {
    it('does not add substitute crank meshes when native frames are absent', () => {
      const root = new Group();
      const pedals = new BicyclePedals(root);
      pedals.setCadence(1);
      pedals.update(1);
      expect(root.children).toHaveLength(0);
      expect(pedals.snapshot().available).toBe(false);
    });
    it('freewheels at zero cadence and ignores invalid updates', () => {
      const { chainset, root } = bicycle();
      const pedals = new BicyclePedals(root);
      pedals.update(1);
      expect(chainset.quaternion.angleTo(new Quaternion())).toBe(0);
      pedals.setCadence(NaN);
      pedals.update(1);
      pedals.update(NaN);
      expect(pedals.snapshot().angle).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('preserves authored transforms during binding and rotates opposite pedals about the actual crank', () => {
      const { chainset, left, right, root } = bicycle();
      root.updateWorldMatrix(true, true);
      const before = left.getWorldPosition(new Vector3());
      const orientation = left.getWorldQuaternion(new Quaternion());
      const pedals = new BicyclePedals(root);
      expect(left.getWorldPosition(new Vector3()).distanceTo(before)).toBeLessThan(1e-8);
      pedals.setCadence(1);
      pedals.update(0.25);
      root.updateWorldMatrix(true, true);
      expect(chainset.quaternion.angleTo(new Quaternion())).toBeCloseTo(Math.PI / 2);
      expect(left.getWorldQuaternion(new Quaternion()).angleTo(orientation)).toBeLessThan(1e-7);
      const crankPosition = chainset.getWorldPosition(new Vector3());
      expect(left.getWorldPosition(new Vector3()).distanceTo(crankPosition)).toBeCloseTo(
        right.getWorldPosition(new Vector3()).distanceTo(crankPosition),
      );
    });
    it('hooks into the vehicle rig without changing wheel rolling and exposes read-only cadence state', () => {
      const { root } = bicycle();
      const spinner = new Object3D();
      const rig = new VehicleRig([{ front: false, radius: 0.3, spinner }], new BicyclePedals(root));
      rig.setSpeed(3);
      rig.setPedalCadence(1);
      rig.update(0.25);
      expect(spinner.quaternion.angleTo(new Quaternion())).toBeGreaterThan(0.1);
      expect(rig.pedalSnapshot()).toMatchObject({ angle: -Math.PI / 2, available: true, cyclesPerSecond: 1 });
      rig.setPedalCadence(0);
      rig.update(1);
      expect(rig.pedalSnapshot()?.angle).toBeCloseTo(-Math.PI / 2);
    });
  });
});
