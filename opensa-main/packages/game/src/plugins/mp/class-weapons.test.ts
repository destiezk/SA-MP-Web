import type { ClassInfo } from '@samp-web/client/samp-session.js';

import { PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';

import type { GameEvents } from '../../events/events.global';
import type { InputState } from '../../input';
import type { Config } from '../../interfaces/config.interface';

import { EventBus } from '../../events/event-bus';
import { NON_FIREARM_WEAPONS } from '../../weapons/non-firearm-weapons';
import { loadWeaponIndex, lookupWeapon, parseWeaponDat } from '../../weapons/weapon-info';
import { WeaponSystem } from '../../weapons/weapon-system';
import {
  classWeaponGrants,
  resetClassWeapons,
  SAMP_NON_FIREARM_BY_ID,
  SAMP_WEAPON_BY_ID,
  sampNonFirearmSlot,
  sampWeaponId,
  sampWeaponName,
  SpawnArmedWeaponGate,
} from './class-weapons';
import { MpHealth, sampDamageByWeaponId } from './mp-health';

/**
 * REAL SA 1.0 `weapon.dat` STD rows (copied from the user's own data file) — one
 * per gun family. The token test below proves every id in {@link SAMP_WEAPON_BY_ID}
 * names a row the parser actually yields AND that `WeaponSystem.grant`'s default
 * STD lookup finds it (a wrong token like `SILENCED` instead of `PISTOL_SILENCED`
 * would fail both and silently never grant).
 */
const WEAPON_DAT = [
  '$ PISTOL\t\t\tINSTANT_HIT\t30.0 35.0\t346\t-1\t\t2\tcolt45\t\t17\t 25\t\t0.25  0.05  0.09\t1  40\t1.0  1.0 \t 6 15  6     6 15  6  99\t3033',
  '$ PISTOL_SILENCED\tINSTANT_HIT\t30.0 35.0\t347\t-1\t\t2\tsilenced\t17\t 40\t\t0.40  0.05  0.15\t1  500\t1.25 1.2 \t 6 18  6\t 6 18  6  40\t7011',
  '$ DESERT_EAGLE\t\tINSTANT_HIT\t30.0 35.0\t348\t-1\t\t2\tpython\t\t7\t 140\t0.41  0.03  0.12    1  200\t1.0\t1.2 \t 6 30  7     6 28  7  40\t7011',
  '$ SHOTGUN\t\t\tINSTANT_HIT\t35.0 40.0\t349\t-1\t\t3\tshotgun\t\t1\t 10\t\t0.82 -0.02  0.25    1  200\t1.2\t1.1 \t 6 38  7\t 6 40  7  20\t2011',
  '$ SAWNOFF\t\t\tINSTANT_HIT\t30.0 40.0\t350\t-1\t\t3\tsawnoff\t\t2\t 10\t\t0.56  0.0   0.15    1  200\t0.8\t1.1 \t 6 15  6\t 6 15  6  30\t3033',
  '$ SPAS12\t\t\tINSTANT_HIT\t40.0 40.0\t351\t-1\t\t3\tbuddy\t\t7\t 15\t\t0.75 -0.06  0.22    1  200\t1.8\t1.0 \t 6 16  7\t 6 16  7  35\t7001',
  '$ MICRO_UZI\t\t\tINSTANT_HIT\t30.0 35.0\t352\t-1\t\t4\tcolt45\t\t50\t 20\t\t0.25  0.0   0.11    1  50\t1.05 1.0 \t 6 10  6\t 6 10  6  99\t3033',
  '$ TEC9\t\t\t\tINSTANT_HIT\t30.0 35.0\t372\t-1\t\t4\tcolt45\t\t50\t 20\t\t0.45 -0.05  0.11    1  50\t1.05 1.0 \t11 15 12\t 6 11  7  99\t3033',
  '$ MP5\t\t\t\tINSTANT_HIT\t40.0 45.0\t353\t-1\t\t4\tuzi\t\t\t30\t 25\t\t0.51 -0.01  0.20    1  250\t1.0\t1.3 \t 6  9  7\t 6  9  6  30\t7011',
  '$ AK47\t\t\t\tINSTANT_HIT\t45.0 70.0\t355\t-1\t\t5\trifle\t\t30\t 30\t\t0.78 -0.06  0.13    1  200\t0.50 1.0 \t 6 10  7\t 6 10  7  99\t7001',
  '$ M4\t\t\t\tINSTANT_HIT\t45.0 90.0\t356\t-1\t\t5\trifle\t\t50\t 30\t\t0.74 -0.04  0.13    1  200\t0.65 1.0 \t 6 10  7\t 6 10  7  99\t7001',
  '$ COUNTRYRIFLE\t\tINSTANT_HIT\t55.0 100.0\t357\t-1\t\t6\tsniper\t\t1\t 75\t\t0.7  -0.05  0.2\t\t1  300\t1.0\t 1.2 \t 6 17  7\t 6 17  7  99\tA008',
  '$ SNIPERRIFLE\t\tINSTANT_HIT\t50.0 100.0\t358\t-1\t\t6\tsniper\t\t1\t 125\t0.7  -0.05  0.2 \t1  300\t1.0\t 1.0 \t 6 17  7\t6  17  7  99\tA014',
  '$ MINIGUN\t\t\tINSTANT_HIT\t65.0 75.0\t362\t-1\t\t7\tflame\t\t500\t 140\t1.15  0.0   0.40    1  0\t1.0\t 1.0 \t11 12 11\t11 12 11\t 35\t238',
  '$ GRENADE\t\t\tPROJECTILE\t30.0 40.0\t342\t-1\t\t8\tgrenade\t\t1\t 75\t\t0.0   0.0   0.0\t\t1  0\t1.0\t 1.0\t 0 99  6\t 0 99  8  99\t100\t\t\t0.25 -1.0 800.0\t 1.0',
  '$ TEARGAS\t\t\tPROJECTILE\t30.0 40.0\t343\t-1\t\t8\tgrenade\t\t1\t 75\t\t0.0   0.0   0.0\t\t1  0\t1.0\t 1.0 \t 0 99  6  \t 0 99 10  99\t100\t\t\t0.25 -1.0 800.0\t 1.0',
  '$ MOLOTOV\t\t\tPROJECTILE\t30.0 40.0\t344\t-1\t\t8\tgrenade\t\t1\t 75\t\t0.0   0.0   0.0\t\t1  0\t1.0\t 1.0 \t 0 99  6\t 0 99  8  99\t100\t\t\t0.25 -1.0 2000.0 5.0',
  '$ RLAUNCHER\t\t\tPROJECTILE\t50.0 55.0\t359\t-1\t\t7\trocket\t\t1\t 75\t\t0.42  0.0   0.05    1  0\t1.0\t 1.0 \t11 19 12\t14 99 15  99\t48214',
  '$ RLAUNCHER_HS\t\tPROJECTILE\t50.0 55.0\t360\t-1\t\t7\trocket\t\t1\t 75\t\t0.42  0.0   0.05    1  0\t1.0\t 1.0 \t11 19 12\t14 99 15  99\t48214',
  '$ FTHROWER\t\t\tAREA_EFFECT\t4.0  5.1\t361\t-1\t\t7\tflame\t\t500\t 25\t\t0.98  0.0   0.40    1  0\t1.0\t 1.0 \t11 12 11\t11 12 11  35\t30238\t\t0.5  0.0075 1000.0\t 2.0',
  '$ SATCHEL_CHARGE\tPROJECTILE\t30.0 40.0\t363\t364\t\t8\tgrenade\t\t1\t 75\t\t0.0   0.0   0.0\t\t1  0\t1.0\t 1.0 \t 0 99  6\t 0 99  9  99\t100\t\t\t0.25 -1.0 800.0\t 1.0',
  '$ DETONATOR\t\t\tUSE\t\t\t25.0 25.0\t364\t-1\t\t12\tnull\t\t1\t 0\t\t0.0   0.0   0.13    1  0\t1.0\t 1.0 \t 0 10  3  \t 0 10  3  99\t0',
  '$ SPRAYCAN\t\t\tAREA_EFFECT\t4.0  6.1\t365\t-1\t\t9\tspraycan\t500\t 1\t\t0.20  0.0   -0.1    1  0\t1.0\t 1.0 \t12 58 13\t11 58 13  99\t0431\t\t0.05  0.5    1000.0\t 0.01',
  '$ EXTINGUISHER\t\tAREA_EFFECT\t10.0 10.1\t366\t-1\t\t9\tflame\t\t500\t 1\t\t0.45  0.10  0.15    1  0\t1.0\t 1.0 \t11 12 11\t11 12 11  35\t0038\t\t0.1   0.5    1000.0\t 0.01',
  '$ CAMERA\t\t\tCAMERA\t\t70.0 100.0\t367\t-1\t\t9\trifle\t\t36\t 0\t\t0.0   -0.0  -0.0    1  0\t1.0\t 1.0 \t10 99 11\t14 99 15   0\t4',
  '$ NIGHTVISION\t\tUSE\t\t\t70.0 100.0\t368\t-1\t\t11\tgoggles\t\t0\t 0\t\t0.0   -0.0  -0.0    1  0\t1.0\t 1.0 \t10 99 11\t14 99 15   0\t0',
  '$ INFRARED\t\t\tUSE\t\t\t70.0 100.0\t369\t-1\t\t11\tgoggles\t\t0\t 0\t\t0.0   -0.0  -0.0    1  0\t1.0\t 1.0 \t10 99 11\t14 99 15   0\t0',
  'ENDWEAPONDATA',
].join('\n');

/** Build one class-selection reply exactly as the session relays it (verbatim + classId). */
function classInfoOf(weapons: number[], ammos: number[]): ClassInfo {
  return {
    Ammos: ammos,
    classId: 5,
    CustomModelID: 0,
    IsDL: false,
    ModelID: 287,
    Selectable: 1,
    Spawn: { x: -279.9328, y: 2166.9966, z: 106.6839 },
    TeamID: 255,
    Unknown1: 0,
    Weapons: weapons,
    ZAngle: 269.1425,
  };
}

/** Input with nothing pressed — the integration case only needs the HUD update tick. */
const idleInput: InputState = {
  consumeLook: () => ({ x: 0, y: 0 }),
  consumeZoom: () => 0,
  isActive: () => false,
  move: () => ({ x: 0, y: 0 }),
};

describe('supported gun identity across grants, sync and victim damage', () => {
  describe('negative cases', () => {
    it('does not assign firearm identities or damage to melee, thrown, projectile or unknown weapons', () => {
      const damage = sampDamageByWeaponId(loadWeaponIndex(WEAPON_DAT));
      for (const name of ['FIST', 'ROCKET', 'SILENCED', '', 'toString', '__proto__']) {
        expect(sampWeaponId(name)).toBeUndefined();
      }
      for (const id of [0, 4, 16, 18, 35, 36, 37, 39, 999]) {
        expect(SAMP_WEAPON_BY_ID[id]).toBeUndefined();
        expect(damage[id]).toBeUndefined();
      }
    });

    it('ignores a non-hitscan row even if a modified data file reuses a supported gun token', () => {
      const index = loadWeaponIndex(WEAPON_DAT.replace(/INSTANT_HIT/g, 'PROJECTILE'));
      expect(sampDamageByWeaponId(index)).toEqual({});
    });
  });

  describe('positive cases', () => {
    it('round-trips all fourteen grantable native gun tokens into outgoing SA-MP identities', () => {
      expect(Object.keys(SAMP_WEAPON_BY_ID).map(Number)).toEqual([
        22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 38,
      ]);
      for (const [id, token] of Object.entries(SAMP_WEAPON_BY_ID)) {
        expect(sampWeaponId(token)).toBe(Number(id));
        expect(classWeaponGrants(classInfoOf([sampWeaponId(token)!], [60]))).toEqual([{ ammo: 60, name: token }]);
      }
    });

    it.each([
      [23, 'PISTOL_SILENCED', 13.2],
      [25, 'SHOTGUN', 3.3],
      [26, 'SAWNOFF', 3.3],
      [27, 'SPAS12', 4.95],
      [28, 'MICRO_UZI', 6.6],
      [30, 'AK47', 9.9],
      [31, 'M4', 9.9],
      [32, 'TEC9', 6.6],
      [33, 'COUNTRYRIFLE', 24.75],
      [34, 'SNIPERRIFLE', 41.25],
      [38, 'MINIGUN', 46.2],
    ])('applies id %i (%s) damage from its actual STD weapon.dat row', (id, token, expected) => {
      const health = new MpHealth(sampDamageByWeaponId(loadWeaponIndex(WEAPON_DAT)));
      expect(sampWeaponId(token)).toBe(id);
      expect(health.applyHit(id)).toBeCloseTo(expected);
      expect(health.health()).toBeCloseTo(100 - expected);
    });
  });
});

describe('classWeaponGrants', () => {
  describe('negative cases', () => {
    it('yields nothing for a fist-only class (all zero slots)', () => {
      expect(classWeaponGrants(classInfoOf([0, 0, 0], [0, 0, 0]))).toEqual([]);
    });

    it('skips zero slots and ids weapon.dat has no gun row for (melee/unknown)', () => {
      expect(classWeaponGrants(classInfoOf([0, 999, 26], [0, 1, 42]))).toEqual([{ ammo: 42, name: 'SAWNOFF' }]);
    });

    it('ignores a shorter ammo array (missing slots read as 0, never undefined)', () => {
      expect(classWeaponGrants(classInfoOf([25], []))).toEqual([{ ammo: 0, name: 'SHOTGUN' }]);
    });
  });

  describe('positive cases', () => {
    it('derby class 5 (weapon 27, ammo 105) grants the combat shotgun', () => {
      expect(classWeaponGrants(classInfoOf([27, 0, 0], [105, 0, 0]))).toEqual([{ ammo: 105, name: 'SPAS12' }]);
    });

    it('keeps slot order for multi-weapon classes', () => {
      expect(classWeaponGrants(classInfoOf([22, 24, 0], [100, 50, 0]))).toEqual([
        { ammo: 100, name: 'PISTOL' },
        { ammo: 50, name: 'DESERT_EAGLE' },
      ]);
    });

    it('every mapped token names a REAL weapon.dat row (parses, and the STD lookup grant uses finds it)', () => {
      const names = new Set(parseWeaponDat(WEAPON_DAT).map((info) => info.name));
      const index = loadWeaponIndex(WEAPON_DAT);
      for (const [id, token] of Object.entries(SAMP_WEAPON_BY_ID)) {
        expect(names.has(token), `id ${id} -> ${token} absent from the parsed rows`).toBe(true);
        expect(lookupWeapon(index, token), `id ${id} -> ${token} has no STD variant`).not.toBeNull();
      }
    });

    it('every mapped firearm row is INSTANT_HIT (the only thing isHitscanGun depends on for guns)', () => {
      const index = loadWeaponIndex(WEAPON_DAT);
      for (const token of Object.values(SAMP_WEAPON_BY_ID)) {
        expect(lookupWeapon(index, token)?.fireType, token).toBe('INSTANT_HIT');
      }
    });

    it('the silenced id maps to the real PISTOL_SILENCED token (not "SILENCED")', () => {
      expect(SAMP_WEAPON_BY_ID[23]).toBe('PISTOL_SILENCED');
    });
  });
});

describe('WeaponSystem grant+equip (the canvas-host spawn wiring)', () => {
  it('replaces the offline debug set with class weapons synchronously — the HUD follows', () => {
    const events = new EventBus<GameEvents>();
    const hud: GameEvents['weapon-state'][] = [];
    events.on('weapon-state', (state) => hud.push(state));
    const system = new WeaponSystem({
      camera: new PerspectiveCamera(),
      config: { gameState: 'play' } as unknown as Readonly<Config>,
      events,
      input: idleInput,
      now: (): number => 0,
      physics: { raycast: (): null => null },
      random: (): number => 0,
      weapons: loadWeaponIndex(WEAPON_DAT),
    });

    system.grant('PISTOL', 100); // the offline debug grant (bootstrap — already selected)
    expect(system.weaponName).toBe('PISTOL');

    resetClassWeapons(system, classInfoOf([27, 0, 0], [105, 0, 0])); // derby class 5
    expect(system.slotsSnapshot().map((slot) => slot.name)).toEqual(['SPAS12']);
    system.update(); // one tick emits 'weapon-state' for the new selection

    expect(system.weaponName).toBe('SPAS12');
    expect(hud[hud.length - 1]?.name).toBe('SPAS12');
    expect(hud[hud.length - 1]?.clip).toBe(7); // the std row's clip (buddy … 7 15)
    expect(hud[hud.length - 1]?.reserve).toBe(98); // 105 granted − the 7 loaded
  });
});

function spawnWeaponSystem(): WeaponSystem {
  return new WeaponSystem({
    camera: new PerspectiveCamera(),
    config: { gameState: 'play' } as unknown as Readonly<Config>,
    events: new EventBus<GameEvents>(),
    input: idleInput,
    now: (): number => 0,
    physics: { raycast: (): null => null },
    weapons: loadWeaponIndex(WEAPON_DAT),
  });
}

describe('ordered class weapon reset', () => {
  describe('negative cases', () => {
    it.each([null, classInfoOf([0, 0, 0], [0, 0, 0])])(
      'clears demo grants even when the class has no firearm: %s',
      (info) => {
        const system = spawnWeaponSystem();
        system.grant('PISTOL', 100);
        system.grant('M4', 200);
        resetClassWeapons(system, info);
        expect(system.slotsSnapshot()).toEqual([]);
        expect(system.weaponName).toBeNull();
      },
    );
  });

  describe('positive cases', () => {
    it('starts each life with exact class ammo and removes previous-life pickups', () => {
      const system = spawnWeaponSystem();
      const info = classInfoOf([22, 0, 0], [50, 0, 0]);
      resetClassWeapons(system, info);
      system.grant('PISTOL', 15);
      system.grant('M4', 200);
      resetClassWeapons(system, info);
      expect(system.slotsSnapshot()).toEqual([{ clip: 17, name: 'PISTOL', reserve: 33 }]);
    });

    it('accepts the weapon fields of a later RPC68 spawn definition', () => {
      const system = spawnWeaponSystem();
      resetClassWeapons(system, classInfoOf([22, 0, 0], [50, 0, 0]));
      resetClassWeapons(system, { Ammos: [90, 0, 0], Weapons: [31, 0, 0] });
      expect(system.weaponName).toBe('M4');
      expect(system.slotsSnapshot()).toEqual([{ clip: 50, name: 'M4', reserve: 40 }]);
    });

    it('preserves ordered OnPlayerSpawn RPC22 replacements through later render frames', () => {
      const system = spawnWeaponSystem();
      resetClassWeapons(system, classInfoOf([22, 0, 0], [50, 0, 0]));
      // The server handles RPC52 after our synchronous spawn event, then sends
      // RPC22. No render-frame class grant may overwrite its replacement.
      system.grant('DESERT_EAGLE', 7);
      system.update();
      system.update();
      expect(system.weaponName).toBe('DESERT_EAGLE');
      expect(system.slotsSnapshot()).toEqual([{ clip: 7, name: 'DESERT_EAGLE', reserve: 0 }]);
      expect(system.equip('PISTOL')).toBe(false);
    });
  });
});

/**
 * The canvas-host armedWeapon wiring on one gate + one real WeaponSystem: on the
 * ordered spawn event the class weapon is armed and the gate primed; an incoming
 * RPC67 routes through `allowsEffect` first (0 → unequip, known id → equip). This
 * reproduces the observed open.mp spawn order — class grant (local) → RPC67 0
 * (server handshake, `player_pool.hpp` sends it BEFORE OnPlayerSpawn scripts) →
 * any script RPC67s — which used to leave the spawned player holstered.
 */
function applyArmedWeapon(gate: SpawnArmedWeaponGate, system: WeaponSystem, weapon: number): void {
  if (!gate.allowsEffect(weapon)) return;

  if (weapon === 0) {
    system.unequip();

    return;
  }
  const name = sampWeaponName(weapon);
  if (name !== undefined) system.equip(name);
}

describe('spawn handshake vs script armedWeapon (the spawn equip loss)', () => {
  describe('negative cases', () => {
    it('a script RPC67 0 after the handshake 0 still holsters (grants kept)', () => {
      const system = spawnWeaponSystem();
      const gate = new SpawnArmedWeaponGate();
      gate.beginLife(resetClassWeapons(system, classInfoOf([22, 0, 0], [100, 0, 0])));
      applyArmedWeapon(gate, system, 0); // the handshake reset — swallowed
      applyArmedWeapon(gate, system, 0); // a script's SetPlayerArmedWeapon(…, WEAPON_FIST)

      expect(system.weaponName).toBeNull();
      expect(system.slotsSnapshot().map((slot) => slot.name)).toEqual(['PISTOL']);
    });

    it('a fists-only class does not swallow a script RPC67 0', () => {
      const gate = new SpawnArmedWeaponGate();
      gate.beginLife(resetClassWeapons(spawnWeaponSystem(), classInfoOf([0, 0, 0], [0, 0, 0])));

      expect(gate.allowsEffect(0)).toBe(true);
    });

    it('a known-id RPC67 closes the handshake window, so a following 0 holsters', () => {
      const system = spawnWeaponSystem();
      const gate = new SpawnArmedWeaponGate();
      gate.beginLife(resetClassWeapons(system, classInfoOf([24, 25, 0], [50, 25, 0])));
      applyArmedWeapon(gate, system, 24); // /armed 24 — a real selection ends the window
      applyArmedWeapon(gate, system, 0);

      expect(system.weaponName).toBeNull();
      expect(system.slotsSnapshot().map((slot) => slot.name)).toEqual(['DESERT_EAGLE', 'SHOTGUN']);
    });
  });

  describe('positive cases', () => {
    it('the observed spawn order keeps the class pistol armed: grant+equip → RPC67 0 handshake', () => {
      const system = spawnWeaponSystem();
      const gate = new SpawnArmedWeaponGate();
      gate.beginLife(resetClassWeapons(system, classInfoOf([22, 0, 0], [100, 0, 0]))); // derby class 0
      applyArmedWeapon(gate, system, 0); // the server handshake's armedWeapon 0
      system.update(); // the HUD tick the probe sampled after spawn

      expect(system.weaponName).toBe('PISTOL');
      expect(system.hudState()).toEqual({ aiming: false, clip: 17, name: 'PISTOL', reloading: false, reserve: 83 });
    });

    it('a known-id RPC67 (like /armed 22) still equips after the swallowed handshake 0', () => {
      const system = spawnWeaponSystem();
      const gate = new SpawnArmedWeaponGate();
      gate.beginLife(resetClassWeapons(system, classInfoOf([22, 0, 0], [100, 0, 0])));
      applyArmedWeapon(gate, system, 0);
      applyArmedWeapon(gate, system, 22);

      expect(system.weaponName).toBe('PISTOL');
    });

    it('each new life re-primes the gate (respawn after a script holster)', () => {
      const system = spawnWeaponSystem();
      const gate = new SpawnArmedWeaponGate();
      gate.beginLife(resetClassWeapons(system, classInfoOf([22, 0, 0], [100, 0, 0])));
      applyArmedWeapon(gate, system, 0);
      applyArmedWeapon(gate, system, 0); // script holstered the first life
      expect(system.weaponName).toBeNull();

      gate.beginLife(resetClassWeapons(system, classInfoOf([22, 0, 0], [100, 0, 0])));
      applyArmedWeapon(gate, system, 0); // the new life's handshake 0

      expect(system.weaponName).toBe('PISTOL');
    });
  });
});

/** A real WeaponSystem whose E/Q keys the test presses (the weapon cycle after the spawn gate). */
function cyclingSystem(initiallyHeld: string[] = []): {
  system: WeaponSystem;
  tap: (action: 'nextWeapon' | 'prevWeapon') => void;
} {
  const held = new Set<string>(initiallyHeld);
  const system = new WeaponSystem({
    camera: new PerspectiveCamera(),
    config: { gameState: 'play' } as unknown as Readonly<Config>,
    events: new EventBus<GameEvents>(),
    input: { ...idleInput, isActive: (action): boolean => held.has(action) },
    now: (): number => 0,
    physics: { raycast: (): null => null },
    weapons: loadWeaponIndex(WEAPON_DAT),
  });
  const tap = (action: 'nextWeapon' | 'prevWeapon'): void => {
    held.add(action);
    system.update();
    held.delete(action);
    system.update();
  };

  return { system, tap };
}

describe('spawn gate with the native weapon cycle', () => {
  describe('negative cases', () => {
    it('does not swallow a script RPC67 0 and E from those fists re-arms the class weapon', () => {
      const { system, tap } = cyclingSystem();
      const gate = new SpawnArmedWeaponGate();
      gate.beginLife(resetClassWeapons(system, classInfoOf([22, 0, 0], [100, 0, 0])));
      applyArmedWeapon(gate, system, 0); // handshake, swallowed
      applyArmedWeapon(gate, system, 0); // script holster
      expect(system.weaponName).toBeNull();
      tap('nextWeapon');

      expect(system.weaponName).toBe('PISTOL');
    });

    it('a single held Q press (edge) steps to fists once and does not repeat', () => {
      const { system } = cyclingSystem(['prevWeapon']);
      const gate = new SpawnArmedWeaponGate();
      gate.beginLife(resetClassWeapons(system, classInfoOf([22, 0, 0], [100, 0, 0])));
      applyArmedWeapon(gate, system, 0);
      for (let frame = 0; frame < 5; frame += 1) system.update();

      expect(system.weaponName).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('the class weapon is armed after the handshake without any key, then E/Q cycle slot order with fists', () => {
      const { system, tap } = cyclingSystem();
      const gate = new SpawnArmedWeaponGate();
      gate.beginLife(resetClassWeapons(system, classInfoOf([25, 22, 0], [20, 100, 0]))); // shotgun listed first
      applyArmedWeapon(gate, system, 0);
      system.update();
      expect(system.weaponName).toBe('SHOTGUN');

      tap('prevWeapon');
      expect(system.weaponName).toBe('PISTOL'); // slot 2 below slot 3
      tap('prevWeapon');
      expect(system.weaponName).toBeNull(); // fists
      tap('prevWeapon');
      expect(system.weaponName).toBe('SHOTGUN'); // LEFT from fists starts at the top
      tap('nextWeapon');

      expect(system.weaponName).toBeNull(); // RIGHT past the last usable weapon wraps to fists
    });

    it('a respawn after cycling to fists re-arms the new life (gate re-primed)', () => {
      const { system, tap } = cyclingSystem();
      const gate = new SpawnArmedWeaponGate();
      gate.beginLife(resetClassWeapons(system, classInfoOf([22, 0, 0], [100, 0, 0])));
      applyArmedWeapon(gate, system, 0);
      tap('nextWeapon');
      expect(system.weaponName).toBeNull();

      gate.beginLife(resetClassWeapons(system, classInfoOf([22, 0, 0], [100, 0, 0])));
      applyArmedWeapon(gate, system, 0);

      expect(system.weaponName).toBe('PISTOL');
    });
  });
});

/**
 * 2026-10-23 non-firearm inventory (`weapon-inventory-2026-10-23 (historical report, removed)`): the 29 melee,
 * gift, thrown, heavy, area-effect, utility and parachute ids are accepted, held in the inventory, listed in
 * slot order and synced by id — but nothing fires, swings, throws or damages.
 */
describe('non-firearm weapon inventory (2026-10-23)', () => {
  const NON_FIREARM_IDS = [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 35, 36, 37, 39, 40, 41, 42, 43, 44, 45, 46,
  ];
  /** Fists (no grant) and the projectile bookkeeping rows 19-21: in neither id map. */
  const UNMAPPED_IDS = [0, 19, 20, 21];

  /** A real WeaponSystem with pressable actions that counts shots, built on the full weapon.dat sample. */
  function pressableSystem(index = loadWeaponIndex(WEAPON_DAT)): {
    held: Set<string>;
    shots: number;
    system: WeaponSystem;
    tap: (action: 'nextWeapon' | 'prevWeapon') => void;
  } {
    const held = new Set<string>();
    const system = new WeaponSystem({
      camera: new PerspectiveCamera(),
      config: { gameState: 'play' } as unknown as Readonly<Config>,
      events: new EventBus<GameEvents>(),
      input: { ...idleInput, isActive: (action): boolean => held.has(action) },
      now: (): number => 0,
      physics: { raycast: (): null => null },
      weapons: index,
    });
    const result = {
      held,
      shots: 0,
      system,
      tap: (action: 'nextWeapon' | 'prevWeapon'): void => {
        held.add(action);
        system.update();
        held.delete(action);
        system.update();
      },
    };
    system.hits.on('weaponShot', () => {
      result.shots += 1;
    });

    return result;
  }

  describe('negative cases', () => {
    it.each([...UNMAPPED_IDS, 47, 48, 99, -1, 1.5, Number.NaN])('id %s has no inventory token', (id) => {
      expect(sampWeaponName(id)).toBeUndefined();
      expect(sampNonFirearmSlot(id)).toBeUndefined();
      expect(classWeaponGrants(classInfoOf([id, 0, 0], [50, 0, 0]))).toEqual([]);
    });

    it('rejects prototype keys as ids and names', () => {
      expect(sampWeaponName('toString' as unknown as number)).toBeUndefined();
      expect(sampWeaponId('constructor')).toBeUndefined();
    });

    it('keeps the firearm-only map and victim damage free of every non-firearm id', () => {
      const damage = sampDamageByWeaponId(loadWeaponIndex(WEAPON_DAT));
      for (const id of NON_FIREARM_IDS) {
        expect(SAMP_WEAPON_BY_ID[id]).toBeUndefined();
        expect(damage[id]).toBeUndefined();
      }
    });

    it('skips only the unknown id of a mixed class (99 beside a real non-firearm and a gun)', () => {
      expect(classWeaponGrants(classInfoOf([99, 4, 26], [5, 1, 42]))).toEqual([
        { ammo: 1, name: 'KNIFE' },
        { ammo: 42, name: 'SAWNOFF' },
      ]);
    });

    it('holds a knife without model, damage or ammo: fire and aim do nothing and spend nothing', () => {
      const { held, shots, system } = pressableSystem();
      expect(system.grant('KNIFE', 0)).toBe(true);
      held.add('fire');
      held.add('aim');
      for (let frame = 0; frame < 5; frame += 1) system.update();

      expect(system.weaponName).toBe('KNIFE');
      expect(system.isAiming).toBe(false);
      expect(system.hudState()).toEqual({ aiming: false, clip: 0, name: 'KNIFE', reloading: false, reserve: 0 });
      expect(shots).toBe(0);
      expect(system.presentation()).toMatchObject({ acceptedShotSequence: 0, aiming: false, lastAcceptedShotMs: null });
    });

    // SPRAYCAN/FTHROWER/EXTINGUISHER now spend ammunition locally (docs/weapon-area-ammo-2026-11-05; weapon-area-fire.test.ts).
    it.each(['GRENADE', 'RLAUNCHER', 'CAMERA', 'DETONATOR', 'NIGHTVISION'])(
      'holding %s never fires a hitscan shot or spends ammo with fire held',
      (name) => {
        const { held, system } = pressableSystem();
        let hits = 0;
        system.hits.on('weaponHit', () => (hits += 1));
        expect(system.grant(name, 20)).toBe(true);
        const before = system.slotsSnapshot();
        held.add('fire');
        for (let frame = 0; frame < 5; frame += 1) system.update();

        expect(system.weaponName).toBe(name);
        expect(hits).toBe(0);
        expect(system.presentation().acceptedShotSequence).toBe(0);
        expect(system.slotsSnapshot()).toEqual(before);
      },
    );

    it('a held non-firearm does not block the cycle with aim held and does not defer it with fire held', () => {
      const { held, system, tap } = pressableSystem();
      system.grant('KNIFE', 1);
      system.grant('PISTOL', 100);
      system.equip('KNIFE');
      held.add('aim');
      held.add('fire');
      tap('nextWeapon');

      expect(system.weaponName).toBe('PISTOL');
    });

    it('grants a thrown/special weapon only when weapon.dat has its row (fallback table: refused, nothing equipped)', () => {
      const system = pressableSystem(loadWeaponIndex(null)).system;
      expect(system.grant('GRENADE', 5)).toBe(false);
      expect(resetClassWeapons(system, classInfoOf([16, 0, 0], [5, 0, 0]))).toBeNull();
      expect(system.slotsSnapshot()).toEqual([]);
      expect(system.weaponName).toBeNull();
    });

    it('arms the first weapon the inventory actually accepted, not a refused one', () => {
      const system = pressableSystem(loadWeaponIndex(null)).system;

      expect(resetClassWeapons(system, classInfoOf([16, 4, 0], [5, 1, 0]))).toBe('KNIFE'); // grenade refused
      expect(system.weaponName).toBe('KNIFE');
      expect(resetClassWeapons(system, classInfoOf([16, 4, 22], [5, 1, 100]))).toBe('PISTOL'); // firearm first
    });

    it.each([
      ['[KNIFE, PISTOL, 0] still arms the pistol', [4, 22, 0], 'PISTOL'],
      ['[PISTOL, KNIFE, 0] arms the pistol', [22, 4, 0], 'PISTOL'],
      ['[GRENADE, KNIFE, MP5] arms the first firearm', [16, 4, 29], 'MP5'],
      ['[PISTOL, MP5, KNIFE] arms the first firearm', [22, 29, 4], 'PISTOL'],
      ['[KNIFE, 0, 0] has no firearm and arms the knife', [4, 0, 0], 'KNIFE'],
      ['[GRENADE, KNIFE, 0] has no firearm and arms the first non-firearm', [16, 4, 0], 'GRENADE'],
      ['[99, 4, 0] ignores the unknown id', [99, 4, 0], 'KNIFE'],
    ] as const)('class %s', (_title, weapons, expected) => {
      const { system } = pressableSystem();

      expect(resetClassWeapons(system, classInfoOf([...weapons], [50, 50, 50]))).toBe(expected);
      expect(system.weaponName).toBe(expected);
    });

    it('a class of only refused weapons arms nothing', () => {
      const { system } = pressableSystem(loadWeaponIndex(null));

      expect(resetClassWeapons(system, classInfoOf([16, 41, 0], [5, 5, 0]))).toBeNull();
      expect(system.weaponName).toBeNull();
    });

    it('RPC 21 then RPC 22 PARACHUTE then RPC 22 M4 leaves the M4 armed (a gun takes over a grant-selected non-firearm; real SA-MP U)', () => {
      const { system } = pressableSystem();
      const rpc22 = (id: number, ammo: number): void => {
        system.grant(sampWeaponName(id)!, ammo);
      };
      system.clearWeapons(); // RPC 21
      rpc22(46, 1);
      expect(system.weaponName).toBe('PARACHUTE');
      rpc22(31, 150);

      expect(system.weaponName).toBe('M4');
      expect(system.slotsSnapshot().map((slot) => slot.name)).toEqual(['PARACHUTE', 'M4']);
    });

    it('the same script sequence keeps an explicitly armed parachute (RPC 67) when the M4 arrives', () => {
      const { system } = pressableSystem();
      system.clearWeapons();
      system.grant('PARACHUTE', 1);
      system.equip('PARACHUTE'); // RPC 67 46
      system.grant('M4', 150);

      expect(system.weaponName).toBe('PARACHUTE');
    });

    it('the cycle skips zero-ammo shovel, pool cue, cane and thrown weapons', () => {
      const { system, tap } = pressableSystem();
      for (const name of ['SHOVEL', 'POOLCUE', 'CANE', 'GRENADE', 'SPRAYCAN']) system.grant(name, 0);
      system.grant('PISTOL', 100);
      system.equip('PISTOL');
      tap('nextWeapon');

      expect(system.weaponName).toBeNull(); // nothing above slot 2 is usable: fists
      tap('prevWeapon');
      expect(system.weaponName).toBe('PISTOL'); // LEFT from fists skips the empty slots 10, 9, 8, 1
    });

    it('a repeated gift grant adds no ammo (CPed::GiveWeapon), a repeated knife grant does', () => {
      const { system } = pressableSystem();
      system.grant('FLOWERS', 1);
      system.grant('FLOWERS', 5);
      system.grant('KNIFE', 1);
      system.grant('KNIFE', 5);

      expect(system.slotsSnapshot()).toEqual([
        { clip: 0, name: 'FLOWERS', reserve: 1 },
        { clip: 0, name: 'KNIFE', reserve: 6 },
      ]);
    });
  });

  describe('positive cases', () => {
    it('the firearm, non-firearm and unmapped id sets partition eWeaponType 0-46 exactly', () => {
      const firearms = Object.keys(SAMP_WEAPON_BY_ID).map(Number);
      const all = [...firearms, ...NON_FIREARM_IDS, ...UNMAPPED_IDS].sort((a, b) => a - b);

      expect(Object.keys(SAMP_NON_FIREARM_BY_ID).map(Number)).toEqual(NON_FIREARM_IDS);
      expect(all).toEqual(Array.from({ length: 47 }, (_, id) => id));
    });

    it.each(NON_FIREARM_WEAPONS.map((weapon) => [weapon.id, weapon.name, weapon.slot] as const))(
      'id %i (%s, slot %i) round-trips id, token and weapon byte and grants through a class reply',
      (id, name, slot) => {
        expect(sampWeaponName(id)).toBe(name);
        expect(sampWeaponId(name)).toBe(id);
        expect(sampNonFirearmSlot(id)).toBe(slot);
        expect(id).toBeLessThan(64); // the on-foot sync weapon field is 6 bits (open.mp PlayerFootSync)
        expect(classWeaponGrants(classInfoOf([id, 0, 0], [7, 0, 0]))).toEqual([{ ammo: 7, name }]);
      },
    );

    it('every firearm still resolves through the same lookups', () => {
      for (const [id, token] of Object.entries(SAMP_WEAPON_BY_ID)) {
        expect(sampWeaponName(Number(id))).toBe(token);
        expect(sampNonFirearmSlot(Number(id))).toBeUndefined();
      }
    });

    it('a class granting grenade + pistol + knife arms the pistol and cycles slot order with fists', () => {
      const { system, tap } = pressableSystem();
      resetClassWeapons(system, classInfoOf([16, 22, 4], [5, 100, 1]));
      expect(system.weaponName).toBe('PISTOL'); // the first firearm of the class is armed
      tap('nextWeapon');
      expect(system.weaponName).toBe('GRENADE'); // slot 8
      tap('nextWeapon');
      expect(system.weaponName).toBeNull(); // past the last slot: fists
      tap('nextWeapon');
      expect(system.weaponName).toBe('KNIFE'); // slot 1
      tap('nextWeapon');
      expect(system.weaponName).toBe('PISTOL'); // slot 2
    });

    it('zero-ammo knife, katana, bat, chainsaw, gifts and parachute stay cyclable (HasWeaponAmmoToBeUsed)', () => {
      const { system, tap } = pressableSystem();
      for (const name of ['KNIFE', 'FLOWERS', 'PARACHUTE']) system.grant(name, 0);
      system.equip('KNIFE');
      tap('nextWeapon');
      expect(system.weaponName).toBe('FLOWERS'); // slot 10
      tap('nextWeapon');
      expect(system.weaponName).toBe('PARACHUTE'); // slot 11
      tap('nextWeapon');
      expect(system.weaponName).toBeNull();
    });

    it('brass knuckles occupy slot 0: the cycle stops there instead of at plain fists', () => {
      const { system, tap } = pressableSystem();
      system.grant('BRASSKNUCKLE', 1);
      system.grant('PISTOL', 100);
      system.equip('PISTOL');
      tap('nextWeapon');
      expect(system.weaponName).toBe('BRASSKNUCKLE');
      tap('prevWeapon');
      expect(system.weaponName).toBe('PISTOL'); // LEFT from slot 0 starts at 12
    });

    it('RPC 22 / RPC 67 / RPC 145 style calls through the id lookup grant, equip and re-ammo non-firearms', () => {
      const { system } = pressableSystem();
      const grant = (id: number, ammo: number): boolean => {
        const name = sampWeaponName(id);

        return name !== undefined && system.grant(name, ammo);
      };
      expect(grant(4, 1)).toBe(true);
      expect(grant(43, 36)).toBe(true);
      expect(grant(99, 5)).toBe(false);
      expect(system.equip(sampWeaponName(43)!)).toBe(true);
      expect(system.weaponName).toBe('CAMERA');
      expect(system.setAmmo('CAMERA', 12)).toBe(true);
      expect(sampWeaponId(system.hudState().name ?? '')).toBe(43); // the on-foot sync weapon byte
      system.unequip();
      expect(sampWeaponId(system.hudState().name ?? '') ?? 0).toBe(0); // fists = byte 0
      system.clearWeapons();
      expect(system.slotsSnapshot()).toEqual([]);
    });

    it('a same-slot grant replaces: bat over knife (slot 1), satchel over grenade (slot 8)', () => {
      const { system } = pressableSystem();
      system.grant('KNIFE', 1);
      system.grant('BASEBALLBAT', 1);
      system.grant('GRENADE', 3);
      system.grant('SATCHEL_CHARGE', 4);

      expect(system.slotsSnapshot().map((slot) => slot.name)).toEqual(['BASEBALLBAT', 'SATCHEL_CHARGE']);
    });

    it('a thrown weapon keeps its weapon.dat clip semantics (grenade clip 1, spraycan clip 500)', () => {
      const { system } = pressableSystem();
      system.grant('GRENADE', 5);
      system.grant('SPRAYCAN', 200);

      expect(system.slotsSnapshot()).toEqual([
        { clip: 1, name: 'GRENADE', reserve: 4 },
        { clip: 200, name: 'SPRAYCAN', reserve: 0 },
      ]);
    });
  });
});
