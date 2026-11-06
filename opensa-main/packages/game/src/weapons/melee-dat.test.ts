import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { attackClipsOf, meleeArmOf, meleeArmOfName, meleeCombos, parseMeleeDat } from './melee-dat';

const gameData = path.resolve('..', 'GTA San Andreas', 'data');
const gameDataAvailable = fs.existsSync(path.join(gameData, 'melee.dat'));
const REQUIRED = process.env.SA_REQUIRE_GAME_DATA === '1';

/** Describe title that states loudly when a data-dependent block is skipped (and why); fails if data is required. */
function dataBlockTitle(title: string, available: boolean, missing: string): string {
  if (available) return title;
  const reason = `SKIPPED: ${missing} not found (run from opensa-main with the game files, or set SA_ORIGINAL_ASSET_ROOT)`;
  if (REQUIRED) throw new Error(`${title}: ${reason}`);
  // eslint-disable-next-line no-console -- the skip must be visible in the test log
  console.warn(`[melee-dat.test] ${title} ${reason}`);

  return `${title} (${reason})`;
}

/** The UNARMED_1 block, verbatim from `melee.dat` (the standard fist combo; melee.dat:21-33). */
const UNARMED_1_BLOCK = [
  'START_COMBO\tUNARMED_1',
  '\tANIMGROUP\tmelee_1',
  '\tRANGES\t\t1.6',
  '\t#-----------hit-----chain---radius--hitlevel----damage--hit-altHit--groundLoop',
  '\tATTACK1\t\t5.0\t\t10.0\t0.4\t\tH\t\t\t6\t\t5\t6\t\t\t',
  '\tATTACK2\t\t8.0\t\t17.0\t0.4\t\tH\t\t\t9\t\t5\t6',
  '\tATTACK3\t\t10.0\t20.0\t0.4\t\tH\t\t\t15\t\t1\t2',
  '\tAGROUND\t\t10.5\t20.0\t0.4\t\tG\t\t\t25\t\t4\t4\t\t8.5',
  '\tAMOVING\t\t7.0\t\t10.0\t0.4\t\tHL\t\t\t5\t\t5\t6',
  '\tABLOCK\t\t6.0\t\t11.0',
  '\t#----------------',
  '\tFLAGS\t\t0x60f',
  'END_COMBO',
].join('\n');

describe('parseMeleeDat', () => {
  describe('negative cases', () => {
    it('parses nothing from an empty text', () => {
      expect(parseMeleeDat('')).toEqual([]);
    });

    it('skips comments and the START_LEVELS header block without inventing combos', () => {
      const text = [
        '# AVAILABLE MELEE FLAGS (stored in hex):',
        'START_LEVELS',
        '\tLEVEL_H\t\t0.0\t\t0.7\t\t0.5',
        'END_COMBO',
        UNARMED_1_BLOCK,
      ].join('\n');
      const combos = parseMeleeDat(text);

      expect(combos).toHaveLength(1);
      expect(combos[0].name).toBe('UNARMED_1');
    });

    it('skips a malformed move row (missing hit/chain) without throwing', () => {
      const text = `${UNARMED_1_BLOCK.replace('\tATTACK2\t\t8.0\t\t17.0\t0.4\t\tH\t\t\t9\t\t5\t6', '\tATTACK2\t\tnope')}\nSTART_COMBO\tUNARMED_2\n\tANIMGROUP\tmelee_2\n\tATTACK1\t\t6.0\t18.0\nEND_COMBO`;
      const combos = parseMeleeDat(text);

      expect(combos).toHaveLength(2);
      expect(combos[0].moves.has('ATTACK2')).toBe(false);
      expect(combos[1].moves.get('ATTACK1')).toMatchObject({ chain: 18, hit: 6, radius: null });
    });

    it('ignores a stray END_COMBO without a header', () => {
      expect(parseMeleeDat('END_COMBO')).toEqual([]);
    });
  });

  describe(
    dataBlockTitle('positive cases (the user game files)', gameDataAvailable, 'GTA San Andreas/data/melee.dat'),
    () => {
      it('parses every live combo of the byte-identical melee.dat', () => {
        const combos = meleeCombos(fs.readFileSync(path.join(gameData, 'melee.dat'), 'utf8'));

        // The file carries 13 live START_COMBO blocks (SKATEBOARD is commented
        // out). The evidence README's "12 combos" counts the native
        // `std::array<CMeleeInfo, 12>` bound, not the file's blocks — recorded
        // in the slice README rather than silently followed here.
        expect(combos.size).toBe(13);
        expect([...combos.keys()]).toEqual([
          'UNARMED_1',
          'UNARMED_2',
          'UNARMED_3',
          'UNARMED_4',
          'BBALLBAT',
          'KNIFE',
          'GOLFCLUB',
          'SWORD',
          'CHAINSAW',
          'DILDO',
          'FLOWERS',
          'KICK_STD',
          'PISTOL_WHIP',
        ]);
        expect(combos.has('SKATEBOARD')).toBe(false); // commented out in the file
      });

      it('reads the standard fist combo verbatim (UNARMED_1, melee.dat:21-33)', () => {
        const combo = meleeCombos(fs.readFileSync(path.join(gameData, 'melee.dat'), 'utf8')).get('UNARMED_1')!;

        expect(combo.animGroup).toBe('melee_1');
        expect(combo.ranges).toBe(1.6);
        expect(combo.flags).toBe(0x60f);
        expect(combo.moves.get('ATTACK1')).toEqual({
          altHit: 6,
          chain: 10,
          damage: 6,
          groundLoop: null,
          hit: 5,
          hitAnim: 5,
          hitLevel: 'H',
          radius: 0.4,
        });
        expect(combo.moves.get('ATTACK2')).toMatchObject({ chain: 17, damage: 9, hit: 8, radius: 0.4 });
        expect(combo.moves.get('ATTACK3')).toMatchObject({ chain: 20, damage: 15, hit: 10, radius: 0.4 });
        expect(combo.moves.get('AGROUND')).toMatchObject({ damage: 25, groundLoop: 8.5, hitLevel: 'G' });
        expect(combo.moves.get('AMOVING')).toMatchObject({ damage: 5, hitLevel: 'HL' });
        expect(combo.moves.get('ABLOCK')).toEqual({
          altHit: null,
          chain: 11,
          damage: null,
          groundLoop: null,
          hit: 6,
          hitAnim: null,
          hitLevel: null,
          radius: null,
        });
      });

      it('reads the KNIFE combo (melee.dat:94-106) with the knife_1 group', () => {
        const combo = meleeCombos(fs.readFileSync(path.join(gameData, 'melee.dat'), 'utf8')).get('KNIFE')!;

        expect(combo.animGroup).toBe('knife_1');
        expect(combo.ranges).toBe(1.6);
        expect(combo.moves.get('ATTACK1')).toMatchObject({ damage: 10, radius: 0.4 });
        expect(combo.moves.get('ATTACK3')).toMatchObject({ damage: 25 });
      });
    },
  );

  describe('positive cases (embedded fixture)', () => {
    it('parses the UNARMED_1 block with the authored columns', () => {
      const combo = parseMeleeDat(UNARMED_1_BLOCK)[0];

      expect(combo.name).toBe('UNARMED_1');
      expect(combo.animGroup).toBe('melee_1');
      expect(combo.ranges).toBe(1.6);
      expect(combo.flags).toBe(0x60f);
      expect(combo.moves.get('ATTACK1')).toEqual({
        altHit: 6,
        chain: 10,
        damage: 6,
        groundLoop: null,
        hit: 5,
        hitAnim: 5,
        hitLevel: 'H',
        radius: 0.4,
      });
      expect(combo.moves.get('ABLOCK')!.radius).toBeNull();
    });
  });
});

describe('attackClipsOf', () => {
  describe('negative cases', () => {
    it('refuses every anim group outside the slice evidence (no invention)', () => {
      const combos = gameDataAvailable
        ? meleeCombos(fs.readFileSync(path.join(gameData, 'melee.dat'), 'utf8'))
        : meleeCombos(UNARMED_1_BLOCK);
      const proven = new Set(['melee_1', 'knife_1', 'bbbat_1', 'sword_1']);
      for (const combo of combos.values()) {
        if (!proven.has(combo.animGroup)) {
          expect(attackClipsOf(combo), combo.animGroup).toBeNull();
        }
      }
    });

    it('refuses an unknown group', () => {
      expect(
        attackClipsOf({ animGroup: 'chain_1', flags: null, moves: new Map(), name: 'CHAINSAW', ranges: 1.6 }),
      ).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('maps melee_1 to the ped-bank fighta attack clips (PROVEN 5)', () => {
      const clips = attackClipsOf({
        animGroup: 'melee_1',
        flags: null,
        moves: new Map(),
        name: 'UNARMED_1',
        ranges: 1.6,
      });

      expect(clips).toEqual({ bank: 'ped', clips: ['fighta_1', 'fighta_2', 'fighta_3'] });
    });

    it('maps knife_1 to the flag-gated knife-library attack clips', () => {
      const clips = attackClipsOf({ animGroup: 'knife_1', flags: null, moves: new Map(), name: 'KNIFE', ranges: 1.6 });

      expect(clips).toEqual({ bank: 'knife', clips: ['knife:knife_1', 'knife:knife_2', 'knife:knife_3'] });
    });

    it('maps bbbat_1 to the baseball-library Bat attack clips (aBbbat_1Animations first three)', () => {
      const clips = attackClipsOf({ animGroup: 'bbbat_1', flags: null, moves: new Map(), name: 'BBALLBAT', ranges: 1.6 });

      expect(clips).toEqual({ bank: 'baseball', clips: ['baseball:bat_1', 'baseball:bat_2', 'baseball:bat_3'] });
    });

    it('maps sword_1 to the sword-library attack clips (aSword_1Animations first three)', () => {
      const clips = attackClipsOf({ animGroup: 'sword_1', flags: null, moves: new Map(), name: 'SWORD', ranges: 1.6 });

      expect(clips).toEqual({ bank: 'sword', clips: ['sword:sword_1', 'sword:sword_2', 'sword:sword_3'] });
    });
  });
});

describe('meleeArmOf', () => {
  describe('negative cases', () => {
    it('refuses every weapon outside the melee slices (chainsaw and non-melee stay null)', () => {
      for (const id of [9, 16, 46]) {
        expect(meleeArmOf(id), `id ${id}`).toBeNull();
      }
    });
  });

  describe('positive cases', () => {
    it('resolves fists and BRASSKNUCKLE to UNARMED_1 with the SA-MP ids', () => {
      expect(meleeArmOf(0)).toEqual({ combo: 'UNARMED_1', weaponId: 0 });
      expect(meleeArmOf(1)).toEqual({ combo: 'UNARMED_1', weaponId: 1 });
    });

    it('resolves KNIFE to its own combo with SA-MP id 4', () => {
      expect(meleeArmOf(4)).toEqual({ combo: 'KNIFE', weaponId: 4 });
    });

    it('resolves the whole weapon.dat BBALLBAT family to the BBALLBAT combo with their own ids', () => {
      for (const id of [2, 3, 5, 6, 7]) {
        expect(meleeArmOf(id), `id ${id}`).toEqual({ combo: 'BBALLBAT', weaponId: id });
      }
    });

    it('resolves KATANA to the SWORD combo with SA-MP id 8', () => {
      expect(meleeArmOf(8)).toEqual({ combo: 'SWORD', weaponId: 8 });
    });
  });
});

describe('meleeArmOfName', () => {
  describe('negative cases', () => {
    it('resolves firearms, out-of-slice melee and unknown names to no swing', () => {
      for (const name of ['PISTOL', 'CHAINSAW', 'PARACHUTE', 'MINIGUN', 'NOT_A_WEAPON']) {
        expect(meleeArmOfName(name), name).toBeNull();
      }
    });
  });

  describe('positive cases', () => {
    it('resolves the empty hand (nothing equipped) to the fist arm', () => {
      expect(meleeArmOfName(null)).toEqual({ combo: 'UNARMED_1', weaponId: 0 });
      expect(meleeArmOfName('')).toEqual({ combo: 'UNARMED_1', weaponId: 0 });
    });

    it('resolves the inventory tokens of the slice', () => {
      expect(meleeArmOfName('BRASSKNUCKLE')).toEqual({ combo: 'UNARMED_1', weaponId: 1 });
      expect(meleeArmOfName('KNIFE')).toEqual({ combo: 'KNIFE', weaponId: 4 });
      expect(meleeArmOfName('BASEBALLBAT')).toEqual({ combo: 'BBALLBAT', weaponId: 5 });
      expect(meleeArmOfName('GOLFCLUB')).toEqual({ combo: 'BBALLBAT', weaponId: 2 });
      expect(meleeArmOfName('KATANA')).toEqual({ combo: 'SWORD', weaponId: 8 });
    });
  });
});
