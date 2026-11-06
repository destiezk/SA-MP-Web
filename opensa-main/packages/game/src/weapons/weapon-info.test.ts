import { describe, expect, it } from 'vitest';

import { fireDelayFromAnimLoop, indexWeaponInfos, loadWeaponIndex, lookupWeapon, parseWeaponDat } from './weapon-info';

/** A small synthetic weapon.dat — REAL SA 1.0 lines (pistol skill family + deagle + mp5 + noise). */
const FIXTURE = [
  '# gun section',
  '\xAB UNARMED\t\tMELEE\t10.0  1.6\t-1\t-1\t\t0\t\tUNARMED\t\t4\t\t\t1\t\tnull',
  '$ PISTOL\t\t\tINSTANT_HIT\t25.0 30.0\t346\t-1\t\t2\tcolt45\t\t17\t 25\t\t0.25  0.05  0.09    0  0\t0.75 1.0 \t 6 17  6     6 16  6  99\t3033',
  '$ PISTOL\t\t\tINSTANT_HIT\t30.0 35.0\t346\t-1\t\t2\tcolt45\t\t17\t 25\t\t0.25  0.05  0.09\t1  40\t1.0  1.0 \t 6 15  6     6 15  6  99\t3033',
  '$ PISTOL\t\t\tINSTANT_HIT\t35.0 35.0\t346\t-1\t\t2\tcolt45pro\t34\t 25\t\t0.25  0.05  0.09\t2  999\t1.25 1.0 \t 6 18  6     6 17  6  99\t3833',
  '$ PISTOL\t\t\tINSTANT_HIT\t30.0 35.0\t346\t-1\t\t2\tcolt_cop\t17\t 25\t\t0.25  0.05  0.09\t3  5000\t1.0  1.0 \t 6 15  6     6 15  6  99\t7031',
  '$ DESERT_EAGLE\t\tINSTANT_HIT\t30.0 35.0\t348\t-1\t\t2\tpython\t\t7\t 140\t0.41  0.03  0.12    1  200\t1.0\t1.2 \t 6 30  7     6 28  7  40\t7011',
  '$ MP5\t\t\t\tINSTANT_HIT\t40.0 45.0\t353\t-1\t\t4\tuzi\t\t30\t 25\t\t0.51 -0.01  0.20    1  250\t1.0\t1.3 \t 6 9  7\t 6 9  6  30\t7011',
  '$ GARBAGE truncated row',
  'ENDWEAPONDATA',
  '$ PISTOL\t\t\tINSTANT_HIT\t99.0 99.0\t346\t-1\t\t2\tcolt45\t\t99\t 99\t\t0 0 0\t1  0\t1.0  1.0 \t 6 15  6     6 15  6  99\t0',
].join('\n');

describe('parseWeaponDat', () => {
  const areaRow = '$ SPRAYCAN AREA_EFFECT 4 6.1 365 -1 9 spraycan 500 1 0.20 0 -0.1 1 0 1 1 12 58 13 11 58 13 99 0431';
  it('retains the four area-shot data columns without treating them as an instant-hit gun', () => {
    const row = parseWeaponDat(`${areaRow} 0.05 0.5 1000 0.01`)[0];
    expect(row.fireType).toBe('AREA_EFFECT');
    expect(row.areaEffect).toEqual({ speed: 0.05, radius: 0.5, lifespanMs: 1000, spread: 0.01 });
  });

  it.each(['', '0.05 0.5 1000', '0.05 -1 1000 0.01', '0.05 0.5 NaN 0.01', '0.05 0.5 Infinity 0.01'])
    ('does not fabricate area data for incomplete or invalid columns %s', (suffix) => {
      expect(parseWeaponDat(`${areaRow} ${suffix}`)[0].areaEffect).toBeUndefined();
    });

  it('does not attach area-shot data to other fire types even with optional columns', () => {
    const row = areaRow.replace('SPRAYCAN AREA_EFFECT', 'PISTOL INSTANT_HIT');
    expect(parseWeaponDat(`${row} 0.05 0.5 1000 0.01`)[0].areaEffect).toBeUndefined();
  });

  describe('negative cases', () => {
    it('skips comments, melee rows and truncated gun rows', () => {
      const infos = parseWeaponDat(FIXTURE);

      expect(infos.map((info) => info.name)).toEqual(['PISTOL', 'PISTOL', 'PISTOL', 'PISTOL', 'DESERT_EAGLE', 'MP5']);
    });

    it('stops at ENDWEAPONDATA (the trailing row is never read)', () => {
      expect(parseWeaponDat(FIXTURE).every((info) => info.range !== 99)).toBe(true);
    });

    it('does not treat truncated or invalid aiming-offset rows as a reload duration', () => {
      const shotgun =
        '$ SHOTGUN INSTANT_HIT 35 40 349 -1 3 shotgun 1 10 0.82 -0.02 0.25 1 200 1.2 1.1 6 38 7 6 40 7 20 2011';
      expect(parseWeaponDat(`${shotgun}\n% shotgun 0 0 0 0 726`)[0].reloadMs).toBe(400);
      expect(parseWeaponDat(`${shotgun}\n% shotgun 0 0 0 0 NaN 726 0 726`)[0].reloadMs).toBe(400);
    });

    it('returns an empty list for a file with no gun rows', () => {
      expect(
        parseWeaponDat('# nothing\n\xAB UNARMED\t\tMELEE\t10.0  1.6\t-1\t-1\t\t0\t\tUNARMED\t\t4\t\t\t1\t\tnull'),
      ).toEqual([]);
    });
  });

  describe('positive cases', () => {
    it('reads the SA 1.0 STD pistol row (clip/damage/ranges/accuracy/slot/flags)', () => {
      const pistol = lookupWeapon(indexWeaponInfos(parseWeaponDat(FIXTURE)), 'PISTOL');

      expect(pistol).not.toBeNull();
      expect(pistol?.clip).toBe(17);
      expect(pistol?.damage).toBe(25);
      expect(pistol?.targetRange).toBe(30);
      expect(pistol?.range).toBe(35);
      expect(pistol?.accuracy).toBe(1.0);
      expect(pistol?.slot).toBe(2);
      expect(pistol?.animGroup).toBe('colt45');
      expect(pistol?.modelId).toBe(346);
      expect(pistol?.flags).toBe(0x3033);
      expect(pistol?.skill).toBe('std');
    });

    it('indexes every skill variant of a weapon', () => {
      const index = indexWeaponInfos(parseWeaponDat(FIXTURE));

      expect(lookupWeapon(index, 'PISTOL', 'poor')?.accuracy).toBe(0.75);
      expect(lookupWeapon(index, 'PISTOL', 'pro')?.animGroup).toBe('colt45pro');
      expect(lookupWeapon(index, 'PISTOL', 'cop')?.flags).toBe(0x7031);
      expect(lookupWeapon(index, 'PISTOL')).toMatchObject({ accuracy: 1.0 }); // std is the default
    });

    it('derives the fire delay from the anim loop like the game (frames → ms)', () => {
      expect(fireDelayFromAnimLoop(6, 15)).toBe(264); // pistol STD
      expect(fireDelayFromAnimLoop(6, 30)).toBe(714); // deagle STD
      expect(fireDelayFromAnimLoop(6, 9)).toBe(84); // mp5 STD
      expect(lookupWeapon(indexWeaponInfos(parseWeaponDat(FIXTURE)), 'MP5')?.fireDelayMs).toBe(84);
    });

    it('derives standard and twin-pistol reload timers from native flags', () => {
      const index = loadWeaponIndex(FIXTURE);
      expect(lookupWeapon(index, 'PISTOL')?.reloadMs).toBe(1000);
      expect(lookupWeapon(index, 'PISTOL', 'pro')?.reloadMs).toBe(2000);
      expect(lookupWeapon(index, 'MP5')?.reloadMs).toBe(1000);
      expect(lookupWeapon(index, 'DESERT_EAGLE')?.reloadMs).toBe(1000);
    });

    it('uses native aiming-offset order and milliseconds for a non-flag shotgun reload', () => {
      const shotgun =
        '$ SHOTGUN INSTANT_HIT 35 40 349 -1 3 shotgun 1 10 0.82 -0.02 0.25 1 200 1.2 1.1 6 38 7 6 40 7 20 2011';
      // Native order is standing A, crouching A, standing B, crouching B.
      expect(parseWeaponDat(`${shotgun}\n% shotgun 0.18 0.44 0 0 0 726 0 726`)[0].reloadMs).toBe(826);
      expect(parseWeaponDat(`% shotgun 0 0 0 0 300 900 350 950\n${shotgun}`)[0].reloadMs).toBe(450);
      expect(parseWeaponDat(`${shotgun}\n% shotgun 0 0 0 0 300 0 300 300`)[0].reloadMs).toBe(400);
    });

    it('uses long-reload flags before animation sound offsets', () => {
      const row = '$ CUSTOM INSTANT_HIT 35 40 349 -1 3 shotgun 1 10 0 0 0 1 0 1 1 6 38 7 6 40 7 20 8000';
      expect(parseWeaponDat(`${row}\n% shotgun 0 0 0 0 900 1000 900 1000`)[0].reloadMs).toBe(1000);
    });

    it('reads the deagle and mp5 rows', () => {
      const index = indexWeaponInfos(parseWeaponDat(FIXTURE));

      expect(lookupWeapon(index, 'DESERT_EAGLE')).toMatchObject({ clip: 7, damage: 140, range: 35 });
      expect(lookupWeapon(index, 'MP5')).toMatchObject({ clip: 30, damage: 25, range: 45, slot: 4 });
    });
  });
});

describe('loadWeaponIndex', () => {
  describe('negative cases', () => {
    it('falls back to the hardcoded SA 1.0 table when the file is absent', () => {
      const index = loadWeaponIndex(null);

      expect(lookupWeapon(index, 'PISTOL')).toMatchObject({ clip: 17, damage: 25, range: 35 });
      expect(lookupWeapon(index, 'DESERT_EAGLE')).toMatchObject({ clip: 7, damage: 140 });
      expect(lookupWeapon(index, 'MP5')).toMatchObject({ clip: 30, damage: 25, slot: 4 });
    });

    it('falls back when the file parses to nothing (garbage)', () => {
      expect(lookupWeapon(loadWeaponIndex('# broken file'), 'PISTOL')?.clip).toBe(17);
    });
  });

  describe('positive cases', () => {
    it('uses the file when it parses', () => {
      expect(lookupWeapon(loadWeaponIndex(FIXTURE), 'MP5')?.range).toBe(45);
    });
  });
});
