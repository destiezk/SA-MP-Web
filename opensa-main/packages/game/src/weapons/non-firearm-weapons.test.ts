import fs from 'node:fs';
import path from 'node:path';
import { Object3D } from 'three';
import { describe, expect, it, vi } from 'vitest';

import { parseWeaponModels } from '../adapters/gta-sa-radar-assets';
import { SAMP_WEAPON_BY_ID } from '../plugins/mp/class-weapons';
import { HELD_FIREARMS } from './held-weapon-models';
import { HeldWeaponPresentation } from './held-weapon-presentation';
import {
  meleeWeaponInfo,
  NON_FIREARM_WEAPONS,
  weaponNameShowsHudAmmo,
  weaponNeedsNoAmmo,
  weaponShowsHudAmmo,
} from './non-firearm-weapons';
import { loadWeaponIndex, lookupWeapon, parseWeaponDat } from './weapon-info';

const assetRoot = process.env.SA_ORIGINAL_ASSET_ROOT ?? path.resolve('static/games/original-extend-0.2.0');
const manifestPath = path.join(assetRoot, 'manifest.json');
const gameData = path.resolve('..', 'GTA San Andreas', 'data');
const gameDataAvailable = fs.existsSync(path.join(gameData, 'weapon.dat'));
const manifestAvailable = fs.existsSync(manifestPath);
const REQUIRED = process.env.SA_REQUIRE_GAME_DATA === '1';

/** Describe title that states loudly when a data-dependent block is skipped (and why); fails if data is required. */
function dataBlockTitle(title: string, available: boolean, missing: string): string {
  if (available) return title;
  const reason = `SKIPPED: ${missing} not found (run from opensa-main with the game files, or set SA_ORIGINAL_ASSET_ROOT)`;
  if (REQUIRED) throw new Error(`${title}: ${reason}`);
  // eslint-disable-next-line no-console -- the skip must be visible in the test log
  console.warn(`[non-firearm-weapons.test] ${title} ${reason}`);

  return `${title} (${reason})`;
}

/** Entry names of one stored/deflated zip (central directory only; no inflate needed). */
function zipNames(file: string): string[] {
  const bytes = fs.readFileSync(file);
  let end = bytes.length - 22;
  while (end >= 0 && bytes.readUInt32LE(end) !== 0x06054b50) end -= 1;
  const count = bytes.readUInt16LE(end + 10);
  let offset = bytes.readUInt32LE(end + 16);
  const names: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const nameLength = bytes.readUInt16LE(offset + 28);
    names.push(bytes.toString('utf8', offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
  }

  return names;
}

describe('non-firearm weapon catalog', () => {
  describe('negative cases', () => {
    it('contains no fists, no firearm and no projectile bookkeeping id', () => {
      const ids = NON_FIREARM_WEAPONS.map((weapon) => weapon.id);
      expect(ids).not.toContain(0);
      for (const id of [19, 20, 21, ...HELD_FIREARMS.keys()]) expect(ids).not.toContain(id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toHaveLength(29);
    });

    it('has no melee row for gun-row names, unknown names or prototype keys', () => {
      for (const name of ['GRENADE', 'PISTOL', 'UNARMED', '', 'toString', '__proto__', 'POOL_CUE']) {
        expect(meleeWeaponInfo(name)).toBeNull();
      }
    });

    it('every melee WeaponInfo is inert: no clip, damage, fire delay, reload or anim loop', () => {
      for (const weapon of NON_FIREARM_WEAPONS.filter((candidate) => candidate.fireType === 'MELEE')) {
        expect(meleeWeaponInfo(weapon.name)).toMatchObject({
          clip: 0,
          damage: 0,
          fireDelayMs: 0,
          fireType: 'MELEE',
          loopEndSeconds: 0,
          reloadMs: 0,
        });
      }
    });

    it.each(['UNARMED', 'SHOVEL', 'POOLCUE', 'CANE', 'GRENADE', 'RLAUNCHER', 'SPRAYCAN', 'DETONATOR', 'PISTOL'])(
      '%s needs ammo to be usable',
      (name) => {
        expect(weaponNeedsNoAmmo(name)).toBe(false);
      },
    );

    it.each([
      ['CANE', 'MELEE', 10],
      ['DETONATOR', 'USE', 12],
      ['DILDO1', 'MELEE', 10],
      ['FLOWERS', 'MELEE', 10],
      ['INFRARED', 'USE', 11],
      ['KNIFE', 'MELEE', 1],
      ['NIGHTVISION', 'USE', 11],
      ['PARACHUTE', 'MELEE', 11],
      ['VIBE2', 'MELEE', 10],
    ] as const)('the native HUD draws no ammo for %s', (name, fireType, slot) => {
      expect(weaponShowsHudAmmo({ fireType, name, slot })).toBe(false);
    });

    it('the name-level HUD rule hides melee, gift, parachute, USE types and keeps every firearm counter', () => {
      for (const name of ['KNIFE', 'BASEBALLBAT', 'CANE', 'PARACHUTE', 'DETONATOR', 'NIGHTVISION', 'INFRARED']) {
        expect(weaponNameShowsHudAmmo(name), name).toBe(false);
      }
      for (const name of [...Object.values(SAMP_WEAPON_BY_ID), 'GRENADE', 'SPRAYCAN', 'CAMERA']) {
        expect(weaponNameShowsHudAmmo(name), name).toBe(true);
      }
    });

    it('draws no model for projectile bookkeeping 19-21 or fists: the held presentation stays hidden and never loads', () => {
      const loader = vi.fn();
      const held = new HeldWeaponPresentation(new Object3D(), loader);
      const profile = lookupWeapon(loadWeaponIndex(null), 'PISTOL');
      for (const weaponId of [0, 19, 20, 21]) {
        held.update({ ped: new Object3D(), profile, visible: true, weaponId });
        expect(held.snapshot()).toMatchObject({ instances: [], modelId: null, status: 'hidden', weaponId: 0 });
      }
      expect(loader).not.toHaveBeenCalled();
      expect([...HELD_FIREARMS.values()].map((entry) => entry.modelId)).not.toContain(331);
    });
  });

  describe('positive cases', () => {
    it('always-usable weapons are exactly CWeapon::HasWeaponAmmoToBeUsed minus fists', () => {
      const always = NON_FIREARM_WEAPONS.filter((weapon) => weaponNeedsNoAmmo(weapon.name)).map((weapon) => weapon.id);

      expect(always).toEqual([1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 13, 14, 46]);
    });

    it('the native HUD draws ammo for thrown, heavy, area-effect and camera weapons only', () => {
      const shown = NON_FIREARM_WEAPONS.filter((weapon) => weaponShowsHudAmmo(weapon)).map((weapon) => weapon.name);

      expect(shown).toEqual([
        'GRENADE',
        'TEARGAS',
        'MOLOTOV',
        'RLAUNCHER',
        'RLAUNCHER_HS',
        'FTHROWER',
        'SATCHEL_CHARGE',
        'SPRAYCAN',
        'EXTINGUISHER',
        'CAMERA',
      ]);
    });

    it('melee rows carry the weapon.dat ranges, slot, model and flags', () => {
      expect(meleeWeaponInfo('CHAINSAW')).toMatchObject({
        flags: 0x201,
        modelId: 341,
        range: 1.6,
        slot: 1,
        targetRange: 10,
      });
      expect(meleeWeaponInfo('PARACHUTE')).toMatchObject({ flags: 1, modelId: 371, slot: 11 });
    });
  });
});

describe.skipIf(!gameDataAvailable)(
  dataBlockTitle('catalog vs the user game data (weapon.dat, default.ide)', gameDataAvailable, gameData),
  () => {
    const weaponDat = (): string => fs.readFileSync(path.join(gameData, 'weapon.dat'), 'latin1');

    describe('negative cases', () => {
      it('lists no `£` melee row beyond UNARMED and the catalog melee weapons', () => {
        const names = weaponDat()
          .split(/\r?\n/)
          .filter((line) => line.startsWith('£'))
          .map((line) => line.split(/\s+/)[1]);
        const expected = [
          'UNARMED',
          ...NON_FIREARM_WEAPONS.filter((weapon) => weapon.fireType === 'MELEE').map((weapon) => weapon.name),
        ];

        expect([...names].sort()).toEqual([...expected].sort());
      });
    });

    describe('positive cases', () => {
      it('every row of all 14 firearms, in every skill variant, is INSTANT_HIT (what isHitscanGun relies on)', () => {
        const firearms = new Set(Object.values(SAMP_WEAPON_BY_ID));
        const rows = parseWeaponDat(weaponDat()).filter((info) => firearms.has(info.name));

        expect(new Set(rows.map((info) => info.name))).toEqual(firearms);
        expect(rows.length).toBeGreaterThanOrEqual(firearms.size);
        for (const row of rows) expect(row.fireType, `${row.name}/${row.skill}`).toBe('INSTANT_HIT');
        expect(rows.filter((info) => info.skill === 'poor').length).toBeGreaterThan(0);
      });

      it('every melee catalog row matches its `£` row: slot, models, ranges, flags', () => {
        for (const line of weaponDat()
          .split(/\r?\n/)
          .filter((row) => row.startsWith('£'))) {
          const [, name, fireType, targetRange, range, modelId, , slot, , , flags] = line.split(/\s+/);
          if (name === 'UNARMED') continue;
          expect(fireType).toBe('MELEE');
          expect(meleeWeaponInfo(name)).toMatchObject({
            flags: Number.parseInt(flags, 16),
            modelId: Number(modelId),
            range: Number(range),
            slot: Number(slot),
            targetRange: Number(targetRange),
          });
        }
      });

      it('every `$` catalog weapon parses from weapon.dat with the catalog fire type, slot and model', () => {
        const index = loadWeaponIndex(weaponDat());
        for (const weapon of NON_FIREARM_WEAPONS.filter((candidate) => candidate.fireType !== 'MELEE')) {
          expect(lookupWeapon(index, weapon.name), weapon.name).toMatchObject({
            fireType: weapon.fireType,
            modelId: weapon.modelId,
            slot: weapon.slot,
          });
        }
      });

      it('every catalog model id names the default.ide weap model and txd that hold its HUD icon', () => {
        const models = parseWeaponModels(fs.readFileSync(path.join(gameData, 'default.ide'), 'latin1'));
        for (const weapon of NON_FIREARM_WEAPONS) {
          expect(models.get(weapon.modelId), weapon.name).toEqual({ model: weapon.modelName, txd: weapon.txd });
        }
      });
    });
  },
);

describe.skipIf(!manifestAvailable)(
  dataBlockTitle('catalog vs the served asset manifest (original-extend)', manifestAvailable, manifestPath),
  () => {
    const served = (): Set<string> => {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
        chunks: Record<string, { file: string }[]>;
      };
      const names = new Set<string>();
      for (const chunks of Object.values(manifest.chunks)) {
        for (const { file } of chunks)
          for (const name of zipNames(path.join(assetRoot, file))) names.add(name.toLowerCase());
      }

      return names;
    };

    describe('negative cases', () => {
      // The 2026-10-30 additive package (asset-apply-2026-10-30) packed the 29 non-firearm DFFs bare-named only.
      it('serves no models/-prefixed duplicate of any non-firearm weapon DFF', () => {
        const names = served();
        for (const weapon of NON_FIREARM_WEAPONS)
          expect(names.has(`models/${weapon.modelName}.dff`), `models/${weapon.modelName}.dff`).toBe(false);
      });
    });

    describe('positive cases', () => {
      it('serves the TXD (HUD icon source) and DFF of every non-firearm model and every held firearm DFF', () => {
        const names = served();
        for (const weapon of NON_FIREARM_WEAPONS)
          expect(names.has(`${weapon.txd}.txd`), `${weapon.txd}.txd`).toBe(true);
        for (const { modelName } of HELD_FIREARMS.values()) expect(names.has(`${modelName}.dff`), modelName).toBe(true);
        // Applied package (2026-10-30): the DFFs are served; held-weapon-models.ts draws every non-firearm id (46 on SPINE1).
        for (const weapon of NON_FIREARM_WEAPONS)
          expect(names.has(`${weapon.modelName}.dff`), `${weapon.modelName}.dff`).toBe(true);
        expect(names.has('data/weapon.dat')).toBe(true);
        expect(names.has('data/default.ide')).toBe(true);
      });
    });
  },
);
