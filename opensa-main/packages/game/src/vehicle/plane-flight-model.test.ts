import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import type { FlyingHandling } from '../interfaces/world-adapter.interface';

import {
  ceilingExcess,
  flyPlane,
  planeFlightModel,
  type PlaneContext,
  type PlaneControls,
  type PlaneState,
  stickSquareMultiplier,
} from './plane-flight-model';

/** handling.cfg `$ RUSTLER` row (data-handling.txt). */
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

const stateAt = (forwardSpeed: number, z = 100, vertical = 0): PlaneState => ({
  move: new Vector3(0, forwardSpeed, vertical),
  orientation: new Quaternion(),
  turn: new Vector3(),
  z,
});
const fly = (
  state: PlaneState,
  controls: PlaneControls = IDLE,
  ctx: Partial<PlaneContext> = {},
  handling: FlyingHandling = RUSTLER,
  dt = 1,
) => flyPlane(state, handling, controls, { ...CTX, ...ctx }, dt);

describe('planeFlightModel', () => {
  describe('negative cases', () => {
    it('keeps a non-local Hydra, a low-nozzle Hydra and every other plane on the plane model', () => {
      expect(planeFlightModel(520, 5000, false)).toBe(3);
      expect(planeFlightModel(520, 2999, true)).toBe(3);
      expect(planeFlightModel(476, 5000, true)).toBe(3);
      expect(planeFlightModel(593, 0, true)).toBe(3);
    });
  });

  describe('positive cases', () => {
    it('selects the RC model for the RC Baron and the helicopter model for a local VTOL Hydra', () => {
      expect(planeFlightModel(464, 0, true)).toBe(1);
      expect(planeFlightModel(520, 3000, true)).toBe(6);
    });
  });
});

describe('stickSquareMultiplier', () => {
  describe('negative cases', () => {
    it('is exactly 1 on the axes', () => {
      expect(stickSquareMultiplier(1, 0)).toBeCloseTo(1, 9);
      expect(stickSquareMultiplier(0, 1)).toBeCloseTo(1, 9);
      expect(stickSquareMultiplier(-1, 0)).toBeCloseTo(1, 9);
      expect(stickSquareMultiplier(0, -1)).toBeCloseTo(1, 9);
    });
  });

  describe('positive cases', () => {
    it('stretches every diagonal by sqrt(2)', () => {
      for (const [r, e] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
        expect(stickSquareMultiplier(r, e)).toBeCloseTo(Math.SQRT2, 6);
      }
    });
  });
});

describe('ceilingExcess', () => {
  describe('negative cases', () => {
    it('is -1 below the ceiling and in the RC dead bands', () => {
      expect(ceilingExcess(799, 3)).toBe(-1);
      expect(ceilingExcess(499, 1)).toBe(-1);
      expect(ceilingExcess(1200, 1)).toBe(-1);
    });
  });

  describe('positive cases', () => {
    it('measures height above 800 for planes and the RC bands', () => {
      expect(ceilingExcess(900, 3)).toBe(100);
      expect(ceilingExcess(600, 1)).toBe(100);
      expect(ceilingExcess(1600, 1)).toBe(1100);
    });
  });
});

describe('flyPlane', () => {
  describe('negative cases', () => {
    it('returns the speeds untouched for a non-positive step and never mutates its input', () => {
      const state = stateAt(0.5);
      const result = fly(state, IDLE, {}, RUSTLER, 0);
      expect(result.move.y).toBe(0.5);
      fly(state);
      expect(state.move.y).toBe(0.5);
    });

    it('adds no thrust to a parked plane with idle throttle on its wheels', () => {
      const result = fly(stateAt(0), IDLE, { wheelContact: true });
      expect(result.move.length()).toBe(0);
    });

    it('does not brake while rolling faster than the 0.02 reverse gate', () => {
      const result = fly(stateAt(0.1), { ...IDLE, accel: -1 }, { wheelContact: true });
      expect(result.move.y).toBeCloseTo(0.1, 6);
    });

    it('leaves the lift alone below the ceiling and cancels it far above it', () => {
      const strong = { ...RUSTLER, formLift: 0.016 };
      expect(fly(stateAt(1, 100), IDLE, { gearAngle: 1 }, strong).move.z).toBeCloseTo(0.016, 6);
      expect(fly(stateAt(1, 900), IDLE, { gearAngle: 1 }, strong).move.z).toBeCloseTo(0, 6);
    });

    it('fades the lift linearly (2 percent per metre) above the ceiling', () => {
      const strong = { ...RUSTLER, formLift: 0.016 };
      expect(fly(stateAt(1, 805), IDLE, { gearAngle: 1 }, strong).move.z).toBeCloseTo(0.9 * 0.008, 6);
    });

    it('does not stall in level flight', () => {
      expect(fly(stateAt(0.5)).stalling).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('accelerates from rest with full throttle: (1 + accel) * Thrust * 0.5 * 0.008', () => {
      const result = fly(stateAt(0), { ...IDLE, accel: 1 });
      expect(result.move.y).toBeCloseTo(0.004, 8);
      expect(result.move.x).toBeCloseTo(0, 9);
    });

    it('applies the thrust fall-off and form lift at 25 m/s (golden, hand-computed)', () => {
      const result = fly(stateAt(0.5));
      // thrust = 0.25 * (1 - (0.5 - 0.3)^2 * 0.65) = 0.2435; move.y = 0.5 + 0.2435 * 0.008
      expect(result.move.y).toBeCloseTo(0.5 + 0.2435 * 0.008, 7);
      // lift = (0 * 0.1 + 0.008) * 0.5^2
      expect(result.move.z).toBeCloseTo(0.002, 7);
    });

    it('cuts the form lift by GearDownL while the gear is down', () => {
      const down = fly(stateAt(0.5), IDLE, { gearAngle: 0 }).move.z;
      const up = fly(stateAt(0.5), IDLE, { gearAngle: 1 }).move.z;
      expect(down / up).toBeCloseTo(1.2, 5);
    });

    it('brakes on the ground when slow: min(accel - fwd * 7.76, 0) * Thrust', () => {
      const result = fly(stateAt(0.01), { ...IDLE, accel: -1 }, { wheelContact: true });
      // thrust = (-1 - 0.0776) * 0.5; move.y = 0.01 + thrust * 0.008 (lift term is ~1e-6)
      expect(result.move.y).toBeCloseTo(0.01 - 1.0776 * 0.5 * 0.008, 5);
    });

    it('pulls the nose up with the stick back (turn about +right)', () => {
      const result = fly(stateAt(0.5), { ...IDLE, pitch: 1 });
      expect(result.turn.x).toBeCloseTo(0.0005, 5);
    });

    it('pushes the nose down with the stick forward', () => {
      expect(fly(stateAt(0.5), { ...IDLE, pitch: -1 }).turn.x).toBeCloseTo(-0.0005, 5);
    });

    it('banks right with roll +1 and yaws the nose right with rudder +1', () => {
      expect(fly(stateAt(0.5), { ...IDLE, roll: 1 }).turn.y).toBeCloseTo(0.001, 5);
      expect(fly(stateAt(0.5), { ...IDLE, rudder: 1 }).turn.z).toBeCloseTo(-0.00025, 5);
    });

    it('flags a stall when the airflow comes from above at more than 20 degrees', () => {
      expect(fly(stateAt(0.3, 100, -0.3)).stalling).toBe(true);
    });

    it('adds the RC plane lift bias and scales a low-power plane thrust by 0.3', () => {
      expect(fly(stateAt(0), IDLE, { flightModel: 1, wheelContact: true }).move.z).toBeCloseTo(0.004, 6);
      expect(fly(stateAt(0), { ...IDLE, accel: 1 }, { flightModel: 4 }).move.y).toBeCloseTo(0.004 * 0.3, 8);
    });

    it('gives the Vortex accel * Thrust (no 0.5 factor) and tilts a Hydra thrust up at full nozzle', () => {
      expect(fly(stateAt(0), { ...IDLE, accel: 1 }, { model: 539 }).move.y).toBeCloseTo(0.5 * 0.008, 8);
      const hydra = fly(stateAt(0), { ...IDLE, accel: 1 }, { model: 520, nozzleWord: 5000 });
      expect(hydra.move.z).toBeCloseTo(0.004, 6);
      expect(hydra.move.y).toBeCloseTo(0, 6);
    });

    it('damps a yaw spin by TurnRes^(2 * speed) on a free axis (golden, hand-computed)', () => {
      const state = stateAt(0.5);
      state.turn.set(0, 0, 0.05);
      const result = fly(state, IDLE, {}, { ...RUSTLER, yawStab: 0 });
      // |move| after thrust and lift = 0.50196; 0.05 * 0.99^(2 * 0.50196) = 0.0494981
      expect(result.turn.z).toBeCloseTo(0.0494981, 6);
    });

    it('caps the move speed at 1.5 m/frame', () => {
      expect(fly(stateAt(3)).move.length()).toBeLessThanOrEqual(1.5 + 1e-9);
    });
  });
});
