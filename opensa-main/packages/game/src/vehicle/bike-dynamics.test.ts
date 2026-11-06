import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import type { BikeBalanceInput } from './bike-dynamics';

import { computeBikeBalanceTorque } from './bike-dynamics';

const input: BikeBalanceInput = {
  angularVelocity: [0, 0, 0],
  forwardSpeed: 12,
  grounded: true,
  mass: 500,
  rotation: [0, 0, 0, 1],
  settings: {
    desiredLean: 0.93,
    fullAnimationLeanDegrees: 38,
    leanBackwardCenterOfMass: 0.34,
    leanBackwardForce: 0.1,
    leanForwardCenterOfMass: 0.35,
    leanForwardForce: 0.15,
    maxLeanDegrees: 45,
    noPlayerCenterOfMassZ: 0.1,
    slipSteer: 0.5,
    speedSteer: 0.7,
    stoppieAngleDegrees: -40,
    stoppieStability: 0.6,
    wheelieAngleDegrees: 35,
    wheelieStability: 0.7,
    wheelieSteer: -0.009,
  },
  steerAngle: 0.2,
  turnMass: 195,
  wheelbase: 1.6,
};

describe('computeBikeBalanceTorque', () => {
  describe('negative cases', () => {
    it('does not create balance torque in air or from non-finite physics state', () => {
      expect(computeBikeBalanceTorque({ ...input, grounded: false }).torque).toEqual([0, 0, 0]);
      expect(computeBikeBalanceTorque({ ...input, forwardSpeed: NaN }).torque).toEqual([0, 0, 0]);
    });

    it('does not stand an upside-down bike up', () => {
      expect(computeBikeBalanceTorque({ ...input, rotation: [0, 1, 0, 0] }).torque).toEqual([0, 0, 0]);
    });
  });

  describe('positive cases', () => {
    it('leans into turns and bounds target by native maximum', () => {
      const result = computeBikeBalanceTorque(input);
      expect(result.targetLean).toBeLessThan(0);
      expect(Math.abs(result.targetLean)).toBeLessThanOrEqual(Math.PI / 4);
      expect(result.torque[1]).toBeLessThan(0);
    });

    it('balances toward upright at rest with no pose mutation', () => {
      const rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.2).toArray();
      const result = computeBikeBalanceTorque({ ...input, forwardSpeed: 0, rotation, steerAngle: 0 });
      expect(result.targetLean).toBeCloseTo(0);
      expect(result.torque[1]).toBeLessThan(0);
      expect(rotation).toEqual(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.2).toArray());
    });

    it('applies torque in the actual heading and damps roll velocity', () => {
      const rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2).toArray();
      const result = computeBikeBalanceTorque({ ...input, rotation });
      expect(result.torque[0]).toBeGreaterThan(0);
      expect(Math.abs(result.torque[1])).toBeLessThan(0.001);
      expect(
        computeBikeBalanceTorque({ ...input, angularVelocity: [0, 1, 0], forwardSpeed: 0, steerAngle: 0 }).torque[1],
      ).toBeLessThan(0);
    });
  });
});

describe('native rider pitch assistance', () => {
  describe('negative cases', () => {
    it('does not generate wheelie torque without real ground support or rider input', () => {
      expect(computeBikeBalanceTorque({ ...input, grounded: false, riderLean: -1 }).torque).toEqual([0, 0, 0]);
      expect(computeBikeBalanceTorque({ ...input, riderLean: 0 }).torque[0]).toBeCloseTo(0);
      expect(computeBikeBalanceTorque({ ...input, forwardSpeed: 0, riderLean: -1 }).torque[0]).toBeCloseTo(0);
    });
  });

  describe('positive cases', () => {
    it('uses native wheelie/stoppie angles and bounded signed pitch torque', () => {
      const backward = computeBikeBalanceTorque({ ...input, riderLean: -1 });
      const forward = computeBikeBalanceTorque({ ...input, riderLean: 1 });
      expect(backward.targetPitch).toBeCloseTo((35 * Math.PI) / 180);
      expect(forward.targetPitch).toBeCloseTo((-40 * Math.PI) / 180);
      expect(backward.torque[0]).toBeGreaterThan(0);
      expect(forward.torque[0]).toBeLessThan(0);
      expect(Math.abs(backward.torque[0])).toBeLessThanOrEqual(input.mass * 9.81 * input.settings.leanBackwardForce);
    });
  });
});
