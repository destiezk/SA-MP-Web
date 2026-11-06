import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseZones } from '../text/zon.parser';
import { gxtKeyHash, parseGxt, parseGxtRaw, parseGxtTable } from './gxt';
import { buildGxt } from './gxt-test-builder';

const GXT_PATH = join(process.cwd(), 'tests', 'original', 'text', 'american.gxt');
const ZON_PATH = join(process.cwd(), 'tests', 'original', 'data', 'info.zon');
const haveFixtures = existsSync(GXT_PATH) && existsSync(ZON_PATH);

function readGxt(): Map<number, string> {
  const file = readFileSync(GXT_PATH);

  return parseGxt(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
}

describe('gxtKeyHash', () => {
  describe('negative cases', () => {
    it('distinct keys hash differently', () => {
      expect(gxtKeyHash('LINDEN')).not.toBe(gxtKeyHash('LMEX'));
    });
  });

  describe('positive cases', () => {
    it('is deterministic and uppercases the key', () => {
      expect(gxtKeyHash('linden')).toBe(gxtKeyHash('LINDEN'));
    });
  });
});

describe('parseGxt', () => {
  describe('negative cases', () => {
    it('throws on a non-GXT buffer', () => {
      expect(() => parseGxt(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer)).toThrow(/GXT/);
    });
  });

  describe.skipIf(!haveFixtures)('positive cases (real american.gxt)', () => {
    it('parses the file into many hashed entries', () => {
      expect(readGxt().size).toBeGreaterThan(1000);
    });

    it('resolves known district keys to their display text', () => {
      const gxt = readGxt();
      expect(gxt.get(gxtKeyHash('GAN'))).toBe('Ganton'); // the player-spawn district
      expect(gxt.get(gxtKeyHash('LINDEN'))).toBe('Linden Station');
      expect(gxt.get(gxtKeyHash('LMEX'))).toBe('Little Mexico');
      expect(gxt.get(gxtKeyHash('REST'))).toBe('Restricted Area');
    });

    it('resolves every real info.zon zone label (col 10, the GXT key) to non-empty text', () => {
      const gxt = readGxt();
      const labels = [...new Set(parseZones(readFileSync(ZON_PATH, 'latin1')).map((zone) => zone.label))];
      const named = labels.filter((label) => (gxt.get(gxtKeyHash(label)) ?? '').trim() !== '').length;
      expect(named).toBe(labels.length);
    });
  });
});

describe('parseGxtTable / parseGxtRaw', () => {
  const RUSSIAN = { LAIR: 'LOC CAHTOC NHTEPHEWNOHAL', PAD: 'A'.repeat(600) };
  const WESTERN = { LMEX: 'Little M\x9exico', PAD: 'a'.repeat(600) };

  describe('negative cases', () => {
    it('throws on a buffer without a TABL block', () => {
      expect(() => parseGxtTable(new Uint8Array(16).buffer)).toThrow(/GXT/);
      expect(() => parseGxtRaw(new Uint8Array(16).buffer)).toThrow(/GXT/);
    });

    it('parseGxtRaw keeps the stored bytes of a Russian-layout table', () => {
      expect(parseGxtRaw(buildGxt(RUSSIAN)).get(gxtKeyHash('LAIR'))).toBe('LOC CAHTOC NHTEPHEWNOHAL');
    });

    it('does not decode a western table as Cyrillic', () => {
      const table = parseGxtTable(buildGxt(WESTERN));
      expect(table.script).toBe('latin');
      expect(table.entries.get(gxtKeyHash('LMEX'))).not.toMatch(/[\u0410-\u042f]/);
    });
  });

  describe('positive cases', () => {
    it('reads a Russian-layout table as Cyrillic and reports its script', () => {
      const table = parseGxtTable(buildGxt(RUSSIAN));
      expect(table.script).toBe('cyrillic-1c');
      expect(table.entries.get(gxtKeyHash('LAIR'))).toBe('ЛОС САНТОС ИНТЕРНЕШИОНАЛ');
      expect(parseGxt(buildGxt(RUSSIAN)).get(gxtKeyHash('LAIR'))).toBe('ЛОС САНТОС ИНТЕРНЕШИОНАЛ');
    });

    it('reads the accent slots of a western table', () => {
      expect(parseGxt(buildGxt(WESTERN)).get(gxtKeyHash('LMEX'))).toBe('Little México');
    });
  });
});
