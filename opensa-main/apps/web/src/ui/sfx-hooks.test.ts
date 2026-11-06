import { describe, expect, it } from 'vitest';

import { dbToGain, engineClassOf, gtaToScene } from './sfx-hooks';

describe('sfx-hooks', () => {
  describe('negative cases', () => {
    it('engineClassOf falls back to saloon for unknown/missing models', () => {
      expect(engineClassOf(undefined)).toBe('saloon');
      expect(engineClassOf(null)).toBe('saloon');
      expect(engineClassOf('')).toBe('saloon');
      expect(engineClassOf('admiral')).toBe('saloon');
    });

    it('gtaToScene keeps the axes swapped, not copied', () => {
      expect(gtaToScene([1, 2, 3])).not.toEqual({ x: 1, y: 2, z: 3 });
    });
  });

  describe('positive cases', () => {
    it('gtaToScene maps GTA Z-up (x, y, z) to scene (x, z, -y)', () => {
      expect(gtaToScene([1, 2, 3])).toEqual({ x: 1, y: 3, z: -2 });
      expect(gtaToScene([0, -5, 2])).toEqual({ x: 0, y: 2, z: 5 });
    });

    it('dbToGain converts dB offsets to linear multipliers', () => {
      expect(dbToGain(0)).toBe(1);
      expect(dbToGain(-6)).toBeCloseTo(0.501, 2);
      expect(dbToGain(-14)).toBeCloseTo(0.2, 1);
    });

    it('engineClassOf classifies known model families', () => {
      expect(engineClassOf('turismo')).toBe('sport');
      expect(engineClassOf('TURISMO')).toBe('sport'); // case-insensitive (server casing varies)
      expect(engineClassOf('sanchez')).toBe('dirtbike');
      expect(engineClassOf('pcj600')).toBe('sportsbike');
      expect(engineClassOf('freeway')).toBe('vtwin');
      expect(engineClassOf('linerunner')).toBe('macktruck');
      expect(engineClassOf('moonbeam')).toBe('van');
      expect(engineClassOf('sabre')).toBe('coupe');
      expect(engineClassOf('greenwood')).toBe('coupe');
    });
  });
});
