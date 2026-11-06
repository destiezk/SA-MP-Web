import { describe, expect, it } from 'vitest';

import { spawnableVehicleModels, vehicleModelsFromNames } from './vehicle-models';

describe('vehicleModelsFromNames', () => {
  describe('negative cases', () => {
    it('returns empty when no vehicles/*.dff are present', () => {
      expect(vehicleModelsFromNames(['data/gta.dat', 'vehicles/admiral.txd', 'models/wheel.dff'])).toEqual([]);
    });

    it('returns empty for an empty list', () => {
      expect(vehicleModelsFromNames([])).toEqual([]);
    });
  });

  describe('positive cases', () => {
    it('includes implemented bikes, bicycles and boats with actual asset dependencies', () => {
      expect(
        spawnableVehicleModels(
          [
            { model: 'pcj600', txd: 'pcj600', type: 'bike' },
            { model: 'bmx', txd: 'bmx', type: 'bmx' },
            { model: 'dinghy', txd: 'dinghy', type: 'boat' },
          ],
          ['pcj600.dff', 'pcj600.txd', 'bmx.dff', 'bmx.txd', 'dinghy.dff', 'dinghy.txd'],
        ),
      ).toEqual(['bmx', 'dinghy', 'pcj600']);
    });

    it('offers the flyable helicopters but never the RC ones', () => {
      expect(
        spawnableVehicleModels(
          [
            { model: 'maverick', txd: 'maverick', type: 'heli' },
            { model: 'rcraider', txd: 'rcraider', type: 'heli' },
            { model: 'rcgoblin', txd: 'rcgoblin', type: 'heli' },
          ],
          ['maverick.dff', 'maverick.txd', 'rcraider.dff', 'rcraider.txd', 'rcgoblin.dff', 'rcgoblin.txd'],
        ),
      ).toEqual(['maverick']);
    });

    it('includes the implemented quad bike with its asset dependencies', () => {
      expect(spawnableVehicleModels([{ model: 'quad', txd: 'quad', type: 'quad' }], ['quad.dff', 'quad.txd'])).toEqual([
        'quad',
      ]);
    });

    it('extracts dff basenames under vehicles/, sorted, ignoring txd and other paths', () => {
      const names = ['vehicles/sultan.dff', 'vehicles/admiral.dff', 'vehicles/admiral.txd', 'data/gta.dat'];
      expect(vehicleModelsFromNames(names)).toEqual(['admiral', 'sultan']);
    });

    it('lowercases and dedupes', () => {
      expect(vehicleModelsFromNames(['vehicles/Cheetah.dff', 'vehicles/cheetah.dff'])).toEqual(['cheetah']);
    });
  });
});

describe('spawnableVehicleModels', () => {
  describe('negative cases', () => {
    it('excludes missing textures and specialized vehicle types from the driving menu', () => {
      expect(
        spawnableVehicleModels(
          [
            { model: 'mesa', txd: 'mesa', type: 'car' },
            { model: 'freight', txd: 'freight', type: 'train' },
          ],
          ['mesa.dff', 'freight.dff', 'freight.txd'],
        ),
      ).toEqual([]);
    });
  });

  describe('negative cases (trains)', () => {
    it('never offers trains in the driving menu, even with complete assets', () => {
      expect(
        spawnableVehicleModels(
          [
            { model: 'freight', txd: 'freight', type: 'train' },
            { model: 'streak', txd: 'streak', type: 'train' },
          ],
          ['freight.dff', 'freight.txd', 'streak.dff', 'streak.txd'],
        ),
      ).toEqual([]);
    });
  });

  describe('positive cases', () => {
    it('keeps cars in the menu when trains with the same assets are filtered out', () => {
      expect(
        spawnableVehicleModels(
          [
            { model: 'freight', txd: 'freight', type: 'train' },
            { model: 'sultan', txd: 'sultan', type: 'car' },
          ],
          ['freight.dff', 'freight.txd', 'sultan.dff', 'sultan.txd'],
        ),
      ).toEqual(['sultan']);
    });

    it('connects native and loose cars beyond the old two-car demo list', () => {
      expect(
        spawnableVehicleModels(
          [
            { model: 'sultan', txd: 'sultan', type: 'car' },
            { model: 'mesa', txd: 'mesa', type: 'car' },
          ],
          ['sultan.dff', 'sultan.txd', 'vehicles/mesa.dff', 'vehicles/mesa.txd'],
        ),
      ).toEqual(['mesa', 'sultan']);
    });

    it('lists simulated aircraft (planes fly; only the RC helicopters stay excluded)', () => {
      expect(
        spawnableVehicleModels(
          [
            { model: 'dodo', txd: 'dodo', type: 'plane' },
            { model: 'rcbaron', txd: 'rcbaron', type: 'plane' },
            { model: 'rcgoblin', txd: 'rcgoblin', type: 'heli' },
          ],
          ['dodo.dff', 'dodo.txd', 'rcbaron.dff', 'rcbaron.txd', 'rcgoblin.dff', 'rcgoblin.txd'],
        ),
      ).toEqual(['dodo', 'rcbaron']);
    });
  });
});
