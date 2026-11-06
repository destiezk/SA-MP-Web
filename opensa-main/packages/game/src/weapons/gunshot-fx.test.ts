import { describe, expect, it } from 'vitest';

import {
  distanceSquared,
  firesGunshotFx,
  GUNSHOT_FX_RANGE_SQ,
  GUNSHOT_SMOKE_EMISSION_S,
  gunshotFxPlan,
} from './gunshot-fx';

/** SA-MP / eWeaponType ids whose FireInstantHit jump-table slot reaches TriggerGunshot (exe 0x741334/0x741348). */
const REACHES_TRIGGER = [22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 34, 38];

describe('firesGunshotFx (CWeapon::FireInstantHit dispatch 0x740C72-0x740D8F)', () => {
  describe('negative cases', () => {
    it.each([0, 1, 4, 5, 8, 9, 16, 17, 18, 33, 35, 36, 37, 39, 40, 41, 42, 43, 46])(
      'weapon %i never reaches TriggerGunshot (melee, thrown, rocket, flamethrower, area-effect, camera, country rifle)',
      (weaponId) => {
        expect(firesGunshotFx(weaponId)).toBe(false);
      },
    );

    it.each([-1, 1.5, Number.NaN, 1000])('rejects the invalid id %s', (weaponId) => {
      expect(firesGunshotFx(weaponId)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it.each(REACHES_TRIGGER)('weapon %i reaches TriggerGunshot', (weaponId) => {
      expect(firesGunshotFx(weaponId)).toBe(true);
    });
  });
});

describe('gunshotFxPlan (Fx_c::TriggerGunshot 0x4A0DE0)', () => {
  const near = { cameraDistanceSq: 100, hasModelGunflash: true };

  describe('negative cases', () => {
    it.each([1, 4, 18, 37, 41, 42, 43])('weapon %i gets neither smoke nor flash', (weaponId) => {
      expect(gunshotFxPlan({ ...near, hasModelGunflash: false, weaponId })).toEqual({ flash: false, smoke: false });
    });

    it('draws nothing beyond the 625 squared metre camera gate', () => {
      expect(
        gunshotFxPlan({ cameraDistanceSq: GUNSHOT_FX_RANGE_SQ + 0.01, hasModelGunflash: false, weaponId: 22 }),
      ).toEqual({
        flash: false,
        smoke: false,
      });
    });

    it('draws nothing for a non-finite distance', () => {
      expect(gunshotFxPlan({ cameraDistanceSq: Number.NaN, hasModelGunflash: false, weaponId: 22 })).toEqual({
        flash: false,
        smoke: false,
      });
    });

    it('does NOT create the gunflash system when the shooter has the model gunflash frame (doGunflash = 0)', () => {
      expect(gunshotFxPlan({ ...near, weaponId: 22 })).toEqual({ flash: false, smoke: true });
    });
  });

  describe('positive cases', () => {
    it('draws smoke exactly at the gate distance', () => {
      expect(gunshotFxPlan({ cameraDistanceSq: GUNSHOT_FX_RANGE_SQ, hasModelGunflash: true, weaponId: 29 }).smoke).toBe(
        true,
      );
    });

    it('adds the gunflash system only for a shooter without a model gunflash frame', () => {
      expect(gunshotFxPlan({ ...near, hasModelGunflash: false, weaponId: 24 })).toEqual({ flash: true, smoke: true });
    });

    it('uses the authored gunsmoke emission window', () => {
      expect(GUNSHOT_SMOKE_EMISSION_S).toBe(0.2);
    });
  });
});

describe('distanceSquared', () => {
  describe('negative cases', () => {
    it('is not the plain distance', () => {
      expect(distanceSquared([0, 0, 0], [3, 4, 0])).not.toBe(5);
    });
  });

  describe('positive cases', () => {
    it('returns the squared euclidean distance', () => {
      expect(distanceSquared([1, 2, 3], [4, 6, 3])).toBe(25);
    });
  });
});
