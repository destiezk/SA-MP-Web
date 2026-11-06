import { describe, expect, it } from 'vitest';

import { vehicleBrakeForce } from './vehicle-controls';

const handling = { brakeDecel: 19, engineAccel: 18, mass: 100, maxVelocity: 120, steeringLock: 35 };

describe('vehicleBrakeForce', () => {
  describe('negative cases', () => {
    it('does not apply the 1500kg car brake impulse budget to a 100kg bicycle', () => {
      expect(vehicleBrakeForce(handling, 'bicycle')).toBeCloseTo(31.6667, 3);
      expect(vehicleBrakeForce(handling, 'bike')).toBeCloseTo(vehicleBrakeForce(handling, 'bicycle'));
    });
  });

  describe('positive cases', () => {
    it('gives a 400kg quad the mass-proportional budget, not the 1500kg car reference', () => {
      const quad = { ...handling, brakeDecel: 8, mass: 400 };
      expect(vehicleBrakeForce(quad, 'quad')).toBeCloseTo((400 * 8 * 0.75) / 60, 6);
      expect(vehicleBrakeForce(quad, 'quad')).toBeLessThan(vehicleBrakeForce(quad, 'car') / 5);
    });

    it('applies the 0.75 quad stoppie calibration only to quads (bike/bicycle keep the full mass-proportional budget)', () => {
      const quad = { ...handling, brakeDecel: 8, mass: 400 };
      expect(vehicleBrakeForce(quad, 'quad')).toBeCloseTo(0.75 * vehicleBrakeForce(quad, 'bike'), 9);
    });

    it('preserves existing car/default brake calibration and scales motorcycle mass', () => {
      expect(vehicleBrakeForce(handling, 'car')).toBeCloseTo((480 * 19) / 8.5);
      expect(vehicleBrakeForce(handling)).toBeCloseTo(vehicleBrakeForce(handling, 'car'));
      expect(vehicleBrakeForce({ ...handling, mass: 500 }, 'bike')).toBeCloseTo(
        5 * vehicleBrakeForce(handling, 'bicycle'),
      );
    });
  });
});
