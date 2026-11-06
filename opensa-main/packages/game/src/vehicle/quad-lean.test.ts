import { describe, expect, it } from 'vitest';

import {
  capLeanPitch,
  quadAirSteerTurnDelta,
  quadLeanAngle,
  type QuadLeanFrame,
  type QuadLeanSettings,
  quadLeanTurnDelta,
  smoothQuadLean,
} from './quad-lean';

/** `!QUADBIKE` row of the user's handling.cfg. */
const SETTINGS: QuadLeanSettings = {
  desiredLean: 0.88,
  fullAnimationLeanDegrees: 43,
  leanBackwardCenterOfMass: 0.14,
  leanBackwardForce: 0.08,
  leanForwardCenterOfMass: 0.14,
  leanForwardForce: 0.04,
};
const GROUND: QuadLeanFrame = {
  centerOfMass: [0, 0, 0],
  contactWheels: 4,
  moveSpeed: [0, 0.2, 0],
  rotation: [0, 0, 0, 1],
  turnSpeed: [0, 0, 0],
};
const AIR: QuadLeanFrame = { ...GROUND, contactWheels: 0 };
const BRAKING = { brakePedal: true, handbrake: false };
const COASTING = { brakePedal: false, handbrake: false };

describe('smoothQuadLean', () => {
  describe('negative cases', () => {
    it('does not move for a non-positive or non-finite step', () => {
      expect(smoothQuadLean(0.3, 1, 0)).toBe(0.3);
      expect(smoothQuadLean(0.3, 1, -2)).toBe(0.3);
      expect(smoothQuadLean(0.3, 1, Number.NaN)).toBe(0.3);
    });

    it('treats a non-finite current value or target as neutral', () => {
      expect(smoothQuadLean(Number.NaN, 1, 1)).toBeCloseTo(0.2);
      expect(smoothQuadLean(0.5, Number.NaN, 1)).toBeCloseTo(0.4);
    });

    it('never leaves -1..1', () => {
      expect(smoothQuadLean(0.9, 5, 50)).toBe(1);
      expect(smoothQuadLean(-0.9, -5, 50)).toBe(-1);
    });
  });

  describe('positive cases', () => {
    it('eases toward the target at 0.2 per native frame (exe 0x858CC4)', () => {
      expect(smoothQuadLean(0, 1, 1)).toBeCloseTo(0.2);
      expect(smoothQuadLean(0.2, 1, 1)).toBeCloseTo(0.36);
      expect(smoothQuadLean(1, 0, 1)).toBeCloseTo(0.8);
      expect(smoothQuadLean(0, -1, 2)).toBeCloseTo(-0.4);
    });
  });
});

describe('quadLeanTurnDelta', () => {
  describe('negative cases', () => {
    it('does nothing without lean or on a degenerate step', () => {
      expect(quadLeanTurnDelta(GROUND, BRAKING, 0, SETTINGS, 1)).toEqual([0, 0, 0]);
      expect(quadLeanTurnDelta(GROUND, BRAKING, 1, SETTINGS, 0)).toEqual([0, 0, 0]);
    });

    it('rejects non-finite state instead of poisoning the turn speed', () => {
      expect(quadLeanTurnDelta({ ...GROUND, moveSpeed: [Number.NaN, 0, 0] }, BRAKING, 1, SETTINGS, 1)).toEqual([
        0, 0, 0,
      ]);
      expect(quadLeanTurnDelta(GROUND, BRAKING, Number.NaN, SETTINGS, 1)).toEqual([0, 0, 0]);
    });

    it('leans forward on the ground only while braking', () => {
      expect(quadLeanTurnDelta(GROUND, COASTING, 1, SETTINGS, 1)).toEqual([0, 0, 0]);
      expect(quadLeanTurnDelta(GROUND, { brakePedal: false, handbrake: true }, 1, SETTINGS, 1)).toEqual([0, 0, 0]);
    });

    it('leans back on the ground only with neither the brake nor the handbrake', () => {
      expect(quadLeanTurnDelta(GROUND, BRAKING, -1, SETTINGS, 1)).toEqual([0, 0, 0]);
      expect(quadLeanTurnDelta(GROUND, { brakePedal: false, handbrake: true }, -1, SETTINGS, 1)).toEqual([0, 0, 0]);
    });

    it('stops once the pitch rate passes the lean centre-of-mass gate', () => {
      expect(quadLeanTurnDelta({ ...GROUND, turnSpeed: [-0.15, 0, 0] }, BRAKING, 1, SETTINGS, 1)).toEqual([0, 0, 0]);
      expect(quadLeanTurnDelta({ ...GROUND, turnSpeed: [0.15, 0, 0] }, COASTING, -1, SETTINGS, 1)).toEqual([0, 0, 0]);
    });

    it('produces no ground torque while standing still', () => {
      const still = { ...GROUND, moveSpeed: [0, 0, 0] as [number, number, number] };
      expect(quadLeanTurnDelta(still, BRAKING, 1, SETTINGS, 1)).toEqual([0, 0, 0]);
    });
  });

  describe('positive cases', () => {
    it('pitches the nose down for forward lean while braking: LeanFwdForce * lean * min(0.1, |v|)', () => {
      const [x, y, z] = quadLeanTurnDelta(GROUND, BRAKING, 1, SETTINGS, 1);
      expect(x).toBeCloseTo(-0.04 * 0.1);
      expect(y).toBeCloseTo(0);
      expect(z).toBeCloseTo(0);
    });

    it('scales with the lean amount, the step and the speed below the 0.1 m/frame cap', () => {
      const slow = { ...GROUND, moveSpeed: [0, 0.05, 0] as [number, number, number] };
      expect(quadLeanTurnDelta(slow, BRAKING, 0.5, SETTINGS, 2)[0]).toBeCloseTo(-0.04 * 0.5 * 0.05 * 2);
    });

    it('pitches the nose up for backward lean: LeanBakForce', () => {
      expect(quadLeanTurnDelta(GROUND, COASTING, -1, SETTINGS, 1)[0]).toBeCloseTo(0.08 * 0.1);
    });

    it('uses 0.0015 per frame in the air regardless of brake and speed', () => {
      expect(quadLeanTurnDelta(AIR, COASTING, 1, SETTINGS, 1)[0]).toBeCloseTo(-0.0015);
      expect(quadLeanTurnDelta(AIR, BRAKING, -1, SETTINGS, 2)[0]).toBeCloseTo(0.003);
    });

    it('follows the body axes: a quad turned 90 degrees about Z pitches about the world Y axis', () => {
      const half = Math.SQRT1_2;
      const turned = { ...GROUND, rotation: [0, 0, half, half] as [number, number, number, number] };
      const [x, y] = quadLeanTurnDelta(turned, BRAKING, 1, SETTINGS, 1);
      expect(x).toBeCloseTo(0);
      expect(y).toBeCloseTo(-0.004);
    });

    it('cancels the centre-of-mass offset exactly for an upright quad (ApplyTurnForce subtracts R*com)', () => {
      const withCom = { ...GROUND, centerOfMass: [0, 0.05, -0.2] as [number, number, number] };
      const a = quadLeanTurnDelta(withCom, BRAKING, 1, SETTINGS, 1);
      const b = quadLeanTurnDelta(GROUND, BRAKING, 1, SETTINGS, 1);
      a.forEach((value, index) => expect(value).toBeCloseTo(b[index], 9));
    });
  });
});

describe('quadAirSteerTurnDelta', () => {
  describe('negative cases', () => {
    it('does nothing while any wheel touches the ground or without steering', () => {
      expect(
        quadAirSteerTurnDelta({ ...AIR, contactWheels: 1 }, { accelerate: false, handbrake: true, steer: 1 }, 1),
      ).toEqual([0, 0, 0]);
      expect(quadAirSteerTurnDelta(AIR, { accelerate: false, handbrake: true, steer: 0 }, 1)).toEqual([0, 0, 0]);
    });

    it('skips the roll torque while accelerating (exe 0x6CE961: GetAccelerate != 0 jumps over it)', () => {
      expect(quadAirSteerTurnDelta(AIR, { accelerate: true, handbrake: false, steer: 1 }, 1)).toEqual([0, 0, 0]);
    });

    it('keeps the yaw torque while accelerating with the handbrake on (the exe tests accelerate only without it)', () => {
      expect(quadAirSteerTurnDelta(AIR, { accelerate: true, handbrake: true, steer: 1 }, 1)[2]).toBeCloseTo(-0.0015);
    });

    it('closes the handbrake yaw gate at +-0.03 rad/frame in the steering direction', () => {
      const spinningRight = { ...AIR, turnSpeed: [0, 0, -0.04] as [number, number, number] };
      const spinningLeft = { ...AIR, turnSpeed: [0, 0, 0.04] as [number, number, number] };
      expect(quadAirSteerTurnDelta(spinningRight, { accelerate: false, handbrake: true, steer: 1 }, 1)).toEqual([
        0, 0, 0,
      ]);
      expect(quadAirSteerTurnDelta(spinningLeft, { accelerate: false, handbrake: true, steer: -1 }, 1)).toEqual([
        0, 0, 0,
      ]);
    });

    it('rejects non-finite input', () => {
      expect(quadAirSteerTurnDelta(AIR, { accelerate: false, handbrake: true, steer: Number.NaN }, 1)).toEqual([
        0, 0, 0,
      ]);
    });
  });

  describe('positive cases', () => {
    it('yaws right (-Z) with the handbrake on and steer right: force along right at com + forward', () => {
      const [x, y, z] = quadAirSteerTurnDelta(AIR, { accelerate: false, handbrake: true, steer: 1 }, 1);
      expect([x, y]).toEqual([0, 0]);
      expect(z).toBeCloseTo(-0.0015);
    });

    it('rolls about the forward axis with the handbrake off and no accelerate: force along right at com + up', () => {
      const [x, y, z] = quadAirSteerTurnDelta(AIR, { accelerate: false, handbrake: false, steer: 1 }, 1);
      expect([x, z]).toEqual([0, 0]);
      expect(y).toBeCloseTo(0.0015);
      expect(quadAirSteerTurnDelta(AIR, { accelerate: false, handbrake: false, steer: -0.5 }, 2)[1]).toBeCloseTo(
        -0.0015,
      );
    });
  });
});

describe('quadLeanAngle', () => {
  describe('negative cases', () => {
    it('is unchanged for a zero lock or step and neutral for non-finite input', () => {
      expect(quadLeanAngle(0.1, SETTINGS, 0.3, 0, 1)).toBe(0.1);
      expect(quadLeanAngle(0.1, SETTINGS, 0.3, 35, 0)).toBe(0.1);
      expect(quadLeanAngle(Number.NaN, SETTINGS, 0.3, 35, 1)).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('eases toward -FullAnimLean * steer / lock by DesLean^dt', () => {
      const lock = (35 * Math.PI) / 180;
      const full = (43 * Math.PI) / 180;
      const next = quadLeanAngle(0, SETTINGS, lock, 35, 1);
      expect(next).toBeCloseTo(-full * (1 - 0.88));
      expect(quadLeanAngle(next, SETTINGS, lock, 35, 1)).toBeLessThan(next);
    });

    it('relaxes to zero with centred steering', () => {
      expect(quadLeanAngle(0.5, SETTINGS, 0, 35, 1)).toBeCloseTo(0.5 * 0.88);
    });
  });
});

describe('capLeanPitch', () => {
  /** A quaternion pitched `angle` radians from level about the body's right axis (positive = nose up). */
  const PITCHED = (angle: number): QuadLeanFrame => ({ ...GROUND, rotation: [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)] });
  const NOSE_UP: [number, number, number] = [0.01, 0, 0];
  const NOSE_DOWN: [number, number, number] = [-0.01, 0, 0];

  describe('negative cases', () => {
    it('drops non-finite deltas instead of passing them on', () => {
      expect(capLeanPitch([Number.NaN, 0, 0], GROUND)).toEqual([0, 0, 0]);
    });

    it('passes a delta with no pitch (right-axis) component straight through', () => {
      const yaw: [number, number, number] = [0, 0.02, -0.03];
      expect(capLeanPitch(yaw, GROUND)).toEqual(yaw);
    });

    it('falls back to a level orientation for a degenerate quaternion', () => {
      expect(capLeanPitch(NOSE_UP, { ...GROUND, rotation: [0, 0, 0, 0] })).toEqual(NOSE_UP);
    });

    it('still lets a restoring delta through beyond the cap in the opposite direction', () => {
      const past = PITCHED(0.6);
      expect(capLeanPitch(NOSE_UP, past)).toEqual([0, 0, 0]);
      expect(capLeanPitch(NOSE_DOWN, past)).toEqual(NOSE_DOWN);
    });
  });

  describe('positive cases', () => {
    it('passes the lean through while the quad is inside the cap', () => {
      expect(capLeanPitch(NOSE_UP, GROUND)).toEqual(NOSE_UP);
      expect(capLeanPitch(NOSE_DOWN, GROUND)).toEqual(NOSE_DOWN);
      expect(capLeanPitch(NOSE_UP, PITCHED(0.4))).toEqual(NOSE_UP);
      expect(capLeanPitch(NOSE_DOWN, PITCHED(-0.4))).toEqual(NOSE_DOWN);
    });

    it('stops adding lean once the quad is pitched QUAD_LEAN_PITCH_CAP from level', () => {
      expect(capLeanPitch(NOSE_UP, PITCHED(0.6))).toEqual([0, 0, 0]);
      expect(capLeanPitch(NOSE_DOWN, PITCHED(-0.6))).toEqual([0, 0, 0]);
    });
  });
});
