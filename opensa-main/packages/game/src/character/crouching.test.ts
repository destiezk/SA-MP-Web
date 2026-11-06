import { describe, expect, it } from 'vitest';

import { CROUCH_BACKWARD_SPEED, CROUCH_FORWARD_SPEED, CrouchingController, crouchLocomotion } from './crouching';

describe('CrouchingController', () => {
  describe('negative cases', () => {
    it('consumes blocked key presses instead of queueing a later crouch', () => {
      const duck = new CrouchingController();
      for (const reason of ['airborne', 'swimming', 'seated', 'dead', 'frozen', 'scripted-movement']) {
        duck.reset();
        duck.step(true, reason);
        duck.step(true, null);
        expect(duck.snapshot().active).toBe(false);
      }
    });

    it('cannot enter while running, and lifecycle reset consumes a held key', () => {
      const duck = new CrouchingController();
      duck.step(true, null, true);
      expect(duck.snapshot()).toEqual({ active: false, eligible: false, reason: 'running' });
      duck.step(false, null);
      duck.step(true, null);
      expect(duck.snapshot().active).toBe(true);
      duck.reset(true);
      duck.step(true, null);
      expect(duck.snapshot().active).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('toggles only on a fresh press and stays crouched when sprint is subsequently held', () => {
      const duck = new CrouchingController();
      duck.step(true, null);
      for (let i = 0; i < 180; i++) duck.step(true, null, true);
      expect(duck.snapshot().active).toBe(true);
      duck.step(false, null);
      duck.step(true, null);
      expect(duck.snapshot().active).toBe(false);
    });

    it('uses actual native ped clips and measured mean root speeds', () => {
      expect(crouchLocomotion(0)).toEqual({ clip: 'weapon_crouch', playback: 1 });
      expect(crouchLocomotion(CROUCH_FORWARD_SPEED)).toEqual({ clip: 'guncrouchfwd', playback: 1 });
      expect(crouchLocomotion(CROUCH_BACKWARD_SPEED, true)).toEqual({ clip: 'guncrouchbwd', playback: 1 });
      expect(crouchLocomotion(0.2).playback).toBe(0.6);
    });
  });
});
