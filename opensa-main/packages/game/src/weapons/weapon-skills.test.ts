import { PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';

import type { GameEvents } from '../events/events.global';
import type { Action, InputState } from '../input';
import type { Config } from '../interfaces/config.interface';
import type { WeaponIndex } from './weapon-info';

import { EventBus } from '../events/event-bus';
import { loadWeaponIndex, lookupWeapon } from './weapon-info';
import { lookupWeaponForSkillLevel, selectWeaponSkill, weaponSkillType } from './weapon-skills';
import { WeaponSlotState } from './weapon-state';
import { WeaponSystem } from './weapon-system';

const TEXT = [
  '$ PISTOL INSTANT_HIT 25 30 346 -1 2 colt45 17 25 0.25 0.05 0.09 0 0 0.75 1 6 17 6 6 16 6 99 3033',
  '$ PISTOL INSTANT_HIT 30 35 346 -1 2 colt45 17 25 0.25 0.05 0.09 1 40 1 1 6 15 6 6 15 6 99 3033',
  '$ PISTOL INSTANT_HIT 35 35 346 -1 2 colt45pro 34 25 0.25 0.05 0.09 2 999 1.25 1 6 18 6 6 17 6 99 3833',
  '$ PISTOL INSTANT_HIT 30 35 346 -1 2 colt_cop 17 25 0 0 0 3 5000 1 1 6 15 6 6 15 6 99 7031',
  '$ COUNTRYRIFLE INSTANT_HIT 55 100 357 -1 6 sniper 1 75 0.7 -0.05 0.2 1 300 1 1.2 6 17 7 6 17 7 99 A008',
].join('\n');
const INDEX = loadWeaponIndex(TEXT);
const STD = lookupWeapon(INDEX, 'PISTOL')!;
const PRO = lookupWeapon(INDEX, 'PISTOL', 'pro')!;

function harness(weapons: WeaponIndex = INDEX): { clock: { now: number }; held: Set<Action>; system: WeaponSystem } {
  const clock = { now: 0 };
  const held = new Set<Action>();
  const input: InputState = {
    consumeLook: () => ({ x: 0, y: 0 }),
    consumeZoom: () => 0,
    isActive: (action) => held.has(action),
    move: () => ({ x: 0, y: 0 }),
  };
  const system = new WeaponSystem({
    camera: new PerspectiveCamera(),
    config: { gameState: 'play' } as unknown as Config,
    events: new EventBus<GameEvents>(),
    input,
    now: (): number => clock.now,
    physics: { raycast: (): null => null },
    weapons,
  });

  return { clock, held, system };
}

describe('native weapon stat selection', () => {
  describe('negative cases', () => {
    it('does not use STD requiredStat as the poor/std boundary, choose COP, or infer missing stats', () => {
      expect(lookupWeaponForSkillLevel(INDEX, 'PISTOL')?.skill).toBe('std');
      expect(lookupWeaponForSkillLevel(INDEX, 'PISTOL', 1)?.skill).toBe('std');
      expect(lookupWeaponForSkillLevel(INDEX, 'PISTOL', 39)?.skill).toBe('std');
      expect(lookupWeaponForSkillLevel(INDEX, 'PISTOL', 5000)?.skill).toBe('pro');
      expect(lookupWeaponForSkillLevel(INDEX, 'PISTOL', NaN)?.skill).toBe('std');
      expect(lookupWeaponForSkillLevel(INDEX, 'UNKNOWN', 1000)).toBeNull();
      expect(weaponSkillType('toString')).toBeNull();
      expect(weaponSkillType('__proto__')).toBeNull();
      expect(lookupWeaponForSkillLevel(INDEX, 'COUNTRYRIFLE', 0)?.skill).toBe('std');
      expect(lookupWeaponForSkillLevel(loadWeaponIndex(null), 'PISTOL', 0)?.skill).toBe('std');
    });
    it('rejects malformed RPC stats without changing current profile or held stats', () => {
      const { system } = harness();
      system.grant('PISTOL', 50);
      for (const [type, level] of [
        [-1, 0],
        [11, 0],
        [0.5, 1],
        [0, -1],
        [0, NaN],
        [0, Infinity],
        [0, 65536],
      ])
        expect(system.setSkillLevel(type, level)).toBe(false);
      expect(system.skillLevelsSnapshot()).toEqual([]);
      expect(system.presentation().info?.skill).toBe('std');
    });
  });

  describe('positive cases', () => {
    it('exposes native animation loop timing and all selected gameplay fields', () => {
      expect(STD).toMatchObject({
        crouchFireSeconds: 0.2,
        crouchLoopStartSeconds: 0.2,
        fireSeconds: 0.2,
        loopStartSeconds: 0.2,
        requiredStat: 40,
      });
      expect(STD.loopEndSeconds).toBeCloseTo(0.494);
      expect(PRO.crouchLoopEndSeconds).toBeCloseTo(0.554);
      const { system } = harness();
      system.grant('PISTOL', 50);
      system.setSkillLevel(0, 999);
      expect(system.presentation().info).toMatchObject({
        accuracy: 1.25,
        animGroup: 'colt45pro',
        clip: 34,
        damage: 25,
        fireDelayMs: 354,
        range: 35,
        reloadMs: 2000,
        skill: 'pro',
        targetRange: 35,
      });
    });
    it('uses inclusive native poor/pro boundaries with pro taking precedence', () => {
      expect(selectWeaponSkill(INDEX, 'PISTOL', 0)).toBe('poor');
      expect(selectWeaponSkill(INDEX, 'PISTOL', 998)).toBe('std');
      expect(selectWeaponSkill(INDEX, 'PISTOL', 999)).toBe('pro');
      const overlapping = new Map([
        [
          'PISTOL',
          new Map([
            ['poor' as const, { ...STD, requiredStat: 1000 }],
            ['pro' as const, PRO],
          ]),
        ],
      ]);
      expect(selectWeaponSkill(overlapping, 'PISTOL', 999)).toBe('pro');
    });
    it('maps the eleven SA-MP skill types including shared UZI/TEC9 and rifle aliases', () => {
      expect(
        [
          'PISTOL',
          'PISTOL_SILENCED',
          'DESERT_EAGLE',
          'SHOTGUN',
          'SAWNOFF',
          'SPAS12',
          'MICRO_UZI',
          'MP5',
          'AK47',
          'M4',
          'SNIPERRIFLE',
        ].map(weaponSkillType),
      ).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(weaponSkillType('TEC9')).toBe(6);
      expect(weaponSkillType('COUNTRYRIFLE')).toBe(10);
      expect(weaponSkillType('MINIGUN')).toBeNull();
    });
  });
});

describe('skill profile state continuity', () => {
  describe('negative cases', () => {
    it('does not refill a grown clip, lose overflow on shrink, or reset an accepted shot cooldown', () => {
      const slot = new WeaponSlotState(STD);
      slot.grant(50);
      expect(slot.fire(0)).toBe('fired');
      slot.setInfo(PRO, 1);
      expect([slot.clip, slot.reserve]).toEqual([16, 33]);
      expect(slot.fire(STD.fireDelayMs - 1)).toBe('rateLimited');
      expect(slot.fire(STD.fireDelayMs)).toBe('fired');
      slot.setInfo({ ...STD, clip: 7 }, STD.fireDelayMs + 1);
      expect([slot.clip, slot.reserve]).toEqual([7, 41]);
      expect(slot.fire(STD.fireDelayMs + PRO.fireDelayMs - 1)).toBe('rateLimited');
    });
    it('does not bypass the original shot deadline by regranting during an automatic reload', () => {
      const slot = new WeaponSlotState({ ...STD, clip: 1, fireDelayMs: 2000, reloadMs: 400 });
      slot.grant(2);
      expect(slot.fire(0)).toBe('fired');
      slot.grant(1);
      expect(slot.fire(1)).toBe('rateLimited');
      expect(slot.fire(1999)).toBe('rateLimited');
      expect(slot.fire(2000)).toBe('fired');
    });
  });

  describe('positive cases', () => {
    it('preserves the committed reload start/deadline/duration and total ammo across a row change', () => {
      const slot = new WeaponSlotState(STD);
      slot.grant(50);
      slot.fire(0);
      slot.startReload(100);
      slot.setInfo(PRO, 400);
      expect(slot.reloadState(400)).toEqual({ durationMs: 1000, endsAtMs: 1100, remainingMs: 700, startedAtMs: 100 });
      expect(slot.clip + slot.reserve).toBe(49);
      slot.update(1100);
      expect([slot.clip, slot.reserve]).toEqual([34, 15]);
    });
    it('preserves skill and holstered state after native machine-pistol slot replacement', () => {
      const aliases = new Map(
        ['MICRO_UZI', 'TEC9'].map((name) => [
          name,
          new Map([...INDEX.get('PISTOL')!].map(([skill, info]) => [skill, { ...info, name, slot: 4 }])),
        ]),
      );
      const { system } = harness(aliases);
      system.grant('MICRO_UZI', 50);
      system.grant('TEC9', 60);
      system.equip('TEC9');
      system.setSkillLevel(6, 999);
      expect(system.weaponName).toBe('TEC9');
      expect(system.presentation().info?.skill).toBe('pro');
      expect(system.slotsSnapshot()).toEqual([{ clip: 17, name: 'TEC9', reserve: 93 }]);
      expect(system.equip('MICRO_UZI')).toBe(false);
      expect(system.presentation().info?.skill).toBe('pro');
      system.unequip();
      system.setSkillLevel(6, 0);
      expect(system.weaponName).toBeNull();
      system.equip('TEC9');
      expect(system.presentation().info?.skill).toBe('poor');
    });
    it('uses held stats for future grants, preserves stats through weapon reset and restores STD explicitly', () => {
      const { system } = harness();
      system.setSkillLevel(0, 999);
      system.grant('PISTOL', 50);
      expect(system.presentation().info?.skill).toBe('pro');
      expect(system.slotsSnapshot()[0].clip).toBe(34);
      system.clearWeapons();
      system.grant('PISTOL', 50);
      expect(system.presentation().info?.skill).toBe('pro');
      system.resetSkillLevels();
      expect(system.presentation().info?.skill).toBe('std');
      expect(system.slotsSnapshot()[0]).toEqual({ clip: 17, name: 'PISTOL', reserve: 33 });
    });
    it('publishes accepted-shot sequence and real-time reload progress without replaying rejected fire', () => {
      const { clock, held, system } = harness();
      system.grant('PISTOL', 50);
      held.add('aim');
      held.add('fire');
      system.update();
      expect(system.presentation()).toMatchObject({ acceptedShotSequence: 1, aiming: true, lastAcceptedShotMs: 0 });
      clock.now = 1;
      system.update();
      expect(system.presentation().acceptedShotSequence).toBe(1);
      held.delete('fire');
      held.add('reload');
      clock.now = 100;
      system.update();
      clock.now = 450;
      expect(system.presentation()).toMatchObject({
        nowMs: 450,
        reloadDurationMs: 1000,
        reloading: true,
        reloadRemainingMs: 650,
      });
      system.setSkillLevel(0, 999);
      expect(system.presentation()).toMatchObject({
        acceptedShotSequence: 1,
        level: 999,
        reloadRemainingMs: 650,
        skillType: 0,
      });
      system.setEnabled(false);
      expect(system.presentation()).toMatchObject({ aiming: false, enabled: false });
    });
  });
});
