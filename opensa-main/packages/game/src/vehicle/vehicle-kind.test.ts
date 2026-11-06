import { describe, expect, it } from 'vitest';

import { vehicleKind } from './vehicle-kind';

describe('vehicleKind', () => {
  describe('negative cases', () => {
    it('does not silently assign car physics to unsupported native types', () => {
      for (const type of ['trailer', 'monster', 'mtruck', '']) expect(vehicleKind(type)).toBe('unsupported');
    });

    it('does not accept near-miss quad spellings', () => {
      for (const type of ['quads', 'quadbike', 'qu ad', 'atv']) expect(vehicleKind(type)).toBe('unsupported');
    });
  });

  describe('positive cases', () => {
    it('routes native cars, motorcycles, pedal cycles and boats separately', () => {
      expect(['car', 'bike', 'bmx', 'boat'].map(vehicleKind)).toEqual(['car', 'bike', 'bicycle', 'boat']);
      expect(vehicleKind('BIKE')).toBe('bike');
      expect(vehicleKind('TRAIN')).toBe('train');
    });

    it('routes the native heli type to the flying kind', () => {
      expect(vehicleKind('heli')).toBe('heli');
      expect(vehicleKind('HELI')).toBe('heli');
    });

    it('routes the native quad type to its own four-wheel kind', () => {
      expect(vehicleKind('quad')).toBe('quad');
      expect(vehicleKind('QUAD')).toBe('quad');
    });

    it('routes the native plane type to the flying kind', () => {
      expect(vehicleKind('plane')).toBe('plane');
      expect(vehicleKind('PLANE')).toBe('plane');
    });
  });
});
