import { Object3D, Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import type { PhysicsWorld } from '../physics/physics-world';

import { AircraftVisual } from './aircraft-visual';
import { propSpeedTarget } from './aircraft-visual-rules';
import { LocalAircraftVisualSystem } from './local-aircraft-visual.system';

/**
 * CPlane::ProcessFlyingCarStuff exe 0x6CC1A6-0x6CC2CE (SHA-256 of the 296 raw bytes
 * 8f16988680b323163b00cba24c4a182ff67f95486e7c5f6398ddd390ab483fa7): the powered propeller target is
 * driven by the plane's own accel field [+0x994] (std 0.18, +accel * (0.34 - 0.18), -accel * (0.18 - 0.05)).
 * The local pilot's twin must therefore feed its own throttle to the prop, not a fixed idle.
 */
function rig(): { node: Object3D; root: Object3D } {
  const root = new Object3D();
  const node = new Object3D();
  node.name = 'static_prop';
  root.add(node);

  return { node, root };
}

const physicsWith = (dynamics: unknown): PhysicsWorld =>
  ({ vehicleDynamicsOf: (): unknown => dynamics }) as unknown as PhysicsWorld;

/** Run `seconds` of 50 Hz frames and return the prop speed the visual settled on. */
function settle(accelInput: number | undefined, pilot = true, seconds = 30): number {
  const { root } = rig();
  const visual = AircraftVisual.create(root, 'rustler') as AircraftVisual;
  const dynamics: Record<string, unknown> = { gearAngle: 0, kind: 'plane', nozzleWord: 0, pilot };
  if (accelInput !== undefined) dynamics.accelInput = accelInput;
  const system = new LocalAircraftVisualSystem(physicsWith(dynamics));
  system.add(1, visual);
  for (let i = 0; i < seconds * 50; i += 1) system.update(1 / 50);

  return visual.snapshot().propSpeed;
}

describe('LocalAircraftVisualSystem plane propeller throttle', () => {
  describe('negative cases', () => {
    it('keeps the idle target for a missing or non-finite accel field (never NaN)', () => {
      expect(settle(undefined)).toBeCloseTo(propSpeedTarget(0), 3);
      expect(settle(Number.NaN)).toBeCloseTo(propSpeedTarget(0), 3);
    });

    it('does not power the prop of a plane without a pilot, whatever its stale accel field says', () => {
      expect(settle(1, false)).toBe(0);
    });

    it('does not exceed the native maximum 0.34 or fall under the native minimum 0.05 for out-of-range input', () => {
      expect(settle(7)).toBeCloseTo(0.34, 3);
      expect(settle(-7)).toBeCloseTo(0.05, 3);
    });

    it('does not change the helicopter branch (rotor speed still comes from its own dynamics)', () => {
      const root = new Object3D();
      const node = new Object3D();
      node.name = 'static_rotor';
      root.add(node);
      const visual = AircraftVisual.create(root, 'cargobob') as AircraftVisual;
      const system = new LocalAircraftVisualSystem(
        physicsWith({ accelInput: 1, kind: 'heli', pilot: true, rotorSpeed: 0.2 }),
      );
      system.add(1, visual);
      system.update(1 / 50);
      expect(visual.snapshot().rotorSpeed).toBe(0.2);
      expect(node.quaternion.angleTo(new Quaternion())).toBeCloseTo(0.2, 5);
    });
  });

  describe('positive cases', () => {
    it('settles at the native idle speed 0.18 with a neutral throttle', () => {
      expect(settle(0)).toBeCloseTo(0.18, 3);
    });

    it('spins up to 0.34 at full throttle and down to 0.05 at full brake', () => {
      expect(settle(1)).toBeCloseTo(0.34, 3);
      expect(settle(-1)).toBeCloseTo(0.05, 3);
    });

    it('interpolates linearly on each side of idle', () => {
      expect(settle(0.5)).toBeCloseTo(0.26, 3);
      expect(settle(-0.5)).toBeCloseTo(0.115, 3);
    });

    it('approaches the target at ROC 0.01 of the gap per frame (not instantly)', () => {
      const { root } = rig();
      const visual = AircraftVisual.create(root, 'rustler') as AircraftVisual;
      const system = new LocalAircraftVisualSystem(
        physicsWith({ accelInput: 1, gearAngle: 0, kind: 'plane', nozzleWord: 0, pilot: true }),
      );
      system.add(1, visual);
      system.update(1 / 50);
      expect(visual.snapshot().propSpeed).toBeCloseTo(0.34 * 0.01, 5);
    });
  });
});

describe('LocalAircraftVisualSystem.snapshotOf (gate read-out)', () => {
  describe('negative cases', () => {
    it('is null for a body without a registered visual and after the visual is removed', () => {
      const system = new LocalAircraftVisualSystem(physicsWith(null));
      expect(system.snapshotOf(9)).toBeNull();
      const { root } = rig();
      system.add(1, AircraftVisual.create(root, 'rustler') as AircraftVisual);
      system.remove(1);
      expect(system.snapshotOf(1)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('reports the live propeller speed, gear retraction and rotor speed of the registered visual', () => {
      const { root } = rig();
      const visual = AircraftVisual.create(root, 'rustler') as AircraftVisual;
      const system = new LocalAircraftVisualSystem(
        physicsWith({ accelInput: 1, gearAngle: 0, kind: 'plane', nozzleWord: 0, pilot: true }),
      );
      system.add(1, visual);
      system.update(1 / 50);
      expect(system.snapshotOf(1)).toEqual(visual.snapshot());
      expect(system.snapshotOf(1)?.propSpeed).toBeGreaterThan(0);
    });
  });
});
