import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import type { FlyingHandling } from '../interfaces/world-adapter.interface';

import { applyAirResistance, flyHeli, type HeliControls, type HeliState } from './heli-flight-model';

/** handling.cfg `$ MAVERICK` row. */
const MAVERICK: FlyingHandling = {
  attackLift: 0.002,
  formLift: 0.6,
  gearDownL: 1,
  gearUpR: 0.2,
  id: 'MAVERICK',
  moveRes: 0.9985,
  pitch: 0.001,
  pitchStab: 1.5,
  roll: 0.001,
  rollStab: 1.5,
  sideSlip: 0.03,
  speedRes: [0.5, 0.5, 10],
  thrust: 0.6,
  thrustFallOff: 0.85,
  turnRes: [0.992, 0.992, 0.996],
  windMult: 0.2,
  yaw: -0.0005,
  yawStab: 0.005,
};

const NEUTRAL: HeliControls = { collective: 0, pitch: 0, roll: 0, yaw: 0 };

function stateOf(overrides: Partial<HeliState> = {}): HeliState {
  return {
    move: new Vector3(),
    orientation: new Quaternion(),
    turn: new Vector3(),
    z: 10,
    ...overrides,
  };
}

describe('flyHeli', () => {
  describe('negative cases', () => {
    it('changes nothing for a zero timestep', () => {
      const result = flyHeli(
        stateOf({ move: new Vector3(0.1, 0.2, 0.3), turn: new Vector3(0.01, 0, 0) }),
        MAVERICK,
        NEUTRAL,
        0,
      );
      expect(result.move.toArray()).toEqual([0.1, 0.2, 0.3]);
      expect(result.turn.toArray()).toEqual([0.01, 0, 0]);
    });

    it('does not mutate the caller state', () => {
      const state = stateOf({ move: new Vector3(0, 0, 0.1) });
      flyHeli(state, MAVERICK, { ...NEUTRAL, collective: 1 }, 1);
      expect(state.move.z).toBe(0.1);
    });

    it('never exceeds the native speed caps (1.5 m/frame move, 0.2 rad/frame turn)', () => {
      const result = flyHeli(
        stateOf({ move: new Vector3(5, 0, 0), turn: new Vector3(0, 0, 3) }),
        MAVERICK,
        { collective: 1, pitch: 1, roll: 1, yaw: 1 },
        1,
      );
      expect(result.move.length()).toBeLessThanOrEqual(1.5 + 1e-9);
      expect(result.turn.length()).toBeLessThanOrEqual(0.2 + 1e-9);
    });

    it('rotor thrust falls off with climb speed (ThrustFallOff), so a climbing body gains less than one at rest', () => {
      const climbing = flyHeli(stateOf({ move: new Vector3(0, 0, 0.3) }), MAVERICK, { ...NEUTRAL, collective: 1 }, 1);
      const gained = climbing.move.z - 0.3 * MAVERICK.moveRes;
      expect(gained).toBeLessThan(0.0124);
      expect(gained).toBeGreaterThan(0);
    });
  });

  describe('positive cases', () => {
    it('hover: rotor 0.45 + compensation 0.5 of gravity give 0.0076 m/frame^2 of lift at rest', () => {
      const result = flyHeli(stateOf(), MAVERICK, NEUTRAL, 1);
      expect(result.move.z).toBeCloseTo(0.0076, 7);
      expect(result.move.x).toBeCloseTo(0, 9);
      expect(result.move.y).toBeCloseTo(0, 9);
    });

    it('collective adds Thrust * 0.008 on top (full collective: 0.0124 at rest)', () => {
      expect(flyHeli(stateOf(), MAVERICK, { ...NEUTRAL, collective: 1 }, 1).move.z).toBeCloseTo(0.0124, 7);
      expect(flyHeli(stateOf(), MAVERICK, { ...NEUTRAL, collective: -1 }, 1).move.z).toBeCloseTo(0.0028, 7);
    });

    it('scales the forces with the native frame count', () => {
      expect(flyHeli(stateOf(), MAVERICK, NEUTRAL, 2).move.z).toBeCloseTo(0.0152, 7);
    });

    it('doubles an upward climb speed in the thrust fall-off term (exe-reversed `thrustAxisSpd *= 2`)', () => {
      const climbing = flyHeli(stateOf({ move: new Vector3(0, 0, 0.3) }), MAVERICK, { ...NEUTRAL, collective: 1 }, 1);
      expect(climbing.move.z - 0.3 * MAVERICK.moveRes).toBeCloseTo(0.005924, 5);
    });

    it('scales the resistance torque with 1 + |move speed| (dampExp)', () => {
      const result = flyHeli(stateOf({ move: new Vector3(0, 1, 0) }), MAVERICK, { ...NEUTRAL, pitch: -1 }, 1);
      expect(result.turn.x).toBeCloseTo(-0.000984, 6);
    });

    it('reduces rotor thrust above the 800 m ceiling', () => {
      const low = flyHeli(stateOf({ z: 100 }), MAVERICK, NEUTRAL, 1).move.z;
      const high = flyHeli(stateOf({ z: 900 }), MAVERICK, NEUTRAL, 1).move.z;
      expect(high).toBeLessThan(low);
      expect(high).toBeCloseTo(0.004 + (0.45 / 110) * 10 * 0.008, 7);
    });

    it('stick forward (pitch -1) pitches the nose down about the right axis, damped by TurnRes/SpeedRes', () => {
      const result = flyHeli(stateOf(), MAVERICK, { ...NEUTRAL, pitch: -1 }, 1);
      expect(result.turn.x).toBeCloseTo(-0.00099194, 6);
      expect(result.turn.y).toBeCloseTo(0, 9);
    });

    it('roll input turns about the forward axis (negative field = right roll = positive rotation)', () => {
      const result = flyHeli(stateOf(), MAVERICK, { ...NEUTRAL, roll: -1 }, 1);
      expect(result.turn.y).toBeGreaterThan(0);
      expect(result.turn.y).toBeLessThan(0.001);
    });

    it('yaw input 1 (look right) turns clockwise with both yaw torques: about -0.001 rad/frame before damping', () => {
      const result = flyHeli(stateOf(), MAVERICK, { ...NEUTRAL, yaw: 1 }, 1);
      expect(result.turn.z).toBeCloseTo(-0.000996, 5);
    });

    it('self-levels a rolled helicopter: roll about +Y is answered by a negative forward-axis turn', () => {
      const rolled = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.3);
      const result = flyHeli(stateOf({ orientation: rolled }), MAVERICK, NEUTRAL, 1);
      expect(result.turn.y).toBeLessThan(0);
    });

    it('damps horizontal speed with MoveRes^dt', () => {
      const result = flyHeli(stateOf({ move: new Vector3(0, 0.5, 0) }), MAVERICK, NEUTRAL, 1);
      expect(result.move.y).toBeLessThan(0.5 * 0.9985 + 1e-9);
    });
  });
});

describe('applyAirResistance', () => {
  describe('negative cases', () => {
    it('keeps zero velocity at zero', () => {
      const result = applyAirResistance(new Vector3(), new Vector3(), 0.0001, 1);
      expect(result.move.length()).toBe(0);
      expect(result.turn.length()).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('vehicle branch (exe 0x544C40): move *= (1 - |v|*airRes)^dt, turn *= 0.99^dt', () => {
      const result = applyAirResistance(new Vector3(1, 0, 0), new Vector3(0, 0, 0.1), 0.01, 1);
      expect(result.move.x).toBeCloseTo(0.99, 9);
      expect(result.turn.z).toBeCloseTo(0.099, 9);
      expect(applyAirResistance(new Vector3(), new Vector3(0, 0, 0.1), 0, 2).turn.z).toBeCloseTo(0.1 * 0.99 ** 2, 9);
    });
  });
});
