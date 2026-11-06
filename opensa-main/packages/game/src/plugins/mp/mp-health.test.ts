import { describe, expect, it } from 'vitest';

import { loadWeaponIndex } from '../../weapons/weapon-info';
import { MpHealth, sampDamageByWeaponId } from './mp-health';

describe('sampDamageByWeaponId', () => {
  describe('does not invent damage', () => {
    it('omits SA-MP ids with no weapon.dat row (the bounded fallback has no silenced pistol)', () => {
      const damage = sampDamageByWeaponId(loadWeaponIndex(null));

      expect(damage[23]).toBeUndefined();
      expect(damage[999]).toBeUndefined();
    });
  });

  describe('maps synced weapon ids to weapon.dat damage × 0.33', () => {
    it('colt45/mp5 25 → 8.25, deagle 140 → 46.2 (the 0.3.7 values)', () => {
      const damage = sampDamageByWeaponId(loadWeaponIndex(null));

      expect(damage[22]).toBeCloseTo(8.25);
      expect(damage[24]).toBeCloseTo(46.2);
      expect(damage[29]).toBeCloseTo(8.25);
    });
  });
});

describe('MpHealth', () => {
  describe('ignores what must not hurt', () => {
    it('unknown weapon ids apply no damage', () => {
      const health = new MpHealth({ 22: 8.25 });
      expect(health.applyHit(4711)).toBe(0);
      expect(health.health()).toBe(100);
    });

    it('dead players take no further damage', () => {
      const health = new MpHealth({ 24: 46.2 });
      health.applyHit(24);
      health.applyHit(24);
      health.applyHit(24); // overkill
      expect(health.isDead()).toBe(true);
      expect(health.applyHit(24)).toBe(0);
      expect(health.health()).toBe(0);
    });
  });

  describe('victim-side combat', () => {
    it('accumulates relayed hits to death and resets on respawn', () => {
      const health = new MpHealth(sampDamageByWeaponId(loadWeaponIndex(null)));

      expect(health.applyHit(22)).toBeCloseTo(8.25); // shot 1: 100 → 91.75
      expect(health.health()).toBeCloseTo(91.75);
      expect(health.applyHit(24)).toBeCloseTo(46.2); // deagle: 91.75 → 45.55
      expect(health.applyHit(24)).toBeCloseTo(45.55); // clamped to the remainder → dead
      expect(health.health()).toBe(0);
      expect(health.isDead()).toBe(true);

      health.respawn();
      expect(health.health()).toBe(100);
      expect(health.isDead()).toBe(false);
    });

    it('applies an explicit aggregated shotgun damage instead of the per-shot table value', () => {
      const health = new MpHealth({ 22: 8.25, 25: 3.3 });

      expect(health.applyHit(25, 3, 3.3 * 12)).toBeCloseTo(39.6); // 12 pellets × 10 × 0.33
      expect(health.health()).toBeCloseTo(60.4);
      // Invalid overrides hurt nothing; undefined falls back to the table value.
      expect(health.applyHit(25, 3, Number.NaN)).toBe(0);
      expect(health.applyHit(25, 3, 0)).toBe(0);
      expect(health.applyHit(25, 3)).toBeCloseTo(3.3);
    });

    it('treats a remainder below one HP as lethal (ComputeWillKillPed 0x4B3210), armour overflow included', () => {
      const health = new MpHealth({});

      health.setArmour(50);
      expect(health.applyHit(0, 3, 30)).toBeCloseTo(30); // armour 50 → 20, health untouched
      expect(health.health()).toBe(100);
      expect(health.applyHit(0, 3, 69.5)).toBeCloseTo(69.5); // armour empties, 49.5 overflows → 50.5
      expect(health.health()).toBeCloseTo(50.5);
      expect(health.applyHit(0, 3, 8.7)).toBeCloseTo(8.7); // remainder 41.8 stays alive above one
      expect(health.health()).toBeCloseTo(41.8);
      expect(health.applyHit(0, 3, 41)).toBeCloseTo(41.8); // remainder 0.8 < 1 → dead, full loss reported
      expect(health.health()).toBe(0);
      expect(health.isDead()).toBe(true);
    });
  });
});

describe('MpHealth absolute health and armour', () => {
  describe('negative cases', () => {
    it('ignores non-finite authoritative values without changing existing health or armour', () => {
      const health = new MpHealth({ 22: 8.25 });
      health.setHealth(40);
      health.setArmour(25);
      for (const invalid of [NaN, Infinity, -Infinity]) {
        health.setHealth(invalid);
        health.setArmour(invalid);
      }
      expect(health.health()).toBe(40);
      expect(health.armour()).toBe(25);
    });

    it('ignores invalid, nonpositive or unknown hit damage and invalid body parts', () => {
      const health = new MpHealth({ 22: 8.25, 23: NaN, 24: Infinity, 25: -5, 26: 0 });
      health.setArmour(50);
      for (const weapon of [23, 24, 25, 26, 999]) expect(health.applyHit(weapon)).toBe(0);
      for (const part of [NaN, Infinity, 0, 2, 3.5, 10]) expect(health.applyHit(22, part)).toBe(0);
      expect(health.health()).toBe(100);
      expect(health.armour()).toBe(50);
    });

    it('does not spend armour or revive a zero-health player when armour RPCs arrive', () => {
      const health = new MpHealth({ 22: 8.25 });
      health.setHealth(0);
      health.setArmour(70);
      expect(health.isDead()).toBe(true);
      expect(health.applyHit(22)).toBe(0);
      expect(health.armour()).toBe(70);
    });

    it('clamps negative absolute values to zero', () => {
      const health = new MpHealth({});
      health.setHealth(-1);
      health.setArmour(-1);
      expect(health.health()).toBe(0);
      expect(health.armour()).toBe(0);
      expect(health.isDead()).toBe(true);
    });
  });

  describe('positive cases', () => {
    it('absorbs ordinary gun damage in armour before changing health', () => {
      const health = new MpHealth({ 22: 8.25 });
      health.setHealth(60);
      health.setArmour(20);
      expect(health.applyHit(22)).toBe(8.25);
      expect(health.health()).toBe(60);
      expect(health.armour()).toBe(11.75);
    });

    it('applies armour overflow against the actual under-100 health value', () => {
      const health = new MpHealth({ 24: 46.2 });
      health.setHealth(40);
      health.setArmour(20);
      expect(health.applyHit(24)).toBeCloseTo(46.2);
      expect(health.armour()).toBe(0);
      expect(health.health()).toBeCloseTo(13.8);
      expect(health.isDead()).toBe(false);
    });

    it('caps reported combined loss at remaining armour plus health on a lethal hit', () => {
      const health = new MpHealth({ 24: 46.2 });
      health.setHealth(8);
      health.setArmour(5);
      expect(health.applyHit(24)).toBe(13);
      expect(health.health()).toBe(0);
      expect(health.armour()).toBe(0);
      expect(health.isDead()).toBe(true);
      expect(health.applyHit(24)).toBe(0);
    });

    it('uses absolute subsequent health and armour RPC values without retaining historical damage', () => {
      const health = new MpHealth({ 22: 8.25 });
      health.setHealth(40);
      health.applyHit(22);
      expect(health.health()).toBe(31.75);
      health.setHealth(80);
      health.setArmour(5);
      health.applyHit(22);
      expect(health.health()).toBe(76.75);
      health.setArmour(50);
      health.applyHit(22);
      expect(health.health()).toBe(76.75);
      expect(health.armour()).toBe(41.75);
    });

    it.each([3, 4, 5, 6, 7, 8, 9])('protects gun body part %i without a head or limb bypass/multiplier', (bodypart) => {
      const health = new MpHealth({ 22: 8.25 });
      health.setHealth(40);
      health.setArmour(20);
      expect(health.applyHit(22, bodypart)).toBe(8.25);
      expect(health.health()).toBe(40);
      expect(health.armour()).toBe(11.75);
    });

    it.each([53, 54])('preserves native armour bypass for an explicitly supplied environmental cause %i', (weapon) => {
      const health = new MpHealth({ [weapon]: 10 });
      health.setArmour(20);
      expect(health.applyHit(weapon)).toBe(10);
      expect(health.health()).toBe(90);
      expect(health.armour()).toBe(20);
    });

    it('preserves finite server values above 100 and heals a dead player authoritatively', () => {
      const health = new MpHealth({ 22: 8.25 });
      health.setHealth(0);
      health.setArmour(250.5);
      expect(health.isDead()).toBe(true);
      health.setHealth(500.5);
      expect(health.isDead()).toBe(false);
      health.applyHit(22);
      expect(health.health()).toBe(500.5);
      expect(health.armour()).toBe(242.25);
    });

    it('reports the actual lethal fall loss when its native response leaves less than one HP', () => {
      const health = new MpHealth({});
      health.setHealth(20);
      health.setArmour(50);
      expect(health.applyHit(54, 3, 19.5)).toBe(20);
      expect(health.health()).toBe(0);
      expect(health.armour()).toBe(50);
      health.setHealth(20);
      expect(health.applyHit(54, 3, 19)).toBe(19);
      expect(health.health()).toBe(1);
      expect(health.isDead()).toBe(false);
    });

    it('resets to 100 health and zero armour on respawn', () => {
      const health = new MpHealth({ 22: 8.25 });
      health.setHealth(0);
      health.setArmour(50);
      health.respawn();
      expect(health.health()).toBe(100);
      expect(health.armour()).toBe(0);
      expect(health.isDead()).toBe(false);
    });
  });
});
