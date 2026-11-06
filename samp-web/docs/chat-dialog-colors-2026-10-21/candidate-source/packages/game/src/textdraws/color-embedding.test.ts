import { describe, expect, it } from 'vitest';

import { embeddedColorAt, parseEmbeddedColors, stripEmbeddedColors } from './color-embedding';

describe('SA-MP six-digit colour embedding', () => {
  describe('negative cases', () => {
    it.each([
      '{AARRGGBB}',
      '{11223344}',
      '{12345}',
      '{1234567}',
      '{12345g}',
      '{ 123456}',
      '{123456',
      '~r~',
      'x{123456}',
    ])('does not read %s as a leading RGB token', (text) => {
      expect(embeddedColorAt(text)).toBeNull();
    });

    it('preserves malformed tags, literal HTML and GTA control syntax in display and stripped responses', () => {
      const literal = '<b>&~n~~k~~ACTION~ {12345678} {xyz123} {123';
      expect(parseEmbeddedColors(literal)).toStrictEqual([{ color: null, text: literal }]);
      expect(stripEmbeddedColors(literal)).toBe(literal);
    });

    it('retains all literal text around rejected and adjacent valid tokens without reparsing removed text', () => {
      expect(parseEmbeddedColors('{nope}{ff0000}a{12345678}{00ff00}<script>')).toStrictEqual([
        { color: null, text: '{nope}' },
        { color: 0xff0000, text: 'a{12345678}' },
        { color: 0x00ff00, text: '<script>' },
      ]);
      expect(stripEmbeddedColors('{12{ffffff}3456}')).toBe('{123456}');
    });
  });

  describe('positive cases', () => {
    it('accepts black and mixed-case exact RGB tokens and leaves the next character intact', () => {
      expect(embeddedColorAt('{000000}')).toBe(0);
      expect(embeddedColorAt('{aB09eF}tail')).toBe(0xab09ef);
      expect(parseEmbeddedColors('base{000000}black{aB09eF}mixed')).toStrictEqual([
        { color: null, text: 'base' },
        { color: 0, text: 'black' },
        { color: 0xab09ef, text: 'mixed' },
      ]);
    });

    it('retains colour through real tabs/newlines without interpreting tilde escapes', () => {
      expect(parseEmbeddedColors('{ff0000}a\t~n~\nb')).toStrictEqual([{ color: 0xff0000, text: 'a\t~n~\nb' }]);
    });

    it('handles tag-only/empty fields, merges repeated colours and starts each field with inherited colour', () => {
      expect(parseEmbeddedColors('')).toStrictEqual([]);
      expect(parseEmbeddedColors('{abcdef}')).toStrictEqual([]);
      expect(parseEmbeddedColors('{112233}a{112233}b')).toStrictEqual([{ color: 0x112233, text: 'ab' }]);
      expect(parseEmbeddedColors('next')).toStrictEqual([{ color: null, text: 'next' }]);
    });

    it('strips only valid original tokens in a bounded large dialog body', () => {
      const text = '{ff0000}a{00ff00}b'.repeat(200);
      expect(text.length).toBe(3600);
      expect(stripEmbeddedColors(text)).toBe('ab'.repeat(200));
      expect(parseEmbeddedColors(text)).toHaveLength(400);
    });
  });
});
