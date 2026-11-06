import { describe, expect, it } from 'vitest';

import { CJ_DEFAULT_ASSETS } from '../../packages/game/src/adapters/gta-sa-cj-assets';
import { planCjAssets } from './cj-profile';

describe('CJ default outfit asset profile', () => {
  describe('negative cases', () => {
    it('reports missing authored parts instead of borrowing a same-named native map model', () => {
      const plan = planCjAssets({ get: () => new ArrayBuffer(1) }, { get: () => null });
      expect(plan.entries.map((entry) => entry.name)).toEqual(['cj/player.dff']);
      expect(plan.missing).toContain('player:head.dff');
      expect(plan.missing).toHaveLength(10);
    });
  });

  describe('positive cases', () => {
    it('borrows only the base skeleton from native and isolates every outfit file under cj/', () => {
      const native = new ArrayBuffer(1);
      const player = new ArrayBuffer(2);
      const plan = planCjAssets({ get: () => native }, { get: () => player });
      expect(plan.missing).toEqual([]);
      expect(plan.entries).toHaveLength(CJ_DEFAULT_ASSETS.length);
      expect(plan.entries.every((entry) => entry.name.startsWith('cj/'))).toBe(true);
      expect(plan.entries[0].bytes).toBe(native);
      expect(plan.entries.slice(1).every((entry) => entry.bytes === player)).toBe(true);
    });
  });
});
