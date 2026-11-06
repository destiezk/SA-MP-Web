import { describe, expect, it } from 'vitest';

import { resolveTrainChains } from './train-chain-links';

const row = (id: number, modelId: number): { id: number; modelId: number } => ({ id, modelId });

describe('resolveTrainChains', () => {
  describe('negative cases', () => {
    it('returns nothing without rail vehicles or for an empty pool', () => {
      expect(resolveTrainChains([])).toEqual([]);
      expect(resolveTrainChains([row(1, 411), row(2, 520), row(3, 592)])).toEqual([]);
    });

    it('does not attach a carriage that has no previous train (orphan leading carriage)', () => {
      expect(resolveTrainChains([row(1, 569), row(2, 537)])).toEqual([{ carriageIds: [], leaderId: 2 }]);
    });

    it('does not attach carriages of another set to a locomotive', () => {
      expect(resolveTrainChains([row(1, 538), row(2, 569)])).toEqual([{ carriageIds: [], leaderId: 1 }]);
      expect(resolveTrainChains([row(1, 537), row(2, 570)])).toEqual([{ carriageIds: [], leaderId: 1 }]);
    });

    it('never gives a tram carriages, and an incompatible carriage ends the chain for later ones too', () => {
      expect(resolveTrainChains([row(1, 449), row(2, 569)])).toEqual([{ carriageIds: [], leaderId: 1 }]);
      expect(resolveTrainChains([row(1, 537), row(2, 570), row(3, 569)])).toEqual([{ carriageIds: [], leaderId: 1 }]);
    });

    it('a carriage never joins two chains and a new locomotive starts a new chain', () => {
      const chains = resolveTrainChains([row(1, 537), row(2, 569), row(3, 537), row(4, 590)]);
      expect(chains).toEqual([
        { carriageIds: [2], leaderId: 1 },
        { carriageIds: [4], leaderId: 3 },
      ]);
    });

    it('ignores duplicate rows of the same vehicle id', () => {
      expect(resolveTrainChains([row(1, 537), row(1, 537), row(2, 569)])).toEqual([{ carriageIds: [2], leaderId: 1 }]);
    });
  });

  describe('positive cases', () => {
    it('chains carriages to the previous created train in vehicle id order, whatever the pool order', () => {
      expect(resolveTrainChains([row(9, 590), row(7, 537), row(8, 569), row(3, 411)])).toEqual([
        { carriageIds: [8, 9], leaderId: 7 },
      ]);
    });

    it('skips unrelated vehicles that were created between the train parts', () => {
      expect(resolveTrainChains([row(1, 538), row(2, 411), row(3, 570), row(4, 520), row(5, 570)])).toEqual([
        { carriageIds: [3, 5], leaderId: 1 },
      ]);
    });

    it('keeps a lone locomotive and a lone tram as chains of one', () => {
      expect(resolveTrainChains([row(5, 449), row(9, 537)])).toEqual([
        { carriageIds: [], leaderId: 5 },
        { carriageIds: [], leaderId: 9 },
      ]);
    });
  });
});
