import { describe, expect, it } from 'vitest';

import {
  GOTHIC_STACK,
  MENU_STACK,
  MONOSPACE_STACK,
  PRICEDOWN_STACK,
  pricedownHudStack,
  SUBTITLES_STACK,
} from './font-stacks';

const GENERIC = new Set(['monospace', 'sans-serif', 'serif']);
const families = (stack: string): string[] => stack.split(',').map((name) => name.trim().replace(/["']/g, ''));

describe('font stacks', () => {
  describe('negative cases', () => {
    it('never leaves the bundled Latin-only zone font as the only family for Cyrillic glyphs', () => {
      const names = families(pricedownHudStack('SixCaps-Regular'));
      expect(names[0]).toBe('SixCaps-Regular');
      expect(names.length).toBeGreaterThan(3);
      expect(names).toContain('Impact');
      expect(GENERIC.has(names[names.length - 1] ?? '')).toBe(true);
    });

    it('has no duplicate or empty family names in any stack', () => {
      for (const stack of [GOTHIC_STACK, SUBTITLES_STACK, MENU_STACK, PRICEDOWN_STACK, MONOSPACE_STACK]) {
        const names = families(stack);
        expect(names.every((name) => name !== '')).toBe(true);
        expect(new Set(names).size).toBe(names.length);
      }
    });
  });

  describe('positive cases', () => {
    it('keeps the SA stand-in faces first so Latin text looks as before', () => {
      expect(families(GOTHIC_STACK).slice(0, 2)).toEqual(['Georgia', 'Times New Roman']);
      expect(families(SUBTITLES_STACK)[0]).toBe('Arial Black');
      expect(families(MENU_STACK).slice(0, 2)).toEqual(['Arial Narrow', 'Arial']);
      expect(families(PRICEDOWN_STACK).slice(0, 2)).toEqual(['Impact', 'Arial Black']);
      expect(families(MONOSPACE_STACK)[0]).toBe('Courier New');
    });

    it('ends every stack in a generic family after Cyrillic-capable system families', () => {
      for (const stack of [GOTHIC_STACK, SUBTITLES_STACK, MENU_STACK, PRICEDOWN_STACK, MONOSPACE_STACK]) {
        const names = families(stack);
        expect(GENERIC.has(names[names.length - 1] ?? '')).toBe(true);
        expect(names.some((name) => /DejaVu|Liberation|Noto/.test(name))).toBe(true);
      }
    });
  });
});
