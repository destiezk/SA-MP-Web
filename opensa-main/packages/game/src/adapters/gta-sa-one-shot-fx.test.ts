import type { FxEmitter, FxKeyframe, FxSystem } from '@opensa/renderware/parsers/text/fxp.parser';

import { GLOW_LAYER } from '@opensa/renderware';
import { Group, Points, Texture } from 'three';
import { describe, expect, it } from 'vitest';

import { OneShotFx } from './gta-sa-one-shot-fx';

const keys = (...pairs: [number, number][]): FxKeyframe[] => pairs.map(([time, value]) => ({ time, value }));

function emitter(name: string, texture: string, rate: FxKeyframe[], dstBlendId = 1): FxEmitter {
  return {
    alphaOn: true,
    dstBlendId,
    name,
    srcBlendId: 4,
    texture,
    tracks: new Map<string, FxKeyframe[]>([
      ['emlife.life', keys([0, 1])],
      ['emrate.rate', rate],
      ['emspeed.speed', keys([0, 2])],
      ['size.sizex', keys([0, 1], [1, 2])],
    ]),
  };
}

function harness(maxActive?: number): { fx: OneShotFx; parent: Group } {
  const parent = new Group();
  const library = {
    systems: new Map<string, FxSystem>([
      [
        'boom',
        system('boom', [
          emitter('fire', 'spark', keys([0, 400], [0.1, 0])),
          emitter('smoke', 'smoke', keys([0, 100], [0.1, 0]), 5),
        ]),
      ],
      ['haze', system('haze', [emitter('heathaze', 'spark', keys([0, 100], [0.1, 0]))])],
      ['nosprite', system('nosprite', [emitter('fire', 'absent', keys([0, 400], [0.1, 0]))])],
    ]),
    textures: new Map<string, Texture>([
      ['smoke', new Texture()],
      ['spark', new Texture()],
    ]),
  };
  let seed = 1;
  const random = (): number => {
    seed = (seed * 16807) % 2147483647;

    return seed / 2147483647;
  };

  return { fx: new OneShotFx({ library, maxActive, parent, random }), parent };
}

function system(name: string, emitters: FxEmitter[]): FxSystem {
  return { boundingSphere: [0, 0, 0, 0], cullDist: 255, emitters, name };
}

describe('OneShotFx', () => {
  describe('negative cases', () => {
    it('refuses unknown systems, haze-only systems and systems whose sprites are missing', () => {
      const { fx, parent } = harness();
      expect(fx.spawn('nope', [0, 0, 0])).toBe(false);
      expect(fx.spawn('haze', [0, 0, 0])).toBe(false);
      expect(fx.spawn('nosprite', [0, 0, 0])).toBe(false);
      expect(parent.children).toHaveLength(0);
      expect(fx.stats().spawned).toBe(0);
    });

    it('refuses spawns while disabled and hides live instances', () => {
      const { fx, parent } = harness();
      expect(fx.spawn('boom', [0, 0, 0])).toBe(true);
      fx.setEnabled(false);
      expect(parent.children[0].visible).toBe(false);
      expect(fx.spawn('boom', [1, 1, 1])).toBe(false);
      expect(fx.activeCount()).toBe(1);
      fx.setEnabled(true);
      expect(parent.children[0].visible).toBe(true);
    });

    it('never holds more than maxActive instances: the oldest is disposed', () => {
      const { fx, parent } = harness(2);
      for (let i = 0; i < 5; i += 1) {
        expect(fx.spawn('boom', [i, 0, 0])).toBe(true);
      }
      expect(fx.activeCount()).toBe(2);
      expect(parent.children).toHaveLength(2);
      expect(parent.children.map((child) => child.position.x)).toStrictEqual([3, 4]);
      expect(fx.stats().evicted).toBe(3);
    });

    it('treats a huge frame delta as one bounded step', () => {
      const { fx } = harness();
      fx.spawn('boom', [0, 0, 0]);
      fx.update(1000); // clamped to 0.05 s: nothing has died yet
      expect(fx.activeCount()).toBe(1);
    });
  });

  describe('positive cases', () => {
    it('adds one glow-layer Points per drawable prim at the GTA position', () => {
      const { fx, parent } = harness();
      expect(fx.spawn('BOOM', [10, 20, 30])).toBe(true);
      const group = parent.children[0];
      expect(group.position.toArray()).toStrictEqual([10, 20, 30]);
      expect(group.children).toHaveLength(2);
      for (const child of group.children) {
        expect(child).toBeInstanceOf(Points);
        expect(child.layers.isEnabled(GLOW_LAYER)).toBe(true);
        expect(child.layers.isEnabled(0)).toBe(false);
      }
    });

    it('uses additive blending for dst 1 and normal blending otherwise', () => {
      const { fx, parent } = harness();
      fx.spawn('boom', [0, 0, 0]);
      const blends = (parent.children[0].children as Points[]).map(
        (points) => (points.material as { blending: number }).blending,
      );
      expect(new Set(blends).size).toBe(2);
    });

    it('bounds the particle count per prim', () => {
      const parent = new Group();
      const fx = new OneShotFx({
        library: {
          systems: new Map([['big', system('big', [emitter('fire', 'spark', keys([0, 90000], [1, 90000]))])]]),
          textures: new Map([['spark', new Texture()]]),
        },
        maxParticlesPerLayer: 30,
        parent,
      });
      fx.spawn('big', [0, 0, 0]);
      expect(fx.stats().particles).toBe(30);
    });

    it('disposes the instance once its last particle has died', () => {
      const { fx, parent } = harness();
      fx.spawn('boom', [0, 0, 0]);
      for (let i = 0; i < 100; i += 1) fx.update(1 / 60); // 1.67 s: emission 0.1 s + life 1 s -> dead by ~1.1 s
      expect(fx.activeCount()).toBe(0);
      expect(parent.children).toHaveLength(0);
      expect(fx.stats().spawned).toBe(1);
    });

    it('uploads moving particle data every update', () => {
      const { fx, parent } = harness();
      fx.spawn('boom', [0, 0, 0]);
      const points = parent.children[0].children[0] as Points;
      const sizes = points.geometry.getAttribute('aSize');
      expect(Math.max(...Array.from(sizes.array))).toBe(0);
      fx.update(0.1);
      expect(Math.max(...Array.from(sizes.array))).toBeGreaterThan(0);
    });

    it('dispose() removes every instance', () => {
      const { fx, parent } = harness();
      fx.spawn('boom', [0, 0, 0]);
      fx.spawn('boom', [5, 0, 0]);
      fx.dispose();
      expect(parent.children).toHaveLength(0);
      expect(fx.activeCount()).toBe(0);
    });
  });
});
