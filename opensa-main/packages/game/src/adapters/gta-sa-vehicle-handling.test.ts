import { parseBikeHandling, parseBoatHandling, parseHandling } from '@opensa/renderware';
import { describe, expect, it } from 'vitest';

import { parseFlyingHandling } from '../vehicle/flying-handling';
import { resolveGtaVehicleHandling } from './gta-sa-vehicle-handling';

const nativeFields = (): string[] => {
  const fields = Array<string>(29).fill('0');
  fields[0] = '1400';
  fields[1] = '3400';
  fields[5] = '-0.1';
  fields[28] = '0.6';

  return fields;
};

describe('resolveGtaVehicleHandling', () => {
  describe('negative cases', () => {
    it.each([
      [0, ''],
      [0, ' '],
      [0, '0'],
      [0, '-1'],
      [0, 'Infinity'],
      [1, ''],
      [1, '0'],
      [1, '-1'],
      [1, 'NaN'],
      [3, ''],
      [3, 'NaN'],
      [4, ''],
      [4, 'Infinity'],
      [5, ''],
      [5, '-Infinity'],
      [28, ''],
      [28, ' '],
      [28, 'NaN'],
      [28, 'Infinity'],
      [28, '-0.6'],
    ])('refuses collision provenance with invalid source field %i=%s', (index, raw) => {
      const fields = nativeFields();
      fields[index] = raw;
      const value = resolveGtaVehicleHandling({ fields, id: 'SULTAN' });
      expect(value).not.toHaveProperty('collisionDamageMultiplier');
      expect(Number.isFinite(value.mass)).toBe(true);
    });

    it('does not infer collision support from defaults or a truncated native row', () => {
      expect(resolveGtaVehicleHandling()).not.toHaveProperty('collisionDamageMultiplier');
      expect(resolveGtaVehicleHandling({ fields: nativeFields().slice(0, 28), id: 'TRUNCATED' })).not.toHaveProperty(
        'collisionDamageMultiplier',
      );
    });

    it('keeps missing specialized settings absent and uses finite base defaults', () => {
      const value = resolveGtaVehicleHandling({ fields: ['NaN'], id: 'BAD' });
      expect(value.flying).toBeUndefined();
      expect(value.mass).toBe(1500);
      expect(value.bike).toBeUndefined();
      expect(value.boat).toBeUndefined();
    });

    it('falls back to typical car suspension limits when the row is missing or has none', () => {
      expect(resolveGtaVehicleHandling()).toMatchObject({ suspensionLowerLimit: -0.35, suspensionUpperLimit: 0.35 });
      expect(resolveGtaVehicleHandling({ fields: ['NaN'], id: 'BAD' })).toMatchObject({
        suspensionLowerLimit: -0.35,
        suspensionUpperLimit: 0.35,
      });
    });
  });

  describe('positive cases', () => {
    it.each(['0', '0.6'])('retains unconverted native collision multiplier %s with genuine source handling', (raw) => {
      const fields = nativeFields();
      fields[28] = raw;
      const base = parseHandling('SULTAN ' + fields.join(' ')).get('SULTAN');
      expect(resolveGtaVehicleHandling(base)).toMatchObject({
        centerOfMass: [0, 0, -0.1],
        collisionDamageMultiplier: Number(raw),
        mass: 1400,
        turnMass: 3400,
      });
      expect(base?.fields).toEqual(fields);
    });

    it('connects native base and bike fields without converting degrees twice', () => {
      const base = parseHandling('BIKE 500 195 4 0 0.05 -0.09 103 1.6 0.9 0.48 5 190 50 5 R P 15 0.5 0 35').get('BIKE');
      const bike = parseBikeHandling('! BIKE 0.35 0.15 0.34 0.1 45 38 0.93 0.7 0.5 0.1 35 -40 -0.009 0.7 0.6').get(
        'BIKE',
      );
      expect(resolveGtaVehicleHandling(base, bike)).toMatchObject({
        bike: { maxLeanDegrees: 45, speedSteer: 0.7 },
        centerOfMass: [0, 0.05, -0.09],
        mass: 500,
        percentSubmerged: 103,
        turnMass: 195,
      });
    });

    it('attaches an owned copy of the native flying row', () => {
      const row = parseFlyingHandling(
        '$ MAVERICK 0.6 0.85 -0.0005 0.005 0.03 0.001 1.5 0.001 1.5 0.6 0.002 0.2 1.0 0.2 0.9985 0.992 0.992 0.996 0.5 0.5 10.0',
      ).get('MAVERICK')!;
      const value = resolveGtaVehicleHandling(undefined, undefined, undefined, row);
      expect(value.flying).toMatchObject({ formLift: 0.6, moveRes: 0.9985, thrust: 0.6 });
      value.flying!.turnRes[0] = 0;
      expect(row.turnRes[0]).toBe(0.992);
    });

    it('owns boat resistance vectors instead of borrowing parser arrays', () => {
      const boat = parseBoatHandling('% DINGHY 0.7 0.6 0.4 5 0.3 -0.8 3 0.94 0.993 0.997 0.85 0.94 0.94 3').get(
        'DINGHY',
      )!;
      const value = resolveGtaVehicleHandling(undefined, undefined, boat);
      expect(value.boat).toMatchObject({ aquaplaneForce: 5, moveResistance: [0.94, 0.993, 0.997] });
      value.boat!.moveResistance[0] = 0;
      expect(boat.moveRes[0]).toBe(0.94);
    });

    it('resolves the native suspension limits from car-row columns 23/24', () => {
      const fields = Array<string>(29).fill('0');
      fields[23] = '0.50';
      fields[24] = '-0.20';
      expect(resolveGtaVehicleHandling({ fields, id: 'RUSTLER' })).toMatchObject({
        suspensionLowerLimit: -0.2,
        suspensionUpperLimit: 0.5,
      });
    });
  });
});
