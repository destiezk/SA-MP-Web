import { describe, expect, it } from 'vitest';

import type { InputState } from '../input/input-state';

import { driverControls } from '../plugins/mp/local-player-sync';
import { DriverInputPolicy } from './driver-input-policy';
import {
  vehicleManualEntryAllowed,
  vehicleParameterOverride,
  vehiclePropulsionEnabled,
} from './vehicle-parameter-policy';

describe('server vehicle parameter policy', () => {
  describe('negative cases', () => {
    it('distinguishes explicit off from signed unset and absent params', () => {
      expect(vehicleParameterOverride(0)).toBe(false);
      for (const value of [-1, null, undefined, NaN, 2, 255]) {
        expect(vehicleParameterOverride(value)).toBeNull();
      }
      expect(vehiclePropulsionEnabled({ engine: 0 })).toBe(false);
      expect(vehiclePropulsionEnabled({ engine: 0 }, true)).toBe(false);
    });

    it('rejects manual entry for a locked engine-off car independently of propulsion', () => {
      const params = Object.freeze({ doors: 1, engine: 0 });
      expect(vehicleManualEntryAllowed(params)).toBe(false);
      expect(vehiclePropulsionEnabled(params)).toBe(false);
      expect(params).toEqual({ doors: 1, engine: 0 });
    });

    it('does not turn an unset engine into an enabled engine when the supplied ordinary behavior is off', () => {
      for (const params of [null, undefined, { engine: -1 }]) {
        expect(vehiclePropulsionEnabled(params, false)).toBe(false);
      }
    });
  });

  describe('positive cases', () => {
    it('uses the latest explicit engine state and returns to the supplied unset fallback without retaining an override', () => {
      const sequence = [-1, 0, 1, 0, -1];
      expect(sequence.map((engine) => vehiclePropulsionEnabled({ engine }))).toEqual([true, false, true, false, true]);
      expect(vehicleParameterOverride(1)).toBe(true);
      expect(vehiclePropulsionEnabled({ engine: 1 }, false)).toBe(true);
    });

    it('unlocks manual entry on the latest off or unset door state independently of engine state', () => {
      const sequence = [1, 0, 1, -1];
      expect(sequence.map((doors) => vehicleManualEntryAllowed({ doors }))).toEqual([false, true, false, true]);
      expect(vehicleManualEntryAllowed(null)).toBe(true);
      expect(vehicleManualEntryAllowed(undefined)).toBe(true);
      const engineOffUnlocked = { doors: 0, engine: 0 };
      expect(vehicleManualEntryAllowed(engineOffUnlocked)).toBe(true);
    });

    it('keeps implemented native acceleration, reverse/service brake, steering and handbrake intent while propulsion is off', () => {
      const policy = new DriverInputPolicy();
      const input: InputState = {
        consumeLook: () => ({ x: 0, y: 0 }),
        consumeZoom: () => 0,
        isActive: (action) => action === 'jump' || action === 'enterExit',
        move: () => ({ x: -1, y: 1 }),
      };
      const context = { canDrive: true, canLean: false, driver: true, enabled: true, seated: true };
      expect(vehiclePropulsionEnabled({ engine: 0 })).toBe(false);
      const accelerating = policy.read(input, context);
      expect(accelerating).toMatchObject({ exit: true, handbrake: true, steerInput: -1, throttle: 1 });
      expect(driverControls(accelerating)).toEqual({ keys: 8 | 16 | 128, leftRight: 0xff80, upDown: 0 });
      const braking = policy.read({ ...input, move: () => ({ x: 1, y: -1 }) }, context);
      expect(braking).toMatchObject({ exit: true, handbrake: true, steerInput: 1, throttle: -1 });
      expect(driverControls(braking)).toEqual({ keys: 16 | 32 | 128, leftRight: 128, upDown: 0 });
    });
  });
});
