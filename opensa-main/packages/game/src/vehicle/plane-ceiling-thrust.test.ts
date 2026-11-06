import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import type { FlyingHandling } from '../interfaces/world-adapter.interface';

import {
  CEILING_ACCEL_BLEED,
  ceilingAccelBleed,
  flyPlane,
  type PlaneContext,
  type PlaneControls,
  type PlaneState,
} from './plane-flight-model';

/**
 * CPlane::ProcessFlyingCarStuff exe 0x6CC2A0-0x6CC2CE (SHA-256 of the 46 raw bytes
 * 76a87e69095cd30c84fd2e83bc64f431aff8389f8f3c75b2e161bd1bd73de21a): above the ceiling
 * `accel = max(accel - HeightAboveCeiling * 0.04, -1)` is stored back into [+0x994] before FlyingControl.
 */
const RUSTLER: FlyingHandling = {
  attackLift: 0.1,
  formLift: 0.008,
  gearDownL: 1.2,
  gearUpR: 0.2,
  id: 'RUSTLER',
  moveRes: 1,
  pitch: 0.0002,
  pitchStab: 0.002,
  roll: 0.002,
  rollStab: -0.002,
  sideSlip: 0.1,
  speedRes: [10, 20, 0],
  thrust: 0.5,
  thrustFallOff: 0.3,
  turnRes: [0.998, 0.998, 0.99],
  windMult: 0.2,
  yaw: -0.0001,
  yawStab: 0.004,
};
const CTX: PlaneContext = {
  centreOfMass: new Vector3(0, 0, 0),
  flightModel: 3,
  gearAngle: 1,
  model: 476,
  nozzleWord: 0,
  skimmerSubmerged: false,
  tailY: -5,
  wheelContact: false,
};
const IDLE: PlaneControls = { accel: 0, pitch: 0, roll: 0, rudder: 0 };
/** fwdSpeed = ThrustFallOff (0.3) so the fall-off term is exactly zero and thrust is the bare throttle term. */
const stateAt = (z: number): PlaneState => ({
  move: new Vector3(0, 0.3, 0),
  orientation: new Quaternion(),
  turn: new Vector3(),
  z,
});
const forwardGain = (z: number, accel: number): number =>
  flyPlane(stateAt(z), RUSTLER, { ...IDLE, accel }, CTX, 1).move.y - 0.3;

describe('ceilingAccelBleed', () => {
  describe('negative cases', () => {
    it('leaves the throttle alone at and below the ceiling (HeightAboveCeiling <= 0)', () => {
      expect(ceilingAccelBleed(1, 100, 3)).toBe(1);
      expect(ceilingAccelBleed(0.5, 799.9, 3)).toBe(0.5);
      expect(ceilingAccelBleed(-0.25, 800, 3)).toBe(-0.25);
    });

    it('leaves the RC plane alone below its 500 m ceiling and inside its 950-1500 m dead band', () => {
      expect(ceilingAccelBleed(1, 499, 1)).toBe(1);
      expect(ceilingAccelBleed(1, 1200, 1)).toBe(1);
    });

    it('never drops the throttle below -1 however far above the ceiling', () => {
      expect(ceilingAccelBleed(0, 5000, 3)).toBe(-1);
      expect(ceilingAccelBleed(-1, 900, 3)).toBe(-1);
    });

    it('is not a thrust boost: the bled value never exceeds the input', () => {
      for (const z of [801, 810, 850, 2000]) expect(ceilingAccelBleed(0.3, z, 3)).toBeLessThanOrEqual(0.3);
    });
  });

  describe('positive cases', () => {
    it('subtracts 0.04 per metre above 800', () => {
      expect(CEILING_ACCEL_BLEED).toBe(0.04);
      expect(ceilingAccelBleed(1, 810, 3)).toBeCloseTo(0.6, 6);
      expect(ceilingAccelBleed(0, 805, 3)).toBeCloseTo(-0.2, 6);
    });

    it('cuts a neutral throttle to the idle floor 25 m above the ceiling', () => {
      expect(ceilingAccelBleed(0, 825, 3)).toBeCloseTo(-1, 6);
    });

    it('uses the RC band for the RC Baron (flight model 1): 500 m ceiling', () => {
      expect(ceilingAccelBleed(1, 510, 1)).toBeCloseTo(0.6, 6);
      expect(ceilingAccelBleed(1, 510, 3)).toBe(1);
    });
  });
});

describe('flyPlane thrust above the ceiling', () => {
  describe('negative cases', () => {
    it('gives no forward thrust at a neutral throttle 25 m above the ceiling (accel bled to -1)', () => {
      expect(forwardGain(825, 0)).toBeCloseTo(0, 8);
    });

    it('does not change thrust below the ceiling', () => {
      expect(forwardGain(700, 0)).toBeCloseTo(0.25 * 0.008, 8);
      expect(forwardGain(799, 1)).toBeCloseTo(0.5 * 0.008, 8);
    });
  });

  describe('positive cases', () => {
    it('trims neutral-throttle thrust linearly above the ceiling: 10 m up = (1 - 0.4) of idle thrust', () => {
      expect(forwardGain(810, 0)).toBeCloseTo(0.6 * 0.25 * 0.008, 8);
    });

    it('still thrusts at full throttle just above the ceiling but less than below it', () => {
      const below = forwardGain(700, 1);
      const above = forwardGain(810, 1);
      expect(above).toBeGreaterThan(0);
      expect(above).toBeLessThan(below);
      expect(above).toBeCloseTo(1.6 * 0.25 * 0.008, 8);
    });
  });
});
