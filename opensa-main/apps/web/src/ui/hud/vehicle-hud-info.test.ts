import { describe, expect, it } from 'vitest';

import { buildVehicleHudIndex, hudVehicleOf } from './vehicle-hud-info';

const defs = [
  { gameName: 'INFERNU', id: 411, type: 'car' },
  { gameName: 'BEAGLE', id: 511, type: 'plane' },
  { gameName: 'VORTEX', id: 539, type: 'plane' },
  { gameName: 'HUNTER', id: 425, type: 'heli' },
  { gameName: 'SHAMAL', id: 519, type: 'PLANE ' },
];

describe('buildVehicleHudIndex', () => {
  describe('negative cases', () => {
    it('knows no vehicle from an empty list and marks road vehicles, bikes and boats as neither plane nor aircraft', () => {
      expect(buildVehicleHudIndex([]).size).toBe(0);
      const index = buildVehicleHudIndex([
        ...defs,
        { gameName: 'BMX', id: 481, type: 'bmx' },
        { gameName: 'REEFER', id: 453, type: 'boat' },
      ]);
      for (const id of [411, 481, 453]) {
        expect(index.get(id)).toMatchObject({ aircraft: false, plane: false });
      }
    });

    it('keeps the first row when an id repeats', () => {
      const index = buildVehicleHudIndex([...defs, { gameName: 'OTHER', id: 411, type: 'plane' }]);
      expect(index.get(411)).toEqual({ aircraft: false, gameName: 'INFERNU', plane: false });
    });

    it('keeps a helicopter out of the plane radar branch and the Vortex out of it too (Radar.cpp:1623)', () => {
      const index = buildVehicleHudIndex(defs);
      expect(index.get(425)).toMatchObject({ aircraft: true, plane: false });
      expect(index.get(539)).toMatchObject({ aircraft: true, plane: false });
    });
  });

  describe('positive cases', () => {
    it('flags planes (any case, padded) as plane and aircraft and carries the GXT key', () => {
      const index = buildVehicleHudIndex(defs);
      expect(index.get(511)).toEqual({ aircraft: true, gameName: 'BEAGLE', plane: true });
      expect(index.get(519)).toEqual({ aircraft: true, gameName: 'SHAMAL', plane: true });
    });
  });
});

describe('hudVehicleOf', () => {
  describe('negative cases', () => {
    it('knows nothing about an unknown model, even with a text', () => {
      expect(hudVehicleOf(undefined, 'Infernus')).toBeNull();
    });

    it('has no name for a missing or blank GXT text but keeps the vehicle itself', () => {
      const info = { aircraft: false, gameName: 'INFERNU', plane: false };
      expect(hudVehicleOf(info, undefined)).toEqual({ aircraft: false, name: null });
      expect(hudVehicleOf(info, '   ')).toEqual({ aircraft: false, name: null });
    });

    it('keeps the aircraft flag when the GXT text is missing, so the area name still hides in a plane', () => {
      const info = { aircraft: true, gameName: 'BEAGLE', plane: true };
      expect(hudVehicleOf(info, undefined)).toEqual({ aircraft: true, name: null });
      expect(hudVehicleOf(info, '')).toEqual({ aircraft: true, name: null });
    });
  });

  describe('positive cases', () => {
    it('trims the name and keeps the aircraft flag', () => {
      expect(hudVehicleOf({ aircraft: true, gameName: 'BEAGLE', plane: true }, ' Beagle ')).toEqual({
        aircraft: true,
        name: 'Beagle',
      });
    });
  });
});
