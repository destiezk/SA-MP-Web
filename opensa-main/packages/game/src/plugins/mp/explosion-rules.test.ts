import type { CreateExplosion } from '@samp-web/netcode/index.js';

import { describe, expect, it } from 'vitest';

import {
  EXPLOSION_TYPE_MAX,
  explosionFxCullDistance,
  explosionFxSystem,
  explosionMakesSound,
  explosionSoundGain,
  isKnownExplosionType,
  planExplosion,
} from './explosion-rules';

const at = (type: number, x = 0, y = 0, z = 0): Parameters<typeof planExplosion>[0] => ({
  radius: 10,
  type,
  vec: { x, y, z },
});

describe('explosion rules', () => {
  describe('negative cases', () => {
    it('rejects types outside the vanilla 0..12 switch', () => {
      for (const type of [-1, 13, 14, 255, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(isKnownExplosionType(type)).toBe(false);
        expect(explosionFxSystem(type)).toBeNull();
        expect(explosionMakesSound(type)).toBe(false);
      }
    });

    it('draws nothing for MINE (8) and OBJECT (9), which the native code leaves sound-only', () => {
      expect(explosionFxSystem(8)).toBeNull();
      expect(explosionFxSystem(9)).toBeNull();
      expect(explosionMakesSound(8)).toBe(true);
      expect(explosionMakesSound(9)).toBe(true);
    });

    it('plans nothing at all for a non-finite position', () => {
      for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        expect(planExplosion(at(4, bad, 0, 0))).toStrictEqual({
          culled: false,
          sound: false,
          soundGain: 1,
          system: null,
        });
        expect(planExplosion(at(4, 0, bad, 0)).system).toBeNull();
        expect(planExplosion(at(4, 0, 0, bad)).sound).toBe(false);
      }
    });

    it('plans no FX and no sound for an unknown type (13)', () => {
      expect(planExplosion(at(13))).toStrictEqual({ culled: false, sound: false, soundGain: 1, system: null });
    });

    it('culls the FX beyond the authored distance but keeps the sound', () => {
      const far = planExplosion(at(4, 300, 0, 0), [0, 0, 0]);
      expect(far.culled).toBe(true);
      expect(far.system).toBe('explosion_medium');
      expect(far.sound).toBe(true);
      expect(planExplosion(at(12, 120, 0, 0), [0, 0, 0]).culled).toBe(true); // tiny: 100 m
    });

    it('never culls a sound-only type or an explosion without a listener', () => {
      expect(planExplosion(at(8, 9999, 0, 0), [0, 0, 0]).culled).toBe(false);
      expect(planExplosion(at(4, 9999, 0, 0)).culled).toBe(false);
    });

    it('does not scale the visual by the wire radius', () => {
      expect(planExplosion({ ...at(4), radius: 0 })).toStrictEqual(planExplosion({ ...at(4), radius: 500 }));
    });
  });

  describe('positive cases', () => {
    it('accepts the decoded RPC 79 payload as-is (the shape the host passes)', () => {
      const wire: CreateExplosion = { radius: 10, type: 12, vec: { x: 1, y: 2, z: 3 } };
      expect(planExplosion(wire, [1, 2, 3])).toStrictEqual({
        culled: false,
        sound: true,
        soundGain: 1,
        system: 'explosion_tiny',
      });
    });

    it('maps each handled type to the system AddExplosion creates', () => {
      expect(Array.from({ length: EXPLOSION_TYPE_MAX + 1 }, (_, type) => explosionFxSystem(type))).toStrictEqual([
        'explosion_small', // 0 GRENADE
        'explosion_molotov', // 1
        'explosion_small', // 2 ROCKET
        'explosion_small', // 3 WEAK_ROCKET
        'explosion_medium', // 4 CAR
        'explosion_medium', // 5 QUICK_CAR
        'explosion_large', // 6 BOAT
        'explosion_large', // 7 AIRCRAFT
        null, // 8 MINE
        null, // 9 OBJECT
        'explosion_large', // 10 TANK_FIRE
        'explosion_small', // 11 SMALL
        'explosion_tiny', // 12 RC_VEHICLE
      ]);
    });

    it('plays the sample for every handled type', () => {
      for (let type = 0; type <= EXPLOSION_TYPE_MAX; type += 1) {
        expect(explosionMakesSound(type)).toBe(true);
      }
    });

    it('drops the molotov sample by 36 dB and leaves every other type at unity', () => {
      expect(explosionSoundGain(1)).toBeCloseTo(0.0158489, 6);
      for (const type of [0, 2, 4, 6, 8, 12]) {
        expect(explosionSoundGain(type)).toBe(1);
      }
    });

    it('keeps the FX when the listener is inside the authored cull distance', () => {
      expect(planExplosion(at(4, 200, 0, 0), [0, 0, 0])).toStrictEqual({
        culled: false,
        sound: true,
        soundGain: 1,
        system: 'explosion_medium',
      });
      expect(explosionFxCullDistance('explosion_tiny')).toBe(100);
      expect(explosionFxCullDistance('explosion_large')).toBe(255);
    });

    it('measures the cull distance in 3-D', () => {
      expect(planExplosion(at(0, 0, 0, 260), [0, 0, 0]).culled).toBe(true);
      expect(planExplosion(at(0, 0, 0, 250), [0, 0, 0]).culled).toBe(false);
    });
  });
});
