import { describe, expect, it } from 'vitest';

import { gxtKeyHash, type GxtTable, parseGxtTable } from './gxt';
import { buildGxt } from './gxt-test-builder';
import { consumedNameKeys, loadGxtText, mergeGxtText, PRIMARY_GXT, SIBLING_GXTS } from './gxt-text';

const RU_PAD = { PAD: 'A'.repeat(600) };
const EN_PAD = { PAD: 'a'.repeat(600) };

function enTable(strings: Record<string, string>): GxtTable {
  return parseGxtTable(buildGxt({ ...EN_PAD, ...strings }));
}

function keysOf(...names: string[]): ReadonlySet<number> {
  return new Set(names.map((name) => gxtKeyHash(name)));
}

function ruTable(strings: Record<string, string>): GxtTable {
  return parseGxtTable(buildGxt({ ...RU_PAD, ...strings }));
}

function textOf(table: Map<number, string>, key: string): string | undefined {
  return table.get(gxtKeyHash(key));
}

describe('mergeGxtText', () => {
  describe('negative cases', () => {
    it('keeps the Cyrillic text when only two Latin siblings agree', () => {
      const merged = mergeGxtText(
        ruTable({ LAIR: 'LOC CAHTOC' }),
        [
          enTable({ LAIR: 'Los Santos' }),
          enTable({ LAIR: 'Los Santos' }),
          enTable({ LAIR: 'Los Santos Flughafen' }),
          enTable({ LAIR: 'Aeroporto' }),
        ],
        keysOf('LAIR'),
      );
      expect(textOf(merged, 'LAIR')).toBe('ЛОС САНТОС');
    });

    it('keeps the Cyrillic text when every sibling translates the key', () => {
      const merged = mergeGxtText(
        ruTable({ DAM: 'DAM6A WEPMAHA' }),
        [
          enTable({ DAM: 'Barrage Sherman' }),
          enTable({ DAM: 'Sherman Staudamm' }),
          enTable({ DAM: 'The Sherman Dam' }),
          enTable({ DAM: 'The Sherman Dam!' }),
        ],
        keysOf('DAM'),
      );
      expect(textOf(merged, 'DAM')).toBe('ДАМБА ШЕРМАНА');
    });

    it('never prefers a sibling for a key outside the consumed name keys, even when 3 of 4 agree', () => {
      // Real class of bug: Tuesday is `MAR` in French, Italian and Spanish (German differs), which is not the English `Tue`.
      const romance = [
        enTable({ DAY: 'MAR' }),
        enTable({ DAY: 'DI' }),
        enTable({ DAY: 'MAR' }),
        enTable({ DAY: 'MAR' }),
      ];
      const merged = mergeGxtText(ruTable({ DAY: 'ZZ' }), romance, keysOf('SOMETHINGELSE'));
      expect(textOf(merged, 'DAY')).toBe('ПП');
    });

    it('does not prefer a sibling when the consumed key set is empty', () => {
      const same = enTable({ LMEX: 'Little Mexico' });
      const merged = mergeGxtText(ruTable({ LMEX: 'MALAR MEKCNKA' }), [same, same, same, same], new Set());
      expect(textOf(merged, 'LMEX')).toBe('МАЛАЯ МЕКСИКА');
    });

    it('ignores blank sibling text', () => {
      const blank = enTable({ BLANK: ' ' });
      const merged = mergeGxtText(ruTable({ BLANK: 'ZZ' }), [blank, blank, blank, blank], keysOf('BLANK'));
      expect(textOf(merged, 'BLANK')).toBe('ПП');
    });

    it('does not count a sibling that is not Latin', () => {
      const merged = mergeGxtText(
        ruTable({ SAME: 'ZZ' }),
        [enTable({ SAME: '24-7' }), enTable({ SAME: '24-7' }), ruTable({ SAME: '24-7' })],
        keysOf('SAME'),
      );
      expect(textOf(merged, 'SAME')).toBe('ПП');
    });

    it('does not add keys the primary table lacks', () => {
      const merged = mergeGxtText(
        ruTable({}),
        [enTable({ EXTRA: 'x' }), enTable({ EXTRA: 'x' }), enTable({ EXTRA: 'x' })],
        keysOf('EXTRA'),
      );
      expect(textOf(merged, 'EXTRA')).toBeUndefined();
    });

    it('returns a Latin primary table unchanged', () => {
      const primary = enTable({ LMEX: 'Little Mexico' });
      expect(mergeGxtText(primary, [enTable({ LMEX: 'Petit Mexique' })], keysOf('LMEX'))).toBe(primary.entries);
    });
  });

  describe('positive cases', () => {
    it('uses the English text three of four Latin siblings share, accents included', () => {
      const merged = mergeGxtText(
        ruTable({ LMEX: 'MALAR MEKCNKA' }),
        [
          enTable({ LMEX: 'Little Mexico' }),
          enTable({ LMEX: 'Little Mexico' }),
          enTable({ LMEX: 'Little Mexico' }),
          enTable({ LMEX: 'Little M\x9exico' }),
        ],
        keysOf('LMEX'),
      );
      expect(textOf(merged, 'LMEX')).toBe('Little Mexico');
    });

    it('falls back per key: shared names are English, the rest stay Cyrillic', () => {
      const siblings = [0, 1, 2, 3].map((n) => enTable({ OCEAF: 'Ocean Flats', REST: `Area ${n}` }));
      const merged = mergeGxtText(
        ruTable({ OCEAF: 'OKEAHCKNE KBAPTNPS', REST: '3AZPEWEHHAR MECTHOCTJ' }),
        siblings,
        keysOf('OCEAF', 'REST'),
      );
      expect(textOf(merged, 'OCEAF')).toBe('Ocean Flats');
      expect(textOf(merged, 'REST')).toBe('ЗАПРЕШЕННАЯ МЕСТНОСТЬ');
    });
  });
});

describe('consumedNameKeys', () => {
  const texts = (files: Record<string, string>): { getText: (name: string) => null | string } => ({
    getText: (name) => files[name] ?? null,
  });

  describe('negative cases', () => {
    it('is empty when neither data file is present', () => {
      expect(consumedNameKeys(texts({})).size).toBe(0);
    });

    it('does not include other keys', () => {
      const keys = consumedNameKeys(texts({ 'data/info.zon': 'LAIR1, 0, 0, 0, 0, 1, 1, 1, 1, LAIR' }));
      expect(keys.has(gxtKeyHash('LAIR1'))).toBe(false);
      expect(keys.has(gxtKeyHash('PON'))).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('holds the info.zon labels (not the numbered zone names) and the vehicles.ide gameNames', () => {
      const keys = consumedNameKeys(
        texts({
          'data/info.zon': 'LAIR1, 0, 0, 0, 0, 1, 1, 1, 1, LAIR',
          'data/vehicles.ide':
            'cars\n402, buffalo, buffalo, car, BUFFALO, BUFFALO, null, richfamily, 10, 0, 0, -1, 0.7, 0.7, 0\nend',
        }),
      );
      expect(keys).toEqual(keysOf('LAIR', 'BUFFALO'));
    });
  });
});

describe('loadGxtText', () => {
  const fsOf = (
    files: Record<string, ArrayBuffer>,
    text: Record<string, string> = {},
  ): { get: (name: string) => ArrayBuffer | null; getText: (name: string) => null | string } => ({
    get: (name: string) => files[name] ?? null,
    getText: (name: string) => text[name] ?? null,
  });
  const ZONES = { 'data/info.zon': 'LAIR1, 0, 0, 0, 0, 1, 1, 1, 1, LAIR' };

  describe('negative cases', () => {
    it('returns null when the primary table is absent', () => {
      expect(loadGxtText(fsOf({}))).toBeNull();
    });

    it('rejects a primary that is not a GXT', () => {
      expect(() => loadGxtText(fsOf({ [PRIMARY_GXT]: new Uint8Array(16).buffer }))).toThrow(/GXT/);
    });

    it('skips a sibling that is missing or not a GXT', () => {
      const text = loadGxtText(
        fsOf(
          {
            [PRIMARY_GXT]: buildGxt({ ...RU_PAD, LAIR: 'LOC CAHTOC' }),
            [SIBLING_GXTS[0]]: new Uint8Array(16).buffer,
          },
          ZONES,
        ),
      );
      expect(text && textOf(text, 'LAIR')).toBe('ЛОС САНТОС');
    });

    it('keeps a key the zone and vehicle data do not name Cyrillic even if every sibling agrees', () => {
      const files: Record<string, ArrayBuffer> = { [PRIMARY_GXT]: buildGxt({ ...RU_PAD, OTHER: 'ZZ' }) };
      for (const name of SIBLING_GXTS) files[name] = buildGxt({ ...EN_PAD, OTHER: 'Los Santos' });
      const text = loadGxtText(fsOf(files, ZONES));
      expect(text && textOf(text, 'OTHER')).toBe('ПП');
    });

    it('does not read the siblings for a Latin primary', () => {
      const reads: string[] = [];
      const files: Record<string, ArrayBuffer> = { [PRIMARY_GXT]: buildGxt({ ...EN_PAD, LAIR: 'Los Santos' }) };
      const text = loadGxtText({
        get: (name) => {
          reads.push(name);

          return files[name] ?? null;
        },
        getText: () => null,
      });
      expect(text && textOf(text, 'LAIR')).toBe('Los Santos');
      expect(reads).toEqual([PRIMARY_GXT]);
    });
  });

  describe('positive cases', () => {
    it('merges the shipped sibling names for a consumed key with a Russian-layout primary', () => {
      const files: Record<string, ArrayBuffer> = { [PRIMARY_GXT]: buildGxt({ ...RU_PAD, LAIR: 'LOC CAHTOC' }) };
      for (const name of SIBLING_GXTS) files[name] = buildGxt({ ...EN_PAD, LAIR: 'Los Santos' });
      const text = loadGxtText(fsOf(files, ZONES));
      expect(text && textOf(text, 'LAIR')).toBe('Los Santos');
    });
  });
});
