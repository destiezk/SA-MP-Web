import { describe, expect, it } from 'vitest';

import {
  RADAR_MAX_RANGE,
  RADAR_MAX_SPEED,
  RADAR_MIN_RANGE,
  RADAR_MIN_SPEED,
  radarRangeOf,
  radarVehicleOf,
} from './radar-range';

const car = (speed: number): { altitude: number; plane: false; speed: number } => ({
  altitude: 10,
  plane: false,
  speed,
});
const plane = (altitude: number): { altitude: number; plane: true; speed: number } => ({
  altitude,
  plane: true,
  speed: 2,
});

describe('radarRangeOf', () => {
  describe('negative cases', () => {
    it('stays at the on-foot range with no vehicle, however fast the ped runs', () => {
      expect(radarRangeOf(null)).toBe(RADAR_MIN_RANGE);
      expect(radarRangeOf(undefined)).toBe(RADAR_MIN_RANGE);
    });

    it('stays at the minimum below the ramp start, including a parked or reversing-slowly car', () => {
      expect(radarRangeOf(car(0))).toBe(RADAR_MIN_RANGE);
      expect(radarRangeOf(car(RADAR_MIN_SPEED - 1e-6))).toBe(RADAR_MIN_RANGE);
    });

    it('falls back to the on-foot range for NaN, infinite and negative speeds and altitudes', () => {
      expect(radarRangeOf(car(NaN))).toBe(RADAR_MIN_RANGE);
      expect(radarRangeOf(car(-5))).toBe(RADAR_MIN_RANGE);
      expect(radarRangeOf(car(Number.POSITIVE_INFINITY))).toBe(RADAR_MIN_RANGE);
      expect(radarRangeOf(plane(NaN))).toBe(RADAR_MIN_RANGE);
      expect(radarRangeOf(plane(Number.NEGATIVE_INFINITY))).toBe(RADAR_MIN_RANGE);
    });

    it('never exceeds the maximum however fast the vehicle is', () => {
      expect(radarRangeOf(car(50))).toBe(RADAR_MAX_RANGE);
      expect(radarRangeOf(plane(5000))).toBe(RADAR_MAX_RANGE);
    });

    it('ignores speed for a plane: a fast plane on the ground still uses the plane branch', () => {
      expect(radarRangeOf({ altitude: 10, plane: true, speed: 5 })).toBe(RADAR_MAX_RANGE - 10);
      expect(radarRangeOf({ altitude: 10, plane: false, speed: 5 })).toBe(RADAR_MAX_RANGE);
    });
  });

  describe('positive cases', () => {
    it('ramps linearly from 180 at 0.3 to 350 at 0.9 (Radar.cpp:1635-1640)', () => {
      expect(radarRangeOf(car(RADAR_MIN_SPEED))).toBeCloseTo(180, 6);
      expect(radarRangeOf(car(0.6))).toBeCloseTo(265, 6);
      expect(radarRangeOf(car(RADAR_MAX_SPEED))).toBe(RADAR_MAX_RANGE);
      expect(radarRangeOf(car(0.9 - 1e-9))).toBeCloseTo(350, 4);
    });

    it('is monotonic through the ramp', () => {
      let previous = 0;
      for (let speed = 0; speed <= 1.2; speed += 0.01) {
        const range = radarRangeOf(car(speed));
        expect(range).toBeGreaterThanOrEqual(previous);
        previous = range;
      }
    });

    it('uses the height ramp for a plane: 340 below 60 m, a hair above in between, 350 from 180 m (Radar.cpp:1623-1631)', () => {
      expect(radarRangeOf(plane(0))).toBe(340);
      expect(radarRangeOf(plane(-20))).toBe(340);
      expect(radarRangeOf(plane(59.9))).toBe(340);
      expect(radarRangeOf(plane(120))).toBeCloseTo(340 + 0.3 / 60, 9);
      expect(radarRangeOf(plane(179.9))).toBeGreaterThan(340);
      expect(radarRangeOf(plane(179.9))).toBeLessThan(341);
      expect(radarRangeOf(plane(180))).toBe(350);
    });
  });
});

describe('radarVehicleOf', () => {
  describe('negative cases', () => {
    it('reads a missing velocity as standing still and an unknown model as a road vehicle', () => {
      expect(radarVehicleOf({ position: { z: 4 } }, undefined)).toEqual({ altitude: 4, plane: false, speed: 0 });
    });

    it('keeps a non-finite velocity visible to radarRangeOf (which then falls back)', () => {
      const vehicle = radarVehicleOf({ position: { z: 0 }, velocity: { x: NaN, y: 0, z: 0 } }, { plane: false });
      expect(Number.isFinite(vehicle.speed)).toBe(false);
      expect(radarRangeOf(vehicle)).toBe(RADAR_MIN_RANGE);
    });
  });

  describe('positive cases', () => {
    it('uses the 3D magnitude of the velocity and the model flag', () => {
      expect(radarVehicleOf({ position: { z: 90 }, velocity: { x: 0.3, y: 0.4, z: 0 } }, { plane: true })).toEqual({
        altitude: 90,
        plane: true,
        speed: 0.5,
      });
    });
  });
});
