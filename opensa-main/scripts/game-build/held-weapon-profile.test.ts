import { describe, expect, it } from 'vitest';

import { HELD_FIREARMS } from '../../packages/game/src/weapons/held-weapon-models';
import { planHeldWeaponAssets } from './held-weapon-profile';
import type { SampProfileSource } from './samp-profile';

function source(extra = '', missing: readonly string[] = []): SampProfileSource {
  const ide = `weap\n${[...HELD_FIREARMS.values()]
    .map(({ modelId, modelName }) => `${modelId}, ${modelName}, ${modelName}, 1, 50, 0`)
    .join('\n')}\nend\n${extra}`;

  return {
    get: (name) => (missing.includes(name) ? null : new ArrayBuffer(1)),
    getText: (name) => (name === 'data/default.ide' ? ide : null),
    names: ['data/default.ide'],
  };
}

describe('held firearm asset profile', () => {
  describe('negative cases', () => {
    it('rejects missing catalog mappings instead of silently substituting another model', () => {
      expect(() => planHeldWeaponAssets({ ...source(), getText: () => '' })).toThrow('catalog mismatch');
    });

    it('reports missing authored files', () => {
      expect(planHeldWeaponAssets(source('', ['m4.dff', 'm4.txd'])).missing).toEqual(['m4.dff', 'm4.txd']);
    });

    it('rejects cyclic TXD dependencies', () => {
      expect(() => planHeldWeaponAssets(source('txdp\nm4, shared\nshared, m4\nend'))).toThrow('parent cycle');
    });
  });

  describe('positive cases', () => {
    it('includes exactly fourteen native gun models and their real texture dependencies', () => {
      const plan = planHeldWeaponAssets(source('txdp\nm4, shared\nshared, parent\nend'));
      expect(plan.missing).toEqual([]);
      expect(plan.files.filter((name) => name.endsWith('.dff'))).toHaveLength(14);
      expect(plan.files.filter((name) => name.endsWith('.txd'))).toHaveLength(16);
      expect(plan.files).toContain('shared.txd');
      expect(plan.files).toContain('parent.txd');
      expect(new Set(plan.files).size).toBe(plan.files.length);
    });
  });
});
