import { describe, expect, it } from 'vitest';

import { hydraThrustWire, landingGearWire } from './aircraft-sync-fields';

describe('landingGearWire', () => {
  describe('negative cases', () => {
    it('reports 0 for a fully extended gear (m_LandingGearAngle == 0)', () => {
      expect(landingGearWire(0)).toBe(0);
    });

    it('treats a non-finite angle as extended', () => {
      expect(landingGearWire(Number.NaN)).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('reports 1 while folded or in motion in either direction (SA-MP GetLandingGearState)', () => {
      expect(landingGearWire(1)).toBe(1);
      expect(landingGearWire(0.4)).toBe(1);
      expect(landingGearWire(-0.4)).toBe(1);
    });
  });
});

describe('hydraThrustWire', () => {
  describe('negative cases', () => {
    it('clamps the nozzle word to the native 0..5000 range and ignores bad values', () => {
      expect(hydraThrustWire(9000, 0) & 0xffff).toBe(5000);
      expect(hydraThrustWire(-5, 0) & 0xffff).toBe(0);
      expect(hydraThrustWire(Number.NaN, 0)).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('packs the current word in the low half and the previous word in the high half (0x86C / 0x86E)', () => {
      expect(hydraThrustWire(1000, 900)).toBe((900 << 16) | 1000);
    });

    it('is 0 (absent on the wire) with both nozzles at rest', () => {
      expect(hydraThrustWire(0, 0)).toBe(0);
    });
  });
});
