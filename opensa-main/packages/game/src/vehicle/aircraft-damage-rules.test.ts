import { describe, expect, it } from 'vitest';

import type { DecodedVehicleDamageStatus } from '../plugins/mp/vehicle-damage-status';

import {
  AIRCRAFT_FIRE_BURN_MS,
  AIRCRAFT_SMOKE_HEALTH,
  aircraftDamageStageOf,
  isPlaneModel,
  isRcAircraft,
  smokeEmission,
  smokeSpawnOf,
  stageWithBurn,
  stepBurnTimer,
  withoutPlaneTyreDamage,
} from './aircraft-damage-rules';

const status = (burst: boolean): DecodedVehicleDamageStatus => ({
  burstTyres: { frontLeft: burst, frontRight: false, rearLeft: burst, rearRight: false },
  doors: { bonnet: 'ok', boot: 'ok', frontLeft: 'damaged', frontRight: 'ok' },
  lightsBroken: { frontLeft: true, frontRight: false, rearLeft: false, rearRight: false },
  panels: {
    frontBumper: 'ok',
    frontLeft: 'ok',
    frontRight: 'ok',
    rearBumper: 'ok',
    rearLeft: 'ok',
    rearRight: 'ok',
    windscreen: 'ok',
  },
});

const sequence = (values: readonly number[]): (() => number) => {
  let i = 0;

  return () => values[i++ % values.length];
};

describe('aircraftDamageStageOf', () => {
  describe('negative cases', () => {
    it('is pristine at and above 250 (the native gate is strictly below)', () => {
      expect(aircraftDamageStageOf(AIRCRAFT_SMOKE_HEALTH)).toBe('ok');
      expect(aircraftDamageStageOf(1000)).toBe('ok');
    });

    it('never ignites on a missing or non-finite health', () => {
      expect(aircraftDamageStageOf(Number.NaN)).toBe('ok');
      expect(aircraftDamageStageOf(Number.POSITIVE_INFINITY)).toBe('ok');
    });

    it('does not smoke a drowning aircraft', () => {
      expect(aircraftDamageStageOf(100, { drowning: true })).toBe('ok');
    });
  });

  describe('positive cases', () => {
    it('smokes below 250 and reports the wreck at 0 (or less)', () => {
      expect(aircraftDamageStageOf(249.9)).toBe('smoke');
      expect(aircraftDamageStageOf(1)).toBe('smoke');
      expect(aircraftDamageStageOf(0)).toBe('wrecked');
      expect(aircraftDamageStageOf(-5)).toBe('wrecked');
    });
  });
});

describe('burn timer', () => {
  describe('negative cases', () => {
    it('resets whenever the aircraft is neither smoking nor burning', () => {
      expect(stepBurnTimer(2000, 20, 'ok')).toBe(0);
      expect(stepBurnTimer(2000, 20, 'wrecked')).toBe(0);
    });

    it('ignores a negative or non-finite step', () => {
      expect(stepBurnTimer(100, -5, 'smoke')).toBe(100);
      expect(stepBurnTimer(100, Number.NaN, 'smoke')).toBe(100);
    });

    it('stays smoke up to and including 2500 ms', () => {
      expect(stageWithBurn('smoke', AIRCRAFT_FIRE_BURN_MS)).toBe('smoke');
      expect(stageWithBurn('ok', 9000)).toBe('ok');
    });
  });

  describe('positive cases', () => {
    it('accumulates while smoking and turns to fire past 2500 ms', () => {
      expect(stepBurnTimer(100, 20, 'smoke')).toBe(120);
      expect(stepBurnTimer(2500, 20, 'fire')).toBe(2520);
      expect(stageWithBurn('smoke', 2500.5)).toBe('fire');
    });
  });
});

describe('smoke emission', () => {
  describe('negative cases', () => {
    it('emits nothing for a zero, negative or non-finite frame', () => {
      expect(smokeEmission(0, 0).count).toBe(0);
      expect(smokeEmission(0, -1).count).toBe(0);
      expect(smokeEmission(0.5, Number.NaN)).toEqual({ count: 0, remainder: 0.5 });
    });
  });

  describe('positive cases', () => {
    it('holds 25 per second (one per 2 native frames) for any frame time', () => {
      let acc = 0;
      let total = 0;
      for (let i = 0; i < 600; i += 1) {
        const step = smokeEmission(acc, 1 / 60);
        acc = step.remainder;
        total += step.count;
      }
      expect(total).toBe(250);
      expect(smokeEmission(0, 0.04).count).toBe(1);
    });

    it('spawns within +-2 m / +-1.5 m/s / 0..1 m/s up (RC: 0.7 / 0.5 / 0.4)', () => {
      const lo = smokeSpawnOf(false, sequence([0, 0, 0, 0, 0, 0]));
      expect(lo.offset).toEqual([-2, -2, 0]);
      expect(lo.velocity).toEqual([-1.5, -1.5, 0]);
      const hi = smokeSpawnOf(false, sequence([1, 1, 1, 1, 1, 1]));
      expect(hi.offset).toEqual([2, 2, 0]);
      expect(hi.velocity).toEqual([1.5, 1.5, 1]);
      const rc = smokeSpawnOf(true, sequence([1, 1, 1, 1, 1, 1]));
      expect(rc.offset).toEqual([0.7, 0.7, 0]);
      expect(rc.velocity).toEqual([0.5, 0.5, 0.4]);
    });
  });
});

describe('model sets', () => {
  describe('negative cases', () => {
    it('does not call helicopters or cars planes, or an RC plane an RC heli', () => {
      expect(isPlaneModel('maverick')).toBe(false);
      expect(isPlaneModel('admiral')).toBe(false);
      expect(isRcAircraft('rustler')).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('knows the 13 CPlane models and the RC aircraft, case-insensitively', () => {
      for (const model of ['Rustler', 'SHAMAL', 'at400', 'androm', 'vortex', 'skimmer', 'rcbaron']) {
        expect(isPlaneModel(model)).toBe(true);
      }
      expect(isRcAircraft('RCGoblin')).toBe(true);
    });
  });
});

describe('withoutPlaneTyreDamage (CPlane::BurstTyre, exe 0x6C9150: xor al,al; ret 8)', () => {
  describe('negative cases', () => {
    it('leaves a car status untouched (same object)', () => {
      const decoded = status(true);
      expect(withoutPlaneTyreDamage(decoded, 'admiral')).toBe(decoded);
    });

    it('leaves a plane status without burst bits untouched (same object)', () => {
      const decoded = status(false);
      expect(withoutPlaneTyreDamage(decoded, 'rustler')).toBe(decoded);
    });
  });

  describe('positive cases', () => {
    it('clears the burst tyres of a plane and keeps doors, lights and panels', () => {
      const out = withoutPlaneTyreDamage(status(true), 'Shamal');
      expect(Object.values(out.burstTyres).some(Boolean)).toBe(false);
      expect(out.doors.frontLeft).toBe('damaged');
      expect(out.lightsBroken.frontLeft).toBe(true);
    });
  });
});
