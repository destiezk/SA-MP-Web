import { describe, expect, it } from 'vitest';

import { buildPedSkinIndex, type PedSkinDef, resolvePedSkin } from './ped-skins';

const DEFS: PedSkinDef[] = [
  { id: 66, model: 'BMYPOL1' },
  { id: 9, model: 'CESAR' },
  { id: 287, model: 'WMYARMY' },
];

describe('buildPedSkinIndex', () => {
  describe('negative cases', () => {
    it('builds an empty index from absent data', () => {
      expect(buildPedSkinIndex([]).size).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('maps SA-MP ModelID → peds.ide model name', () => {
      const index = buildPedSkinIndex(DEFS);

      expect(index.get(287)).toBe('WMYARMY');
      expect(index.get(66)).toBe('BMYPOL1');
      expect(index.size).toBe(3);
    });
  });
});

describe('resolvePedSkin', () => {
  describe('negative cases', () => {
    it('falls back when the model id is unknown', () => {
      expect(resolvePedSkin(buildPedSkinIndex(DEFS), 99999, 'BMYPOL1')).toBe('BMYPOL1');
    });

    it('falls back when no skin is known (no stream-in yet)', () => {
      expect(resolvePedSkin(buildPedSkinIndex(DEFS), null, 'BMYPOL1')).toBe('BMYPOL1');
      expect(resolvePedSkin(buildPedSkinIndex(DEFS), undefined, 'BMYPOL1')).toBe('BMYPOL1');
    });
  });

  describe('positive cases', () => {
    it('resolves a streamed skin to its model name', () => {
      expect(resolvePedSkin(buildPedSkinIndex(DEFS), 287, 'BMYPOL1')).toBe('WMYARMY');
    });
  });
});
