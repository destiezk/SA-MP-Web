import { describe, expect, it } from 'vitest';

import type { ObjectModelSources } from '../server-world/object-model-loader';

import { buildPedModelCatalog } from './gta-sa-ped-catalog';

function source(texts: Record<string, string>, names: string[] = []): ObjectModelSources {
  return {
    get: (): null => null,
    getText: (name: string): null | string => texts[name] ?? null,
    names: [...Object.keys(texts), ...names],
  };
}

describe('SA-MP ped catalog', () => {
  describe('negative cases', () => {
    it('never replaces a native skin ID or invents missing skin mappings', () => {
      const catalog = buildPedModelCatalog(
        source({
          'data/peds.ide': 'peds\n7, male01, male01\nend',
          'samp/samp.ide': 'peds\n7, impostor, impostor\nend',
        }),
      );
      expect([...catalog.values()]).toEqual([{ id: 7, model: 'male01', txd: 'male01' }]);
    });
  });

  describe('positive cases', () => {
    it('resolves addon models in their namespace while borrowing a native TXD', () => {
      const catalog = buildPedModelCatalog(
        source(
          {
            'data/peds.ide': 'peds\n280, lapd1, lapd1\nend',
            'samp/samp.ide': 'peds\n300, lapdna, lapd1\n303, lapdpc, lapdpc\nend',
          },
          ['samp/lapdna.dff', 'samp/lapdpc.dff', 'samp/lapdpc.txd', 'lapd1.txd'],
        ),
      );
      expect(catalog.get('samp/lapdna')).toEqual({ id: 300, model: 'samp/lapdna', txd: 'lapd1' });
      expect(catalog.get('samp/lapdpc')).toEqual({ id: 303, model: 'samp/lapdpc', txd: 'samp/lapdpc' });
    });
  });
});
