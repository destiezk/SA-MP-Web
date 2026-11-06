import { describe, expect, it } from 'vitest';

import { ammoText, formatMoney, HUD_COLOUR_RGB, HUD_COLOURS } from './hud-native';

describe('formatMoney', () => {
  describe('negative cases', () => {
    it('shows debt in red as -$ with seven digits, not clamped to zero', () => {
      expect(formatMoney(-250)).toEqual({ color: HUD_COLOURS.red, rgb: HUD_COLOUR_RGB.red, text: '-$0000250' });
    });

    it('treats a non-finite total as $0 instead of printing NaN', () => {
      expect(formatMoney(NaN).text).toBe('$00000000');
      expect(formatMoney(Infinity).text).toBe('$00000000');
    });
  });

  describe('positive cases', () => {
    it('pads a positive total to eight digits in HUD green', () => {
      expect(formatMoney(1000)).toEqual({ color: HUD_COLOURS.green, rgb: HUD_COLOUR_RGB.green, text: '$00001000' });
      expect(formatMoney(0).text).toBe('$00000000');
    });

    it('truncates fractions and keeps wider totals intact', () => {
      expect(formatMoney(12.9).text).toBe('$00000012');
      expect(formatMoney(123456789).text).toBe('$123456789');
    });
  });
});

describe('ammoText', () => {
  describe('negative cases', () => {
    it('draws no ammo while unarmed', () => {
      expect(ammoText({ clip: 0, name: null, reserve: 0 })).toBeNull();
    });

    it.each([
      'KNIFE',
      'BASEBALLBAT',
      'CHAINSAW',
      'CANE',
      'FLOWERS',
      'PARACHUTE',
      'DETONATOR',
      'NIGHTVISION',
      'INFRARED',
    ])('draws no counter for %s (native DrawAmmo: slot <= 1, gift, parachute, USE)', (name) => {
      expect(ammoText({ clip: 0, name, reserve: 1 })).toBeNull();
      expect(ammoText({ clip: 0, name, reserve: 0 })).toBeNull();
    });

    it('draws a knife with ammo 1 as nothing, never 1-0', () => {
      expect(ammoText({ clip: 0, name: 'KNIFE', reserve: 1 })).not.toBe('1-0');
      expect(ammoText({ clip: 0, name: 'KNIFE', reserve: 1 })).toBeNull();
    });

    it('draws no ammo for a 9999+ reserve or non-finite counts', () => {
      expect(ammoText({ clip: 17, name: 'PISTOL', reserve: 9999 })).toBeNull();
      expect(ammoText({ clip: NaN, name: 'PISTOL', reserve: 5 })).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('prints reserve-clip like CHud::DrawAmmo', () => {
      expect(ammoText({ clip: 17, name: 'PISTOL', reserve: 83 })).toBe('83-17');
      expect(ammoText({ clip: 0, name: 'MINIGUN', reserve: 500 })).toBe('500-0');
    });

    it('prints a grenade x5 as 5 (clip 1 in weapon.dat), never 4-1', () => {
      expect(ammoText({ clip: 1, name: 'GRENADE', reserve: 4 })).toBe('5');
      expect(ammoText({ clip: 1, name: 'GRENADE', reserve: 4 })).not.toBe('4-1');
    });

    it.each(['GRENADE', 'TEARGAS', 'MOLOTOV', 'RLAUNCHER', 'RLAUNCHER_HS', 'SATCHEL_CHARGE'])(
      'prints only the total for single-clip %s',
      (name) => {
        expect(ammoText({ clip: 1, name, reserve: 2 })).toBe('3');
      },
    );

    it('keeps reserve-clip for the large-clip utility weapons', () => {
      expect(ammoText({ clip: 200, name: 'SPRAYCAN', reserve: 0 })).toBe('0-200');
      expect(ammoText({ clip: 36, name: 'CAMERA', reserve: 0 })).toBe('0-36');
    });

    it('prints only the total for single-shot weapons, the country rifle included', () => {
      expect(ammoText({ clip: 1, name: 'COUNTRYRIFLE', reserve: 9 })).toBe('10');
      expect(ammoText({ clip: 1, name: 'COUNTRYRIFLE', reserve: 9 })).not.toBe('9-1');
      expect(ammoText({ clip: 1, name: 'SHOTGUN', reserve: 29 })).toBe('30');
      expect(ammoText({ clip: 0, name: 'SNIPERRIFLE', reserve: 20 })).toBe('20');
    });
  });
});
