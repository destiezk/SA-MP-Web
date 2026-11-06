import { describe, expect, it } from 'vitest';

import {
  gearPose,
  gearRetractionStep,
  heliRotorAngleStep,
  heliRotorSpeedStep,
  hydraNozzleAngle,
  propAngleStep,
  propSpeedStep,
  propSpeedTarget,
} from './aircraft-visual-rules';

const TWO_PI = Math.PI * 2;

describe('heliRotorSpeedStep', () => {
  describe('negative cases', () => {
    it('does not spin a driverless rotor up and never decays below zero', () => {
      expect(heliRotorSpeedStep(0, 10, false, false)).toBe(0);
      expect(heliRotorSpeedStep(0.0001, 10, false, false)).toBe(0);
    });

    it('does not push an already full rotor further than one native step', () => {
      expect(heliRotorSpeedStep(0.22, 1, true, false)).toBe(0.22);
    });
  });

  describe('positive cases', () => {
    it('spins up 0.001 per native frame (0.003 for RC helicopters) while below 0.22', () => {
      expect(heliRotorSpeedStep(0, 1, true, false)).toBeCloseTo(0.001, 9);
      expect(heliRotorSpeedStep(0, 2, true, true)).toBeCloseTo(0.006, 9);
    });

    it('reaches full speed in about 4.4 s at 50 fps', () => {
      let speed = 0;
      for (let frame = 0; frame < 221; frame += 1) speed = heliRotorSpeedStep(speed, 1, true, false);
      expect(speed).toBeGreaterThanOrEqual(0.22);
      expect(speed).toBeLessThan(0.222);
    });

    it('decays 0.00055 per native frame without a driver', () => {
      expect(heliRotorSpeedStep(0.22, 10, false, false)).toBeCloseTo(0.22 - 0.0055, 9);
    });
  });
});

describe('heliRotorAngleStep', () => {
  describe('negative cases', () => {
    it('does not move a stopped rotor', () => {
      expect(heliRotorAngleStep({ main: -1, tail: -2 }, 5, 0, 'maverick')).toEqual({ main: -1, tail: -2 });
    });
  });

  describe('positive cases', () => {
    it('turns the main rotor by -speed*dt, scaled 1.66 on the Maverick family, 1 elsewhere', () => {
      expect(heliRotorAngleStep({ main: 0, tail: 0 }, 1, 0.2, 'cargobob').main).toBeCloseTo(-0.2, 6);
      expect(heliRotorAngleStep({ main: 0, tail: 0 }, 1, 0.2, 'maverick').main).toBeCloseTo(-0.2 * 1.66, 5);
    });

    it('turns the tail rotor 2.3x the speed (Leviathan 2.0x)', () => {
      expect(heliRotorAngleStep({ main: 0, tail: 0 }, 1, 0.1, 'sparrow').tail).toBeCloseTo(-0.23, 6);
      expect(heliRotorAngleStep({ main: 0, tail: 0 }, 1, 0.1, 'leviathn').tail).toBeCloseTo(-0.2, 6);
    });

    it('wraps both angles into (-2pi, 0]', () => {
      const next = heliRotorAngleStep({ main: -TWO_PI + 0.01, tail: -0.01 }, 1, 0.22, 'cargobob');
      expect(next.main).toBeGreaterThan(-TWO_PI);
      expect(next.main).toBeLessThanOrEqual(0);
      expect(next.tail).toBeGreaterThan(-TWO_PI);
      expect(next.tail).toBeLessThanOrEqual(0);
    });
  });
});

describe('propSpeedTarget / propSpeedStep / propAngleStep', () => {
  describe('negative cases', () => {
    it('clamps the throttle to [-1, 1]', () => {
      expect(propSpeedTarget(5)).toBeCloseTo(0.34, 6);
      expect(propSpeedTarget(-5)).toBeCloseTo(0.05, 6);
    });

    it('stops an undriven propeller below one decay step', () => {
      expect(propSpeedStep(0.0005, 1, false, 0)).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('targets 0.18 idle, 0.34 full throttle, 0.05 full brake (exe 0x8D33CC-0x8D33D4)', () => {
      expect(propSpeedTarget(0)).toBeCloseTo(0.18, 6);
      expect(propSpeedTarget(1)).toBeCloseTo(0.34, 6);
      expect(propSpeedTarget(-1)).toBeCloseTo(0.05, 6);
    });

    it('closes 1% of the gap to the target per native frame while driven', () => {
      expect(propSpeedStep(0, 1, true, 0)).toBeCloseTo(0.0018, 6);
    });

    it('undriven propellers decay 0.003/frame above idle and 0.001/frame below', () => {
      expect(propSpeedStep(0.3, 1, false, 0)).toBeCloseTo(0.297, 6);
      expect(propSpeedStep(0.1, 1, false, 0)).toBeCloseTo(0.099, 6);
    });

    it('accumulates the angle speed*dt and wraps at 2pi', () => {
      expect(propAngleStep(0, 2, 0.18)).toBeCloseTo(0.36, 6);
      expect(propAngleStep(TWO_PI - 0.1, 1, 0.18)).toBeCloseTo(0.08, 5);
    });
  });
});

describe('gearRetractionStep', () => {
  describe('negative cases', () => {
    it('stays in [0, 1] and does not move when already at the target', () => {
      expect(gearRetractionStep(1, 10, true)).toBe(1);
      expect(gearRetractionStep(0, 10, false)).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('travels 0.02 per native frame (1 s full travel)', () => {
      expect(gearRetractionStep(0, 5, true)).toBeCloseTo(0.1, 9);
      expect(gearRetractionStep(1, 25, false)).toBeCloseTo(0.5, 9);
    });
  });
});

describe('gearPose', () => {
  describe('negative cases', () => {
    it('animates nothing for fixed-gear and jet-less models', () => {
      for (const model of ['beagle', 'cropdust', 'stunt', 'vortex', 'maverick', 'unknown']) {
        expect(gearPose(model, 1)).toEqual([]);
      }
    });
  });

  describe('positive cases', () => {
    it('Rustler: gear_l -85 deg and gear_r +85 deg about Y, scaled by the retraction', () => {
      const [left, right] = gearPose('rustler', 0.5);
      expect(left).toMatchObject({ axis: 'y', node: 'gear_l' });
      expect(left.angle).toBeCloseTo(-1.48353 * 0.5, 5);
      expect(right).toMatchObject({ axis: 'y', node: 'gear_r' });
      expect(right.angle).toBeCloseTo(1.48353 * 0.5, 5);
    });

    it('Shamal and AT400 add misc_a +130 deg about X', () => {
      for (const model of ['shamal', 'at400']) {
        const misc = gearPose(model, 1).find((entry) => entry.node === 'misc_a');
        expect(misc).toMatchObject({ axis: 'x' });
        expect(misc?.angle).toBeCloseTo(2.268928, 5);
      }
    });

    it('Nevada folds both legs +75 deg about X; Andromada +130 deg with misc_a -130 deg', () => {
      expect(gearPose('nevada', 1).map((entry) => entry.angle)).toEqual([
        expect.closeTo(1.308997, 5),
        expect.closeTo(1.308997, 5),
      ]);
      const andromada = gearPose('androm', 1);
      expect(andromada.find((entry) => entry.node === 'misc_a')?.angle).toBeCloseTo(-2.268928, 5);
    });

    it('Hydra: legs -90 deg, misc_a -80 deg, misc_b +130 deg about X', () => {
      const pose = gearPose('hydra', 1);
      expect(pose.find((entry) => entry.node === 'gear_l')?.angle).toBeCloseTo(-Math.PI / 2, 5);
      expect(pose.find((entry) => entry.node === 'misc_a')?.angle).toBeCloseTo(-1.396263, 5);
      expect(pose.find((entry) => entry.node === 'misc_b')?.angle).toBeCloseTo(2.268928, 5);
    });
  });
});

describe('hydraNozzleAngle', () => {
  describe('negative cases', () => {
    it('ignores the previous-angle half of the wire word and clamps to the native limit', () => {
      expect(hydraNozzleAngle((1234 << 16) | 0)).toBe(0);
      expect(hydraNozzleAngle(9000)).toBeCloseTo(Math.PI / 2, 6);
    });
  });

  describe('positive cases', () => {
    it('maps the 0..5000 nozzle word to 0..90 degrees', () => {
      expect(hydraNozzleAngle(2500)).toBeCloseTo(Math.PI / 4, 6);
      expect(hydraNozzleAngle(5000)).toBeCloseTo(Math.PI / 2, 6);
    });
  });
});
