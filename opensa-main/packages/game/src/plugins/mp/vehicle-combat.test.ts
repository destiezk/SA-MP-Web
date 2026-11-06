import { describe, expect, it } from 'vitest';

import { loadWeaponIndex, lookupWeapon } from '../../weapons/weapon-info';
import {
  applyDriverVehicleBullet,
  AutomobileBurn,
  driverVehicleCombatKind,
  driverVehicleCombatModel,
  vehicleBulletDamage,
} from './vehicle-combat';

// STD rows from the installed original weapon.dat; fallbacks contain only three guns.
const extraRows = [
  '$ M4 INSTANT_HIT 45 90 356 -1 5 rifle 50 30 0.74 -0.04 0.13 1 200 0.65 1.0 6 10 7 6 10 7 99 7011',
  '$ SHOTGUN INSTANT_HIT 35 40 349 -1 3 shotgun 1 10 0.82 -0.02 0.25 1 200 1.2 1.1 6 38 7 6 40 7 20 2011',
  '$ SAWNOFF INSTANT_HIT 30 35 350 -1 3 sawnoff 2 10 0.56 0 0.15 1 200 0.8 1.1 6 15 6 6 15 6 30 3033',
  '$ SPAS12 INSTANT_HIT 40 40 351 -1 3 buddy 7 15 0.75 -0.06 0.22 1 200 1.8 1.0 6 16 7 6 16 7 35 7011',
].join('\n');

describe('ordinary driver automobile gun damage', () => {
  describe('negative cases', () => {
    it('does not invent damage for unknown, non-instant or pellet weapons', () => {
      const weapons = loadWeaponIndex(null);
      expect(vehicleBulletDamage(null)).toBeNull();
      for (const name of ['SHOTGUN', 'SAWNOFF', 'SPAS12', 'RLAUNCHER', 'UNARMED'])
        expect(vehicleBulletDamage(lookupWeapon(weapons, name))).toBeNull();
      const pistol = lookupWeapon(weapons, 'PISTOL');
      expect(pistol).not.toBeNull();
      expect(vehicleBulletDamage({ ...pistol!, damage: NaN })).toBeNull();
      expect(vehicleBulletDamage({ ...pistol!, fireType: 'PROJECTILE' })).toBeNull();
      for (const name of ['SHOTGUN', 'SAWNOFF', 'SPAS12']) {
        const shotgun = lookupWeapon(loadWeaponIndex(extraRows), name);
        expect(shotgun).not.toBeNull();
        expect(vehicleBulletDamage(shotgun)).toBeNull();
      }
    });

    it('does not offer the ordinary-car damage policy to invalid or known special models', () => {
      for (const id of [399, 612, 432, 441, 564, NaN, 411.5]) expect(driverVehicleCombatModel(id)).toBe(false);
    });

    it('keeps bikes, bicycles, boats, helicopters and unsupported kinds out of the automobile damage policy', () => {
      for (const kind of ['bike', 'bicycle', 'boat', 'heli', 'unsupported', undefined] as const)
        expect(driverVehicleCombatKind(kind)).toBe(false);
    });

    it('honors native local-player bullet immunity below the burning threshold', () => {
      expect(applyDriverVehicleBullet(249.99, 25)).toBeNull();
      expect(applyDriverVehicleBullet(0, 25)).toBeNull();
      expect(applyDriverVehicleBullet(-10, 25)).toBeNull();
      expect(applyDriverVehicleBullet(NaN, 25)).toBeNull();
      expect(applyDriverVehicleBullet(1000, Infinity)).toBeNull();
      expect(applyDriverVehicleBullet(1000, 0)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('uses raw weapon.dat body damage rather than the ped 0.33 factor', () => {
      const weapons = loadWeaponIndex(null);
      expect(vehicleBulletDamage(lookupWeapon(weapons, 'PISTOL'))).toBe(25);
      expect(vehicleBulletDamage(lookupWeapon(weapons, 'DESERT_EAGLE'))).toBe(140);
      expect(vehicleBulletDamage(lookupWeapon(loadWeaponIndex(extraRows), 'M4'))).toBe(30);
      expect(driverVehicleCombatModel(411)).toBe(true);
      expect(driverVehicleCombatModel(560)).toBe(true);
      expect(applyDriverVehicleBullet(1000, 25)).toEqual({ health: 975, lethal: false, loss: 25 });
    });

    it('treats a quad like an automobile: the native type is AUTOMOBILE and the quad model id is in range', () => {
      expect(driverVehicleCombatKind('quad')).toBe(true);
      expect(driverVehicleCombatKind('car')).toBe(true);
      expect(driverVehicleCombatModel(471)).toBe(true);
    });

    it('accepts exactly250 HP and clamps a single lethal hit to available health', () => {
      expect(applyDriverVehicleBullet(250, 140)).toEqual({ health: 110, lethal: false, loss: 140 });
      expect(applyDriverVehicleBullet(250, 999)).toEqual({ health: 0, lethal: true, loss: 250 });
      expect(applyDriverVehicleBullet(5000, 30)?.health).toBe(4970);
    });
  });
});

describe('ordinary automobile burn-to-explosion', () => {
  describe('negative cases', () => {
    it('does not burn at250 HP, without authority, or on invalid time deltas', () => {
      const burn = new AutomobileBurn();
      expect(burn.advance(250, 6000, true)).toEqual({ burningMs: 0, exploded: false, health: 250 });
      expect(burn.advance(100, 6000, false)).toEqual({ burningMs: 0, exploded: false, health: 100 });
      for (const delta of [NaN, Infinity, -1, 0])
        expect(burn.advance(100, delta, true)).toEqual({ burningMs: 0, exploded: false, health: 100 });
    });

    it('does not treat an authoritative zero-health replacement as immediate destruction', () => {
      const burn = new AutomobileBurn();
      expect(burn.advance(0, 0, true)).toEqual({ burningMs: 0, exploded: false, health: 0 });
      expect(burn.advance(0, 5000, true)).toEqual({ burningMs: 5000, exploded: false, health: 0 });
    });

    it('invalidates a timer on negative or nonfinite vehicle health', () => {
      for (const health of [-1, NaN, Infinity]) {
        const burn = new AutomobileBurn();
        burn.advance(200, 4900, true);
        expect(burn.advance(health, 1000, true).exploded).toBe(false);
        expect(burn.advance(200, 200, true).burningMs).toBe(200);
      }
    });

    it('does not cross a new authority or a repaired vehicle with an old burn timer', () => {
      const burn = new AutomobileBurn();
      burn.advance(200, 4900, true);
      burn.advance(1000, 100, true);
      expect(burn.advance(200, 200, true).exploded).toBe(false);
      burn.advance(200, 4900, false);
      expect(burn.advance(200, 200, true).burningMs).toBe(200);
      burn.reset();
      expect(burn.advance(200, 200, true).burningMs).toBe(200);
    });
  });

  describe('positive cases', () => {
    it('keeps current health until strictly more than5000 simulation milliseconds', () => {
      const burn = new AutomobileBurn();
      expect(burn.advance(225, 2500.9, true)).toEqual({ burningMs: 2500, exploded: false, health: 225 });
      expect(burn.advance(225, 2500.9, true)).toEqual({ burningMs: 5000, exploded: false, health: 225 });
      expect(burn.advance(225, 1, true)).toEqual({ burningMs: 5001, exploded: true, health: 0 });
      expect(burn.advance(0, 16, true)).toEqual({ burningMs: 5001, exploded: false, health: 0 });
    });

    it('uses later authoritative low-health replacements without restarting the timer', () => {
      const burn = new AutomobileBurn();
      burn.advance(100, 4000, true);
      expect(burn.advance(200, 1001, true)).toEqual({ burningMs: 5001, exploded: true, health: 0 });
      expect(burn.advance(0, 16, true).burningMs).toBe(5001);
    });

    it('keeps a burn running when ordinary synchronized health drops from225 to zero', () => {
      const burn = new AutomobileBurn();
      burn.advance(225, 4000, true);
      expect(burn.advance(0, 1000, true)).toEqual({ burningMs: 5000, exploded: false, health: 0 });
      expect(burn.advance(0, 1, true)).toEqual({ burningMs: 5001, exploded: true, health: 0 });
    });

    it('reports a zero-health burn explosion once and permits a fresh burn after repair', () => {
      const burn = new AutomobileBurn();
      expect(burn.advance(0, 5001, true)).toEqual({ burningMs: 5001, exploded: true, health: 0 });
      for (let frame = 0; frame < 4; frame++)
        expect(burn.advance(0, 5001, true)).toEqual({ burningMs: 5001, exploded: false, health: 0 });
      expect(burn.advance(250, 16, true)).toEqual({ burningMs: 0, exploded: false, health: 250 });
      expect(burn.advance(0, 5000, true)).toEqual({ burningMs: 5000, exploded: false, health: 0 });
      expect(burn.advance(0, 1, true)).toEqual({ burningMs: 5001, exploded: true, health: 0 });
    });
  });
});
