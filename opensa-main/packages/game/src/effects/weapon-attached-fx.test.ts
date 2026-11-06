import type { Points } from 'three';

import { Group, Matrix4, Texture, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import type { WeaponFxEmitter, WeaponFxSystem } from './weapon-attached-fx';

import { WeaponAttachedFx } from './weapon-attached-fx';

/**
 * The attached looping weapon FX runtime (the spraycan/extinguisher/flamethrower streams and the
 * molotov hand flame), exercised on synthetic `effects.fxp` systems that mirror the REAL tracks the
 * evidence dump recorded (`samp-web/docs/NATIVE_EVIDENCE.md#weapon-effects-evidence-2026-10-30`
 * + the repo copy the app ships): molotov_flame = 50/s constant, 0.5 s life; the extinguisher =
 * a 0→20/s ramp keyed over 1 s. What these tests pin: the looping chunk cadence, the steady-state
 * particle budget, the world-fixed chunk compensation, the matrix placement and the bounds. The
 * particle maths itself is the accepted `LayerSim` (covered by the adapters suite).
 *
 * The emitter literals are plain objects matching the renderware shapes via the module's exported
 * aliases — this folder must not import renderware (the game-layer boundary rule).
 */

/** The glow layer the map coronas/particles ride (packages/renderware GLOW_LAYER, pinned — the
 * boundary keeps the real constant out of reach; explosion-flash.ts carries the same pin). */
const GLOW_LAYER = 2;

const keys = (...pairs: [number, number][]): { time: number; value: number }[] =>
  pairs.map(([time, value]) => ({ time, value }));

function emitter(
  name: string,
  texture: string,
  rate: { time: number; value: number }[],
  life = 0.5,
  dstBlendId = 1,
): WeaponFxEmitter {
  return {
    alphaOn: true,
    dstBlendId,
    name,
    srcBlendId: 4,
    texture,
    tracks: new Map<string, { time: number; value: number }[]>([
      ['emdir.diry', keys([0, 1])],
      ['emlife.life', keys([0, life])],
      ['emrate.rate', rate],
      ['emspeed.speed', keys([0, 0.4])],
      ['size.sizex', keys([0, 0.15], [1, 0.1])],
    ]),
  };
}

function systemOf(name: string, emitters: WeaponFxEmitter[]): WeaponFxSystem {
  return { boundingSphere: [0, 0, 0, 0], cullDist: 15, emitters, name };
}

/** molotov_flame's authored shape: 50/s constant, 0.5 s life (evidence dump). */
const MOLOTOV_RATE = keys([0, 50]);
/** extinguisher `chunks` prim shape: 0 -> 20/s ramp keyed over 1 s (evidence dump). */
const RAMP_RATE = keys([0, 0], [1, 20]);

function harness(maxActive?: number, maxParticlesPerChunk?: number): { fx: WeaponAttachedFx; parent: Group } {
  const parent = new Group();
  const library = {
    systems: new Map<string, WeaponFxSystem>([
      ['flame', systemOf('flame', [emitter('prim', 'spark', MOLOTOV_RATE)])],
      ['haze', systemOf('haze', [emitter('heathaze', 'spark', MOLOTOV_RATE)])],
      ['nosprite', systemOf('nosprite', [emitter('prim', 'absent', MOLOTOV_RATE)])],
      ['ramp', systemOf('ramp', [emitter('chunks', 'spark', RAMP_RATE, 1)])],
      ['two', systemOf('two', [emitter('a', 'spark', MOLOTOV_RATE), emitter('b', 'smoke', MOLOTOV_RATE, 0.5, 5)])],
    ]),
    textures: new Map<string, Texture>([
      ['smoke', new Texture()],
      ['spark', new Texture()],
    ]),
  };
  let seed = 7;
  const random = (): number => {
    seed = (seed * 16807) % 2147483647;

    return seed / 2147483647;
  };
  const fx = new WeaponAttachedFx({
    glowLayer: GLOW_LAYER,
    library,
    maxActive,
    maxParticlesPerChunk,
    parent,
    random,
    viewportUniform: { value: 1080 },
  });

  return { fx, parent };
}

const frame = (
  position: readonly [number, number, number],
  direction: readonly [number, number, number] = [0, 1, 0],
): { direction: readonly [number, number, number]; kind: 'frame'; position: readonly [number, number, number] } => ({
  direction,
  kind: 'frame',
  position,
});

describe('WeaponAttachedFx', () => {
  describe('negative cases', () => {
    it('refuses unknown systems, haze-only systems and systems whose sprites are missing', () => {
      const { fx, parent } = harness();
      expect(fx.serve('k', 'nope', frame([0, 0, 0]))).toBe(false);
      expect(fx.serve('k', 'haze', frame([0, 0, 0]))).toBe(false);
      expect(fx.serve('k', 'nosprite', frame([0, 0, 0]))).toBe(false);
      expect(fx.serve('k', null, frame([0, 0, 0]))).toBe(false);
      expect(parent.children).toHaveLength(0);
      expect(fx.stats().spawned).toBe(0);
    });

    it('refuses new instances while disabled and hides the live ones', () => {
      const { fx, parent } = harness();
      expect(fx.serve('k', 'flame', frame([0, 0, 0]))).toBe(true);
      fx.setEnabled(false);
      expect(parent.children[0]?.visible).toBe(false);
      expect(fx.serve('k2', 'flame', frame([0, 0, 0]))).toBe(false);
      expect(fx.activeCount()).toBe(1);
      fx.setEnabled(true);
      expect(parent.children[0]?.visible).toBe(true);
    });
  });

  describe('looping lifecycle', () => {
    it('parents one group per key, emits the first chunk on the next update and keeps the stream going', () => {
      const { fx, parent } = harness();
      expect(fx.serve('r1', 'flame', frame([1, 2, 3]))).toBe(true);
      expect(parent.children).toHaveLength(1);
      expect(parent.children[0]?.name).toBe('attached:flame');
      fx.update(0.016);
      const stats = fx.stats();
      expect(stats.chunks).toBe(1);
      expect(stats.particles).toBeGreaterThan(0);
      for (let i = 0; i < 10 && fx.stats().chunks < 2; i += 1) {
        fx.update(0.05);
      } // frame-stepped past the 0.5 s window (a single update is clamped to one bounded step)
      expect(fx.stats().chunks).toBeGreaterThanOrEqual(2); // the window is covered back-to-back
      expect(fx.stats().spawned).toBe(1);
    });

    it('holds ~rate × life live particles for a constant-rate prim (molotov_flame: 50/s × 0.5 s)', () => {
      const { fx } = harness();
      fx.serve('r1', 'flame', frame([0, 0, 0]));
      for (let i = 0; i < 60; i += 1) {
        fx.update(1 / 30);
      } // 2 s at 30 fps — well past the first chunk boundary
      const particles = fx.stats().particles;
      expect(particles).toBeGreaterThanOrEqual(25);
      expect(particles).toBeLessThanOrEqual(55); // 25 steady + at most one overlapping chunk (25) − deaths
    });

    it('spreads the extinguisher ramp over its keyed span (1 s), not the chunk length', () => {
      const { fx } = harness();
      fx.serve('r1', 'ramp', frame([0, 0, 0]));
      fx.update(0.1);
      expect(fx.stats().chunks).toBe(1); // the ramping chunk is still inside its 1 s window
      for (let i = 0; i < 20 && fx.stats().chunks < 2; i += 1) {
        fx.update(0.05);
      }
      expect(fx.stats().chunks).toBe(2); // the window rolled over exactly once
    });

    it('serves every drawable prim of one system as its own Points layer', () => {
      const { fx } = harness();
      fx.serve('r1', 'two', frame([0, 0, 0]));
      fx.update(0.016);
      expect(fx.groupOf('r1')?.children).toHaveLength(2);
      expect(fx.stats().chunks).toBe(2);
    });

    it('stops the emission on null and disposes the instance once the particles died out', () => {
      const { fx, parent } = harness();
      fx.serve('r1', 'flame', frame([0, 0, 0]));
      fx.update(0.016);
      expect(fx.serve('r1', null, frame([0, 0, 0]))).toBe(true);
      expect(fx.stats().stopping).toBe(1);
      expect(fx.stats().active).toBe(1); // live particles keep rendering while they die out
      for (let i = 0; i < 30; i += 1) {
        fx.update(0.05);
      } // 1.5 s: past the 0.5 s window + 0.5 s life
      expect(fx.stats().active).toBe(0);
      expect(parent.children).toHaveLength(0);
    });

    it('revives a stopping instance when re-fired before the particles died', () => {
      const { fx } = harness();
      fx.serve('r1', 'flame', frame([0, 0, 0]));
      fx.update(0.016);
      fx.serve('r1', null, frame([0, 0, 0]));
      fx.update(0.1);
      expect(fx.serve('r1', 'flame', frame([0, 0, 0]))).toBe(true);
      expect(fx.stats().stopping).toBe(0);
      expect(fx.stats().spawned).toBe(1); // the same instance, not a rebuild
      fx.update(0.016);
      expect(fx.stats().chunks).toBeGreaterThanOrEqual(2); // emission resumed at once
    });

    it('rebuilds the instance when the key switches systems (spray -> flame)', () => {
      const { fx } = harness();
      fx.serve('r1', 'flame', frame([0, 0, 0]));
      fx.update(0.016);
      expect(fx.serve('r1', 'two', frame([0, 0, 0]))).toBe(true);
      expect(fx.stats().spawned).toBe(2);
      expect(fx.stats().active).toBe(1);
    });
  });

  describe('bounds', () => {
    it('never exceeds maxActive: the oldest key is disposed for a new one', () => {
      const { fx, parent } = harness(1);
      fx.serve('a', 'flame', frame([0, 0, 0]));
      fx.update(0.016);
      fx.serve('b', 'flame', frame([5, 0, 0]));
      expect(fx.activeCount()).toBe(1);
      expect(fx.keysOf()).toStrictEqual(['b']);
      expect(parent.children).toHaveLength(1);
      expect(fx.stats().evicted).toBe(1);
    });

    it('clamps each chunk to the per-chunk particle cap', () => {
      const { fx } = harness(undefined, 8);
      fx.serve('r1', 'flame', frame([0, 0, 0])); // 50/s × 0.5 s would be 25 without the cap
      fx.update(0.016);
      const particles = fx.stats().particles;
      expect(particles).toBeGreaterThan(0);
      expect(particles).toBeLessThanOrEqual(8); // the cap scales the emission down evenly (rounding may drop one)
    });

    it('never integrates more than one bounded frame step (a tab resume must not fast-forward)', () => {
      const { fx } = harness();
      fx.serve('r1', 'flame', frame([0, 0, 0]));
      fx.update(60); // a hypothetical minute-long freeze frame
      expect(fx.stats().chunks).toBe(1); // only the bounded 0.05 s elapsed
    });
  });

  describe('placement', () => {
    it('keeps already-emitted frame chunks at their world origin while the instance moves', () => {
      const { fx } = harness();
      // The ramp system (1 s window, 1 s life) keeps chunk 1 alive while chunk 2 rolls over.
      fx.serve('r1', 'ramp', frame([2, 0, 0]));
      fx.update(0.016); // chunk 1 emitted at (2,0,0)
      fx.serve('r1', 'ramp', frame([6, 0, 0])); // the shooter walked 4 m while spraying
      for (let i = 0; i < 25 && fx.stats().chunks < 2; i += 1) {
        fx.update(0.05); // frame-stepped past the 1 s window
      }
      fx.update(0.016); // chunk 2 emitted at (6,0,0)
      const group = fx.groupOf('r1');
      expect(group).not.toBeNull();
      const points = group!.children[0] as Points;
      const draw = points.geometry.drawRange.count;
      expect(draw).toBeGreaterThan(1);
      const positions = points.geometry.getAttribute('position');
      const world = (slot: number): Vector3 =>
        new Vector3(positions.getX(slot), positions.getY(slot), positions.getZ(slot))
          .applyQuaternion(group!.quaternion)
          .add(group!.position);
      // Chunk 1's particles render around the OLD origin; chunk 2's around the new one.
      expect(world(0).distanceTo(new Vector3(2, 0, 0))).toBeLessThan(0.5);
      expect(world(draw - 1).distanceTo(new Vector3(6, 0, 0))).toBeLessThan(0.5);
    });

    it('applies matrix placement verbatim: particles ride the hand (no world compensation)', () => {
      const { fx } = harness();
      const matrix = new Matrix4().makeTranslation(50, 60, 70);
      fx.serve('local:molotov', 'flame', { kind: 'matrix', matrix });
      fx.update(0.016);
      fx.serve('local:molotov', 'flame', { kind: 'matrix', matrix });
      fx.update(0.016);
      const group = fx.groupOf('local:molotov');
      expect(group).not.toBeNull();
      expect(group!.matrixAutoUpdate).toBe(false);
      // The sim's local particles are NOT re-based by the matrix: positions stay near the origin.
      const points = group!.children[0] as Points;
      const positions = points.geometry.getAttribute('position');
      const draw = points.geometry.drawRange.count;
      expect(draw).toBeGreaterThan(0);
      for (let i = 0; i < draw; i += 1) {
        expect(Math.abs(positions.getX(i))).toBeLessThan(1);
        expect(Math.abs(positions.getY(i))).toBeLessThan(1);
        expect(Math.abs(positions.getZ(i))).toBeLessThan(1);
      }
    });

    it('points the frame instance along the fire direction (+Y of the native system matrix)', () => {
      const { fx } = harness();
      fx.serve('r1', 'flame', frame([0, 0, 0], [0, 0, 1])); // firing straight up
      const group = fx.groupOf('r1')!;
      const along = new Vector3(0, 1, 0).applyQuaternion(group.quaternion);
      expect(along.x).toBeCloseTo(0);
      expect(along.y).toBeCloseTo(0);
      expect(along.z).toBeCloseTo(1);
    });
  });
});
