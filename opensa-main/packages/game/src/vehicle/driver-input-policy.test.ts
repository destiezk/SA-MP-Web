import { describe, expect, it } from 'vitest';

import type { Action, InputState } from '../input/input-state';
import type { DriverInputContext } from './driver-input-policy';

import { DriverInputPolicy } from './driver-input-policy';

function input(x = 0, y = 0, actions: Action[] = []): InputState {
  return {
    consumeLook: () => ({ x: 0, y: 0 }),
    consumeZoom: () => 0,
    isActive: (action) => actions.includes(action),
    move: () => ({ x, y }),
  };
}

const ENABLED: DriverInputContext = { canDrive: true, canLean: true, driver: true, enabled: true, seated: true };

describe('driver input permission and held-input release', () => {
  describe('negative cases', () => {
    it('neutralizes disabled input and keeps held throttle, steering, lean, handbrake and exit blocked on re-enable', () => {
      const policy = new DriverInputPolicy();
      const held = input(-1, 1, ['enterExit', 'jump', 'leanForward']);
      expect(policy.read(held, { ...ENABLED, enabled: false })).toEqual({
        enabled: false,
        exit: false,
        handbrake: false,
        horn: false,
        lean: 0,
        steerInput: 0,
        throttle: 0,
      });
      expect(policy.read(held, ENABLED)).toEqual({
        enabled: true,
        exit: false,
        handbrake: false,
        horn: false,
        lean: 0,
        steerInput: 0,
        throttle: 0,
      });
    });

    it('does not turn passenger or non-seated controls into propulsion or a held brake', () => {
      for (const context of [
        { ...ENABLED, canDrive: false },
        { ...ENABLED, seated: false },
      ]) {
        const policy = new DriverInputPolicy();
        expect(policy.read(input(1, 1, ['jump', 'leanForward']), context)).toEqual({
          enabled: true,
          exit: false,
          handbrake: false,
          horn: false,
          lean: 0,
          steerInput: 0,
          throttle: 0,
        });
      }
    });

    it('does not infer horn from on-foot weapon, crouch or sprint actions', () => {
      const policy = new DriverInputPolicy();
      expect(policy.read(input(0, 0, ['aim', 'crouch', 'fire', 'run']), ENABLED)).toEqual({
        enabled: true,
        exit: false,
        handbrake: false,
        horn: false,
        lean: 0,
        steerInput: 0,
        throttle: 0,
      });
    });

    it('does not report bike lean from car controls or propagate nonfinite axes', () => {
      const policy = new DriverInputPolicy();
      expect(policy.read(input(Infinity, NaN, ['leanForward']), { ...ENABLED, canLean: false })).toEqual({
        enabled: true,
        exit: false,
        handbrake: false,
        horn: false,
        lean: 0,
        steerInput: 0,
        throttle: 0,
      });
    });
  });

  describe('positive cases', () => {
    it('re-arms each released control independently while the other disabled-held controls remain blocked', () => {
      const policy = new DriverInputPolicy();
      policy.read(input(-1, 1, ['jump', 'leanForward']), { ...ENABLED, enabled: false });
      policy.read(input(-1, 1, ['leanForward']), ENABLED); // release only Space
      expect(policy.read(input(-1, 1, ['jump', 'leanForward']), ENABLED)).toMatchObject({
        handbrake: true,
        lean: 0,
        steerInput: 0,
        throttle: 0,
      });
      policy.read(input(0, 1), ENABLED); // release steering, lean and Space
      expect(policy.read(input(1, 1, ['leanBack']), ENABLED)).toMatchObject({
        handbrake: false,
        horn: false,
        lean: -1,
        steerInput: 1,
        throttle: 0,
      });
      policy.read(input(), ENABLED);
      expect(policy.read(input(-0.5, 0.75, ['enterExit', 'jump', 'leanForward']), ENABLED)).toEqual({
        enabled: true,
        exit: true,
        handbrake: true,
        horn: false,
        lean: 1,
        steerInput: -0.5,
        throttle: 0.75,
      });
    });

    it('allows a genuinely changed axis direction after the disabled-held direction was released', () => {
      const policy = new DriverInputPolicy();
      policy.read(input(-1, 1), { ...ENABLED, enabled: false });
      expect(policy.read(input(1, -1), ENABLED)).toMatchObject({ steerInput: 1, throttle: -1 });
    });

    it('retains ordinary exit permission when health prevents driving, without treating repair as control re-enable', () => {
      const policy = new DriverInputPolicy();
      const held = input(0, 1, ['enterExit']);
      expect(policy.read(held, { ...ENABLED, canDrive: false })).toMatchObject({ exit: true, throttle: 0 });
      expect(policy.read(held, ENABLED)).toMatchObject({ exit: true, throttle: 1 });
    });

    it('cancels opposing lean actions and clamps real analog values', () => {
      const policy = new DriverInputPolicy();
      expect(policy.read(input(-4, 3, ['leanForward', 'leanBack']), ENABLED)).toMatchObject({
        lean: 0,
        steerInput: -1,
        throttle: 1,
      });
    });
  });
});
