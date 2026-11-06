import { parseFxp } from '@opensa/renderware/parsers/text/fxp.parser';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import type { ExplosionFxName } from '../plugins/mp/explosion-rules';

import { EXPLOSION_TYPE_MAX, explosionFxCullDistance, explosionFxSystem } from '../plugins/mp/explosion-rules';
import { LayerSim } from './gta-sa-one-shot-fx-sim';

/**
 * Cross-check of the RPC 79 type -> FX-system mapping (`plugins/mp/explosion-rules`) against the REAL `effects.fxp`
 * the app ships (repo copy `game-src/original/models/effects.fxp`, byte-identical to the game file, sha-256
 * `23000555e825…`). A mapped name the library lacks would make `OneShotFx.spawn` fail silently, and the
 * per-explosion particle budget (<= 99, samp-web/docs/NATIVE_EVIDENCE.md#explosions-sound-2026-10-30) comes out of the file's emission tracks.
 * Counts mirror the recorded sim evidence (`evidence/sim-counts-real-fxp.txt`): `LayerSim.create(emitter, rng,
 * { length: 0.1 })`, summed over the drawable prims. The counts are seed-independent (`emissionTimes` is pure).
 */

const FXP_PATH = 'game-src/original/models/effects.fxp';

const systems = parseFxp(readFileSync(FXP_PATH, 'utf8'));

const mapped: readonly (null | string)[] = Array.from({ length: EXPLOSION_TYPE_MAX + 1 }, (_, type) =>
  explosionFxSystem(type),
);

const mappedNames = [...new Set(mapped.filter((name): name is ExplosionFxName => name !== null))].sort();

/** Drawable particles one named system emits once (every prims' spawn count, per-prim cap 120). */
function particleCount(name: string): number {
  const system = systems.get(name);
  if (system === undefined) {
    return -1;
  }
  let total = 0;
  for (const emitter of system.emitters) {
    total += LayerSim.create(emitter, seeded(12345), { length: 0.1 })?.count ?? 0;
  }

  return total;
}

/** Deterministic LCG (LayerSim.create needs an RNG; the particle COUNTS it reports do not depend on it). */
function seeded(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;

    return state / 4294967296;
  };
}

describe('explosion type -> FX library cross-check', () => {
  describe('negative cases', () => {
    it('leaves no mapped system name unresolved in the real effects.fxp (spawn() would fail silently)', () => {
      expect(mappedNames).toHaveLength(5);
      for (const name of mappedNames) {
        expect(systems.has(name)).toBe(true);
      }
    });

    it('never pushes a real explosion prim past the per-prim 120-particle sim cap', () => {
      for (const name of mappedNames) {
        const system = systems.get(name);
        expect(system).toBeDefined();
        for (const emitter of system?.emitters ?? []) {
          const sim = LayerSim.create(emitter, seeded(1), { length: 0.1 });
          if (sim !== null) {
            expect(sim.count).toBeLessThan(120);
          }
        }
      }
    });
  });

  describe('positive cases', () => {
    it('totals the evidenced particles per system and keeps every explosion at or below 99', () => {
      expect(mappedNames.map((name) => [name, particleCount(name)])).toStrictEqual([
        ['explosion_large', 99],
        ['explosion_medium', 74],
        ['explosion_molotov', 74],
        ['explosion_small', 72],
        ['explosion_tiny', 27],
      ]);
    });

    it('sees the same authored cull distances the rules encode (255 m, the tiny system 100 m)', () => {
      for (const name of mappedNames) {
        expect(explosionFxCullDistance(name)).toBe(systems.get(name)?.cullDist);
      }
    });
  });
});
