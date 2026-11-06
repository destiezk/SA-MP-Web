import { describe, expect, it } from 'vitest';

import { GOLDEN_INPUTS, observeGolden } from './ped-golden-fixture';
import { PED_GOLDEN_EXPECTED } from './ped-golden-matrix.expected';

/**
 * PED golden matrix: every PED / non-PED `ApplyAnimation` input observed through the pure resolver,
 * the remote rig, the local owner and the remote entity (live and late-attached rig) equals what the
 * code produced before the animation-library work. With the library flag off (no store passed) the
 * accepted PED route must stay byte-for-byte the same.
 */
describe('PED golden matrix', () => {
  describe('negative cases', () => {
    it('covers at least 30 inputs, including unknown clips, delta 0, delta below 0.25 and above 1', () => {
      expect(GOLDEN_INPUTS.length).toBeGreaterThanOrEqual(30);
      expect(PED_GOLDEN_EXPECTED).toHaveLength(GOLDEN_INPUTS.length);
      const deltas = new Set(GOLDEN_INPUTS.map((input) => input.anim.delta));
      expect(deltas.has(0)).toBe(true);
      expect([...deltas].some((delta) => delta > 0 && delta < 0.25)).toBe(true);
      expect([...deltas].some((delta) => delta > 1)).toBe(true);
      expect(PED_GOLDEN_EXPECTED.filter((row) => row.resolved === null).length).toBeGreaterThanOrEqual(10);
    });

    it('never reports or plays anything for a non-PED library without a store (the old message is unchanged)', () => {
      const rows = GOLDEN_INPUTS.map((input, index) => ({ input, row: PED_GOLDEN_EXPECTED[index] })).filter(
        ({ input }) => input.anim.lib.toUpperCase() !== 'PED',
      );
      expect(rows.length).toBeGreaterThanOrEqual(6);
      for (const { input, row } of rows) {
        expect(row.resolved).toBeNull();
        expect(row.rigApplied).toBe(false);
        expect(row.localApplied).toBe(false);
        for (const message of row.warnings) {
          expect(message).toBe(`ApplyAnimation: library "${input.anim.lib}" is not available (only PED is packed)`);
        }
      }
    });
  });

  describe('positive cases', () => {
    it.each(GOLDEN_INPUTS.map((input, index) => [index, `${input.anim.lib}:${input.anim.name}`] as const))(
      'input %i (%s) is identical to the recorded baseline',
      (index) => {
        expect(observeGolden(GOLDEN_INPUTS[index])).toEqual(PED_GOLDEN_EXPECTED[index]);
      },
    );
  });
});
