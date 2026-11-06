import { describe, expect, it } from 'vitest';

import type { SampProfileSource } from './samp-profile';

import { planAdditivePackage } from './additive-package-profile';

const HELD_IDE = `weap
331, brassknuckle, brassknuckle, 1, 50, 0
end
`;

function source(ide = '', missing: readonly string[] = []): SampProfileSource {
  return {
    get: (name) => (missing.includes(name) ? null : new ArrayBuffer(1)),
    getText: (name) => (name === 'data/default.ide' ? ide : null),
    names: ['data/default.ide'],
  };
}

describe('additive package profile', () => {
  describe('negative cases', () => {
    it('rejects held-model catalog mismatches instead of substituting another model', () => {
      expect(() => planAdditivePackage('held-models', source(HELD_IDE))).toThrow('catalog mismatch');
    });

    it('reports missing tuning source files', () => {
      expect(planAdditivePackage('tuning', source('', ['stereo.dff'])).missing).toEqual(['stereo.dff']);
    });
  });

  describe('positive cases', () => {
    it('plans exactly 48 component DFFs and 36 paintjob TXDs for tuning', () => {
      const plan = planAdditivePackage('tuning', source());
      expect(plan.profile).toBe('samp-additive-tuning-v1');
      expect(plan.files.filter((name) => name.endsWith('.dff'))).toHaveLength(48);
      expect(plan.files.filter((name) => name.endsWith('.txd'))).toHaveLength(36);
      expect(plan.files).toContain('hydralics.dff');
      expect(plan.files).toContain('uranus3.txd');
      expect(new Set(plan.files).size).toBe(plan.files.length);
    });
  });
});
