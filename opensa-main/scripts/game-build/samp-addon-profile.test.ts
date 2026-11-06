import { describe, expect, it } from 'vitest';

import { planSampAddonAssets } from './samp-addon-profile';
import { auditSampAssets, type SampProfileSource } from './samp-profile';

function source(texts: Record<string, string>, names: string[]): SampProfileSource {
  return {
    get: (name) => (names.includes(name) ? new ArrayBuffer(1) : null),
    getText: (name) => texts[name] ?? null,
    names: [...Object.keys(texts), ...names],
  };
}

describe('SA-MP addon asset profile', () => {
  describe('negative cases', () => {
    it('does not hide a missing or size-mismatched collision library behind complete model dependencies', () => {
      const addon = source({ 'samp/samp.ide': 'objs\n19353, wall001, walls, 100, 0\nend' }, [
        'samp/wall001.dff',
        'samp/walls.txd',
        'samp/allsampcols.col',
      ]);
      const plan = planSampAddonAssets(addon, source({}, []));
      const packed = new Map(plan.files.map((name) => [name, { bytes: 1, chunk: 'test.zip' }]));
      packed.set('samp/allsampcols.col', { bytes: 2, chunk: 'test.zip' });
      const sizeOf = (): number => 1;
      expect(auditSampAssets(plan, sizeOf, packed).packedSizeMismatchFiles).toEqual(['samp/allsampcols.col']);
      packed.delete('samp/allsampcols.col');
      expect(auditSampAssets(plan, sizeOf, packed).packedMissingFiles).toEqual(['samp/allsampcols.col']);
    });

    it('reports unresolved dependencies without accepting an unrelated fallback model', () => {
      const addon = source({ 'samp/samp.ide': 'objs\n19353, wall001, missing, 100, 0\nend' }, ['samp/wall001.dff']);
      const native = source({}, []);
      const plan = planSampAddonAssets(addon, native);
      const audit = auditSampAssets(plan, (name) => addon.get(name)?.byteLength ?? null, new Map());
      expect(audit.missingSourceFiles).toContain('missing.txd');
      expect(audit.records[0].state).toBe('source-missing');
    });
  });

  describe('positive cases', () => {
    it('keeps addons namespaced, borrows native TXD parents and loose particle, and includes collision/material libraries', () => {
      const addon = source(
        {
          'samp/samp.ide':
            'objs\n19353, wall001, walls, 100, 0\n19836, bloodpool1, particle, 100, 0\nend\npeds\n300, lapdna, lapd1\nend',
        },
        ['samp/wall001.dff', 'samp/bloodpool1.dff', 'samp/lapdna.dff', 'samp/allsampcols.col', 'samp/materials.txd'],
      );
      const native = source({ 'data/props.ide': 'txdp\nwalls, parent\nend' }, [
        'walls.txd',
        'parent.txd',
        'lapd1.txd',
        'models/particle.txd',
        'anim/ped.ifp',
      ]);
      const plan = planSampAddonAssets(addon, native);
      expect(plan.records.find((record) => record.id === 19353)?.files).toEqual([
        'parent.txd',
        'samp/wall001.dff',
        'walls.txd',
      ]);
      expect(plan.records.find((record) => record.id === 19836)?.files).toContain('models/particle.txd');
      expect(plan.records.find((record) => record.id === 300)?.files).toEqual([
        'anim/ped.ifp',
        'lapd1.txd',
        'samp/lapdna.dff',
      ]);
      expect(plan.files).toContain('samp/allsampcols.col');
      expect(plan.files).toContain('samp/materials.txd');
      expect(plan.files).not.toContain('wall001.dff');
    });
  });
});
