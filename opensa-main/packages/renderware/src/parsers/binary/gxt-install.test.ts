import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseZones } from '../text/zon.parser';
import { gxtKeyHash } from './gxt';
import { loadGxtText } from './gxt-text';

// The install next to the repo (the Russian build whose `american.gxt` is the 1C layout); skipped when absent.
const INSTALL = join(process.cwd(), '..', 'GTA San Andreas');
const haveInstall =
  existsSync(join(INSTALL, 'text', 'american.gxt')) && existsSync(join(INSTALL, 'text', 'french.gxt'));

const MONDAY_HASH = 0x219fcc17;
const TUESDAY_HASH = 0x5698fc81;
const CYRILLIC = /[\u0410-\u042f]/;
const LATIN = /[a-z]/i;
function hasControlChar(text: string): boolean {
  return [...text].some(
    (char) => char.charCodeAt(0) < 0x20 || (char.charCodeAt(0) >= 0x80 && char.charCodeAt(0) <= 0x9f),
  );
}

function load(): Map<number, string> {
  const fs = {
    get: (name: string): ArrayBuffer | null => {
      const path = join(INSTALL, name);
      if (!existsSync(path)) return null;
      const file = readFileSync(path);

      return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
    },
  };
  const text = loadGxtText({
    ...fs,
    getText: (name) => {
      const path = join(INSTALL, name);

      return existsSync(path) ? readFileSync(path, 'latin1') : null;
    },
  });
  if (!text) throw new Error('no american.gxt');

  return text;
}

describe.skipIf(!haveInstall)('install text (real files)', () => {
  describe('negative cases', () => {
    it('no zone or vehicle name is left as Latin-looking Cyrillic (every letter run is a real word or a Cyrillic word)', () => {
      const text = load();
      const zones = parseZones(readFileSync(join(INSTALL, 'data', 'info.zon'), 'latin1'));
      const names = [...new Set(zones.map((zone) => zone.label))].map((label) => text.get(gxtKeyHash(label)) ?? '');
      const mixed = names.filter((name) => CYRILLIC.test(name) && LATIN.test(name));
      expect(mixed).toEqual([]);
    });

    it('keeps text outside the zone and vehicle names Cyrillic although three western tables agree on another text', () => {
      const text = load();
      // The weekday keys whose French, Italian and Spanish text is `LUN` / `MAR` (German differs; neither is the English name).
      expect(text.get(MONDAY_HASH)).toBe('ПОН');
      expect(text.get(TUESDAY_HASH)).toBe('ВТ');
    });

    it('no HUD name contains a control or raw high byte', () => {
      const text = load();
      const keys = ['LAIR', 'LMEX', 'OCEAF', 'CALI', 'BUFFALO', 'ELEGY', 'FIRETRK'];
      for (const key of keys) expect(hasControlChar(text.get(gxtKeyHash(key)) ?? '')).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('shows the area names from the live runs as English', () => {
      const text = load();
      expect(text.get(gxtKeyHash('LAIR'))).toBe('Los Santos International');
      expect(text.get(gxtKeyHash('OCEAF'))).toBe('Ocean Flats');
      expect(text.get(gxtKeyHash('LMEX'))).toBe('Little Mexico');
      expect(text.get(gxtKeyHash('GANTB'))).toBe('Gant Bridge');
      expect(text.get(gxtKeyHash('BLUAC'))).toBe('Blueberry Acres');
    });

    it('shows vehicle names as English', () => {
      const text = load();
      expect(text.get(gxtKeyHash('BUFFALO'))).toBe('Buffalo');
      expect(text.get(gxtKeyHash('ELEGY'))).toBe('Elegy');
    });

    it('reads the zones no sibling agrees on as Cyrillic', () => {
      const text = load();
      expect(text.get(gxtKeyHash('CONF'))).toBe('ЦЕНТР КОНФЕРЕНЦИИ');
      expect(text.get(gxtKeyHash('DAM'))).toBe('ДАМБА ШЕРМАНА');
    });
  });
});
