import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseVehicleDefs } from './vehicle-defs.parser';

const idePath = join(process.cwd(), 'tests', 'original', 'data', 'vehicles.ide');

const ADMIRAL = '445, admiral, admiral, car, ADMIRAL, ADMIRAL, null, richfamily, 10, 0, 0, -1, 0.68, 0.68, 0';

describe('parseVehicleDefs', () => {
  describe('negative cases', () => {
    it('returns an empty map when there is no cars section', () => {
      expect(parseVehicleDefs('objs\n1, foo, foo, 100, 0\nend').size).toBe(0);
    });

    it('skips rows without the required model/type/handling/name columns', () => {
      const result = parseVehicleDefs('cars\n445, admiral, admiral, car\nend');
      expect(result.size).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('keeps native short boat/train rows with neutral absent wheel defaults', () => {
      const result = parseVehicleDefs(
        'cars\n430, predator, predator, boat, PREDATOR, PREDATR, null, ignore, 10, 0, 0\n537, freight, freight, train, FREIGHT, FREIGHT, null, ignore, 10, 0, 0\nend',
      );
      expect(result.get('predator')).toMatchObject({ id: 430, type: 'boat', wheelModelId: -1, wheelScale: [1, 1] });
      expect(result.get('freight')).toMatchObject({ id: 537, type: 'train', wheelScale: [1, 1] });
    });

    it('matches native whitespace tokenization for the stock Dodo row missing a comma', () => {
      const result = parseVehicleDefs(
        'cars\n593, dodo\t\tdodo, plane, DODO, DODO, van, ignore, 10, 0, 0, -1, 0.56, 0.56, -1\nend',
      );
      expect(result.get('dodo')).toMatchObject({
        handlingId: 'DODO',
        id: 593,
        model: 'dodo',
        txd: 'dodo',
        type: 'plane',
        wheelScale: [0.56, 0.56],
      });
    });

    it('parses a car row keyed by lowercased model name', () => {
      const result = parseVehicleDefs(`cars\n${ADMIRAL}\nend`);
      const def = result.get('admiral');
      expect(def).toMatchObject({
        handlingId: 'ADMIRAL',
        id: 445,
        model: 'admiral',
        txd: 'admiral',
        type: 'car',
        wheelModelId: -1,
        wheelScale: [0.68, 0.68],
      });
    });

    it('parses the real vehicles.ide (admiral + camper wheel scale)', () => {
      if (!existsSync(idePath)) {
        return;
      }
      const result = parseVehicleDefs(readFileSync(idePath, 'utf8'));
      expect(result.get('admiral')?.wheelScale).toEqual([0.68, 0.68]);
      expect(result.get('camper')?.wheelScale).toEqual([0.66, 0.66]);
    });
  });
});
