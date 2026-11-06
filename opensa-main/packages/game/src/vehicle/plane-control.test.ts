import { describe, expect, it } from 'vitest';

import {
  easeToward,
  gearAirResistance,
  groundSteerAngle,
  LandingGear,
  NEUTRAL_STICK,
  NOZZLE_LIMIT,
  planeControlsOf,
  stepNozzle,
  stepPlaneStick,
} from './plane-control';

const RAW = { accelerate: 0, brake: 0, lr: 0, rudder: 0, ud: 0 };

describe('easeToward / stepPlaneStick', () => {
  describe('negative cases', () => {
    it('does not move for a non-positive step or a non-finite target', () => {
      expect(stepPlaneStick(NEUTRAL_STICK, { ...RAW, lr: 1 }, 0)).toBe(NEUTRAL_STICK);
      expect(easeToward(0.5, Number.NaN, 1)).toBeCloseTo(0.5 * (1 - 0.2), 9);
    });

    it('never leaves -1..1', () => {
      expect(easeToward(0.99, 5, 100)).toBe(1);
      expect(easeToward(-0.99, -5, 100)).toBe(-1);
    });

    it('ignores the look keys for the Vortex rudder (it follows the pad left/right)', () => {
      const stick = stepPlaneStick(NEUTRAL_STICK, { ...RAW, lr: 1, rudder: -1 }, 1, 539);
      expect(stick.rudder).toBeCloseTo(0.2, 9);
    });
  });

  describe('positive cases', () => {
    it('eases 20 percent of the gap per native frame', () => {
      expect(easeToward(0, 1, 1)).toBeCloseTo(0.2, 9);
      expect(easeToward(0.2, 1, 1)).toBeCloseTo(0.36, 9);
      expect(easeToward(0, 1, 2)).toBeCloseTo(0.4, 9);
    });

    it('smooths roll, pitch and rudder independently', () => {
      const stick = stepPlaneStick(NEUTRAL_STICK, { ...RAW, lr: 1, ud: -1, rudder: 1 }, 1);
      expect(stick).toEqual({ pitch: -0.2, roll: 0.2, rudder: 0.2 });
    });

    it('does not smooth accelerate - brake', () => {
      expect(planeControlsOf(NEUTRAL_STICK, { ...RAW, accelerate: 1 }).accel).toBe(1);
      expect(planeControlsOf(NEUTRAL_STICK, { ...RAW, accelerate: 1, brake: 1 }).accel).toBe(0);
      expect(planeControlsOf(NEUTRAL_STICK, { ...RAW, brake: 1 }).accel).toBe(-1);
    });
  });
});

describe('groundSteerAngle', () => {
  describe('negative cases', () => {
    it('is zero without rudder', () => {
      expect(groundSteerAngle(0, 0, 30)).toBeCloseTo(0, 9);
    });

    it('never drops below 10 percent of the lock at speed', () => {
      expect(groundSteerAngle(1, 5, 30)).toBeCloseTo(-(30 * Math.PI) / 180 * 0.1, 9);
    });
  });

  describe('positive cases', () => {
    it('steers the nose wheel against the rudder sign, full lock when stopped', () => {
      expect(groundSteerAngle(1, 0, 30)).toBeCloseTo(-(30 * Math.PI) / 180, 9);
      expect(groundSteerAngle(-1, 0, 30)).toBeCloseTo((30 * Math.PI) / 180, 9);
    });

    it('fades with forward speed and boosts the handbraked Vortex by 1.5', () => {
      expect(groundSteerAngle(1, 0.5, 30)).toBeCloseTo(-(30 * Math.PI) / 180 * 0.5, 9);
      expect(groundSteerAngle(1, 0, 30, true)).toBeCloseTo(-(30 * Math.PI) / 180 * 1.5, 9);
    });
  });
});

describe('stepNozzle', () => {
  describe('negative cases', () => {
    it('stays inside 0..5000', () => {
      expect(stepNozzle(0, -1, 100)).toBe(0);
      expect(stepNozzle(4990, 1, 100)).toBe(NOZZLE_LIMIT);
    });

    it('ignores a non-finite axis', () => {
      expect(stepNozzle(100, Number.NaN, 1)).toBe(100);
    });
  });

  describe('positive cases', () => {
    it('moves 25 per frame at full axis', () => {
      expect(stepNozzle(0, 1, 1)).toBeCloseTo(25, 9);
      expect(stepNozzle(100, -1, 2)).toBeCloseTo(50, 9);
    });
  });
});

describe('LandingGear', () => {
  describe('negative cases', () => {
    it('refuses to toggle on the ground, for a fixed gear, for the RC Baron and for a zero step', () => {
      expect(new LandingGear().toggle(false, 0.2, 476, 1)).toBe(false);
      expect(new LandingGear().toggle(true, 1, 460, 1)).toBe(false);
      expect(new LandingGear().toggle(true, 0.2, 464, 1)).toBe(false);
      expect(new LandingGear().toggle(true, 0.2, 476, 0)).toBe(false);
    });

    it('does not move while idle down or fully up', () => {
      const gear = new LandingGear();
      expect(gear.step(10)).toBe('none');
      expect(gear.angle).toBe(0);
      gear.toggle(true, 0.2, 476, 1);
      for (let i = 0; i < 60; i += 1) gear.step(1);
      expect(gear.step(10)).toBe('none');
      expect(gear.angle).toBe(1);
    });
  });

  describe('positive cases', () => {
    it('raises at 0.02 per frame and reports the up transition once', () => {
      const gear = new LandingGear();
      expect(gear.toggle(true, 0.2, 476, 1)).toBe(true);
      expect(gear.angle).toBeCloseTo(0.02, 9);
      expect(gear.moving).toBe(true);
      const transitions: string[] = [];
      for (let i = 0; i < 60; i += 1) transitions.push(gear.step(1));
      expect(transitions.filter((t) => t === 'up')).toHaveLength(1);
      expect(gear.isUp).toBe(true);
      expect(gear.angle).toBe(1);
    });

    it('lowers from the top: first value dt * 0.02 - 1, ends with one down transition at 0', () => {
      const gear = new LandingGear();
      gear.toggle(true, 0.2, 476, 1);
      for (let i = 0; i < 60; i += 1) gear.step(1);
      expect(gear.toggle(true, 0.2, 476, 1)).toBe(true);
      expect(gear.angle).toBeCloseTo(-0.98, 9);
      const transitions: string[] = [];
      for (let i = 0; i < 60; i += 1) transitions.push(gear.step(1));
      expect(transitions.filter((t) => t === 'down')).toHaveLength(1);
      expect(gear.angle).toBe(0);
      expect(gear.isUp).toBe(false);
    });

    it('reverses mid-travel by negating the angle', () => {
      const gear = new LandingGear();
      gear.toggle(true, 0.2, 476, 1);
      for (let i = 0; i < 14; i += 1) gear.step(1);
      const before = gear.angle;
      gear.toggle(true, 0.2, 476, 1);
      expect(gear.angle).toBeCloseTo(-before, 9);
    });
  });
});

describe('gearAirResistance', () => {
  describe('negative cases', () => {
    it('treats a missing drag multiplier as zero', () => {
      expect(gearAirResistance(Number.NaN, 0.2, true)).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('is dragMult/1000/2 down and that times GearUpR up', () => {
      expect(gearAirResistance(0.2, 0.2, false)).toBeCloseTo(0.0001, 9);
      expect(gearAirResistance(0.2, 0.2, true)).toBeCloseTo(0.00002, 9);
    });
  });
});
