import { parseDff } from '@opensa/renderware/parsers/binary/dff';
import { toArrayBuffer } from '@opensa/renderware/test-utils';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { copyMaterialEffects } from './copy-effects';

// Real vehicle fixtures are read via the engine parser (regenerate with `npm run test:fixtures`).
const INFERNUS = 'tests/original/dff/vehicle/infernus.dff';
const ADMIRAL = 'tests/original/dff/vehicle/admiral.dff';

function load(path: string): Uint8Array {
  return new Uint8Array(readFileSync(path));
}

/** Distinct env-map coefficients + count of reflective / total materials. */
function reflection(dff: Uint8Array): { coefficients: number[]; reflective: number; total: number } {
  const clump = parseDff(toArrayBuffer(dff));
  const coefficients = new Set<number>();
  let reflective = 0;
  let total = 0;
  for (const geometry of clump.geometries) {
    for (const material of geometry.materials) {
      total += 1;
      if (material.effects?.envMap) {
        reflective += 1;
        coefficients.add(Number(material.effects.envMap.coefficient.toFixed(3)));
      }
    }
  }

  return { coefficients: [...coefficients], reflective, total };
}

describe.skipIf(!(existsSync(INFERNUS) && existsSync(ADMIRAL)))('copyMaterialEffects', () => {
  describe('negative cases', () => {
    it('throws when the prototype is not a readable vehicle DFF', () => {
      expect(() => copyMaterialEffects(load(INFERNUS), new Uint8Array(64))).toThrow();
    });
  });

  describe('positive cases', () => {
    it('matches across vehicles with different material counts without throwing (admiral → infernus)', () => {
      const after = reflection(copyMaterialEffects(load(INFERNUS), load(ADMIRAL)));
      expect(after.reflective).toBe(reflection(load(INFERNUS)).reflective);
    });
  });
});
