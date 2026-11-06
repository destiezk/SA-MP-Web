import { describe, expect, it } from 'vitest';

import type { Action, InputState } from '../../input/input-state';
import type { DriverInput } from '../../vehicle/driver-input-policy';

import {
  driverControls,
  driverDriveByKeys,
  footControls,
  heliYawKeys,
  nativeVelocity,
  padAxis,
} from './local-player-sync';

function driver(overrides: Partial<DriverInput> = {}): DriverInput {
  return {
    enabled: true,
    exit: false,
    handbrake: false,
    horn: false,
    lean: 0,
    steerInput: 0,
    throttle: 0,
    ...overrides,
  };
}

function input(x: number, y: number, actions: Action[] = []): InputState {
  return {
    consumeLook: () => ({ x: 0, y: 0 }),
    consumeZoom: () => 0,
    isActive: (action) => actions.includes(action),
    move: () => ({ x, y }),
  };
}

describe('local player wire state', () => {
  describe('negative cases', () => {
    it('clears script-disabled controls instead of advertising held fire or movement', () => {
      expect(footControls(input(1, 1, ['aim', 'crouch', 'fire', 'jump', 'run']), false)).toEqual({
        keys: 0,
        leftRight: 0,
        upDown: 0,
      });
    });

    it('sanitizes nonfinite physical values and clamps only pad axes', () => {
      expect(nativeVelocity([NaN, Infinity, -Infinity])).toEqual({ x: 0, y: 0, z: 0 });
      expect(padAxis(NaN)).toBe(0);
      expect(padAxis(-3)).toBe(0xff80);
      expect(padAxis(3)).toBe(128);
    });
  });

  describe('positive cases', () => {
    it('keeps swimming movement and ascent controls when only weapon use is suspended', () => {
      expect(footControls(input(0, 1, ['aim', 'fire', 'jump', 'run']), true, false)).toEqual({
        keys: 40,
        leftRight: 0,
        upDown: 0xff80,
      });
    });

    it('converts SI speed to native frame units without another axis conversion', () => {
      expect(nativeVelocity([5, -2.5, 10])).toEqual({ x: 0.1, y: -0.05, z: 0.2 });
      expect(nativeVelocity([0, 0, 0])).toEqual({ x: 0, y: 0, z: 0 });
    });

    it('encodes native forward/left signs, partial analog values and neutral', () => {
      expect(footControls(input(-1, 1), true)).toEqual({ keys: 0, leftRight: 0xff80, upDown: 0xff80 });
      expect(footControls(input(1, -1), true)).toEqual({ keys: 0, leftRight: 128, upDown: 128 });
      expect(footControls(input(0.5, 0), true)).toEqual({ keys: 0, leftRight: 64, upDown: 0 });
      expect(footControls(input(0, 0), true)).toEqual({ keys: 0, leftRight: 0, upDown: 0 });
    });

    it('reports actual held action bits without inventing sticky crouch or an accepted shot', () => {
      expect(footControls(input(0, 0, ['aim', 'crouch', 'fire', 'jump', 'run']), true).keys).toBe(174);
      expect(footControls(input(0, 0, ['aim']), true).keys).toBe(128);
      expect(footControls(input(0, 0, ['crouch']), true).keys).toBe(2);
    });
  });
});

describe('native driver control sync', () => {
  describe('negative cases', () => {
    it('clears all intent when permission is unavailable, independently of vehicle authority', () => {
      expect(
        driverControls(driver({ enabled: false, exit: true, handbrake: true, lean: 1, steerInput: -1, throttle: 1 })),
      ).toEqual({ keys: 0, leftRight: 0, upDown: 0 });
    });

    it('does not encode throttle as the unrelated steering-up/down axis', () => {
      expect(driverControls(driver({ throttle: 1 }))).toEqual({ keys: 8, leftRight: 0, upDown: 0 });
      expect(driverControls(driver({ throttle: -1 }))).toEqual({ keys: 32, leftRight: 0, upDown: 0 });
      expect(driverControls(driver({ lean: -Infinity, steerInput: Infinity, throttle: NaN }))).toEqual({
        keys: 0,
        leftRight: 0,
        upDown: 0,
      });
    });
  });

  describe('positive cases', () => {
    it('reports actual accelerate/brake, steering, handbrake and exit independently', () => {
      expect(driverControls(driver({ exit: true, handbrake: true, steerInput: -1, throttle: 1 }))).toEqual({
        keys: 152,
        leftRight: 0xff80,
        upDown: 0,
      });
      expect(driverControls(driver({ handbrake: true, steerInput: 0.5, throttle: -1 }))).toEqual({
        keys: 160,
        leftRight: 64,
        upDown: 0,
      });
      expect(driverControls(driver())).toEqual({ keys: 0, leftRight: 0, upDown: 0 });
    });

    it('uses native bike-lean pad signs independently of propulsion and preserves partial steering', () => {
      expect(driverControls(driver({ lean: 1, steerInput: -0.25, throttle: 0.5 }))).toEqual({
        keys: 8,
        leftRight: 0xffe0,
        upDown: 0xff80,
      });
      expect(driverControls(driver({ lean: -1 }))).toEqual({ keys: 0, leftRight: 0, upDown: 128 });
    });
  });
});

describe('heliYawKeys', () => {
  describe('negative cases', () => {
    it('sends no look key for a centred or non-finite rudder', () => {
      expect(heliYawKeys(0)).toBe(0);
      expect(heliYawKeys(Number.NaN)).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('maps the rudder to SA-MP KEY_LOOK_RIGHT (64) / KEY_LOOK_LEFT (256)', () => {
      expect(heliYawKeys(1)).toBe(64);
      expect(heliYawKeys(-1)).toBe(256);
    });
  });
});

describe('driverDriveByKeys', () => {
  describe('negative cases', () => {
    it('sends no fire key without fire intent or without a drive-by context', () => {
      expect(driverDriveByKeys({ fire: false }, true)).toBe(0);
      expect(driverDriveByKeys({ fire: true }, false)).toBe(0);
    });

    it('never adds the 128 aim/handbrake bit', () => {
      expect(driverDriveByKeys({ fire: true }, true) & 128).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('sends KEY_FIRE (4) alongside the existing driver keys', () => {
      expect(
        driverControls(driver({ steerInput: 1, throttle: 1 })).keys | driverDriveByKeys({ fire: true }, true),
      ).toBe(12);
    });
  });
});
