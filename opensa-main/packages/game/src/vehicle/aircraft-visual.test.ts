import { Object3D, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { AircraftVisual, type AircraftInputs } from './aircraft-visual';

const IDLE: AircraftInputs = { driven: false, gearRetracted: false, hydraWire: 0, throttle: 0 };
const DRIVEN: AircraftInputs = { ...IDLE, driven: true };

function rig(names: readonly string[]): { nodes: Map<string, Object3D>; root: Object3D } {
  const root = new Object3D();
  const nodes = new Map<string, Object3D>();
  for (const name of names) {
    const node = new Object3D();
    node.name = name;
    root.add(node);
    nodes.set(name, node);
  }

  return { nodes, root };
}

describe('AircraftVisual.create', () => {
  describe('negative cases', () => {
    it('returns null for a body with no rotor, prop, gear or nozzle frames', () => {
      expect(AircraftVisual.create(rig(['chassis', 'wheel_lf_dummy']).root, 'admiral')).toBeNull();
    });

    it('returns null for a gear-less jet frame set it has nothing to animate (Beagle: fixed gear)', () => {
      expect(AircraftVisual.create(rig(['chassis', 'gear_l', 'gear_r']).root, 'beagle')).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('hides the moving rotor/prop copies exactly like the native alpha 0 render', () => {
      const { nodes, root } = rig(['static_rotor', 'moving_rotor', 'static_prop', 'moving_prop']);
      expect(AircraftVisual.create(root, 'maverick')).not.toBeNull();
      expect(nodes.get('moving_rotor')?.visible).toBe(false);
      expect(nodes.get('moving_prop')?.visible).toBe(false);
      expect(nodes.get('static_rotor')?.visible).toBe(true);
    });
  });
});

describe('AircraftVisual.update', () => {
  describe('negative cases', () => {
    it('keeps a driverless helicopter still', () => {
      const { nodes, root } = rig(['static_rotor', 'static_rotor2']);
      const visual = AircraftVisual.create(root, 'maverick');
      visual?.update(1, IDLE);
      expect(nodes.get('static_rotor')?.quaternion.angleTo(new Quaternion())).toBeCloseTo(0, 6);
    });

    it('clamps a stalled frame (tab freeze) to 0.1 s of simulated time', () => {
      const { root } = rig(['static_rotor']);
      const visual = AircraftVisual.create(root, 'cargobob');
      visual?.update(60, DRIVEN);
      expect(visual?.snapshot().rotorSpeed).toBeLessThan(0.006);
    });
  });

  describe('positive cases', () => {
    it('spins the main rotor about Z once the rotor has spun up', () => {
      const { nodes, root } = rig(['static_rotor']);
      const visual = AircraftVisual.create(root, 'cargobob');
      for (let i = 0; i < 300; i += 1) visual?.update(1 / 50, DRIVEN);
      const before = nodes.get('static_rotor')?.quaternion.clone() ?? new Quaternion();
      visual?.update(1 / 50, DRIVEN);
      const step = nodes.get('static_rotor')?.quaternion.angleTo(before) ?? 0;
      expect(visual?.snapshot().rotorSpeed).toBeGreaterThanOrEqual(0.22);
      expect(step).toBeCloseTo(0.22, 1);
      const axis = new Vector3(0, 0, 1).applyQuaternion(nodes.get('static_rotor')?.quaternion ?? new Quaternion());
      expect(axis.z).toBeCloseTo(1, 6);
    });

    it('follows the host rotor speed instead of its own spin-up when one is supplied', () => {
      const { root } = rig(['static_rotor']);
      const visual = AircraftVisual.create(root, 'maverick');
      visual?.update(1 / 50, { ...DRIVEN, rotorSpeed: 0.2 });
      expect(visual?.snapshot().rotorSpeed).toBe(0.2);
      visual?.update(1 / 50, { ...IDLE, rotorSpeed: 0 });
      expect(visual?.snapshot().rotorSpeed).toBe(0);
    });

    it('spins the tail rotor about X', () => {
      const { nodes, root } = rig(['static_rotor2']);
      const visual = AircraftVisual.create(root, 'sparrow');
      for (let i = 0; i < 300; i += 1) visual?.update(1 / 50, DRIVEN);
      const axis = new Vector3(1, 0, 0).applyQuaternion(nodes.get('static_rotor2')?.quaternion ?? new Quaternion());
      expect(axis.x).toBeCloseTo(1, 6);
      expect(nodes.get('static_rotor2')?.quaternion.angleTo(new Quaternion())).toBeGreaterThan(0);
    });

    it('spins the propeller about Y, the second prop the other way', () => {
      const { nodes, root } = rig(['static_prop', 'static_prop2']);
      const visual = AircraftVisual.create(root, 'nevada');
      for (let i = 0; i < 100; i += 1) visual?.update(1 / 50, { ...DRIVEN, throttle: 1 });
      const first = nodes.get('static_prop')?.quaternion;
      const second = nodes.get('static_prop2')?.quaternion;
      expect(first?.y).toBeCloseTo(-(second?.y ?? 0), 6);
      expect(Math.abs(first?.y ?? 0)).toBeGreaterThan(0.01);
    });

    it('folds the Rustler gear toward 85 degrees over one second and unfolds it again', () => {
      const { nodes, root } = rig(['static_prop', 'gear_l', 'gear_r']);
      const visual = AircraftVisual.create(root, 'rustler');
      for (let i = 0; i < 50; i += 1) visual?.update(1 / 50, { ...IDLE, gearRetracted: true });
      expect(nodes.get('gear_l')?.quaternion.angleTo(new Quaternion())).toBeCloseTo(1.48353, 3);
      for (let i = 0; i < 50; i += 1) visual?.update(1 / 50, { ...IDLE, gearRetracted: false });
      expect(nodes.get('gear_l')?.quaternion.angleTo(new Quaternion())).toBeCloseTo(0, 3);
    });

    it('tilts the Hydra nozzle dummies with the wire word', () => {
      const { nodes, root } = rig(['wheel_lm_dummy', 'wheel_rm_dummy', 'gear_l', 'gear_r']);
      const visual = AircraftVisual.create(root, 'hydra');
      visual?.update(1 / 50, { ...IDLE, hydraWire: 5000 });
      expect(nodes.get('wheel_lm_dummy')?.quaternion.angleTo(new Quaternion())).toBeCloseTo(Math.PI / 2, 5);
      expect(nodes.get('wheel_rm_dummy')?.quaternion.angleTo(new Quaternion())).toBeCloseTo(Math.PI / 2, 5);
    });
  });
});
