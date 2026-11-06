import type { FxEmitter, FxKeyframe } from '@opensa/renderware/parsers/text/fxp.parser';

import { describe, expect, it } from 'vitest';

import { emissionTimes, emissionWindow, isDrawableEmitter, LayerSim } from './gta-sa-one-shot-fx-sim';

/** Deterministic RNG (mulberry32) so the cloud is reproducible. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const keys = (...pairs: [number, number][]): FxKeyframe[] => pairs.map(([time, value]) => ({ time, value }));

function emitter(tracks: Record<string, FxKeyframe[]>, overrides: Partial<FxEmitter> = {}): FxEmitter {
  return {
    alphaOn: true,
    dstBlendId: 1,
    name: 'prim',
    srcBlendId: 4,
    texture: 'sprite',
    tracks: new Map(Object.entries(tracks)),
    ...overrides,
  };
}

/** A fireball-like prim: 1200/s fading to 0 over 0.1 s, life 2 s, speed 20 up a 90 degree cone, friction 0.85. */
const fireball = (extra: Record<string, FxKeyframe[]> = {}): FxEmitter =>
  emitter({
    'colourbright.alpha': keys([0, 0], [0.02, 150], [0.8, 100], [1, 0]),
    'colourbright.blue': keys([0, 255], [0.02, 55], [0.8, 0], [1, 0]),
    'colourbright.green': keys([0, 255], [0.02, 155], [0.8, 0], [1, 0]),
    'colourbright.red': keys([0, 255], [0.02, 255], [0.8, 0], [1, 0]),
    'emangle.max': keys([0, 90]),
    'emangle.min': keys([0, 0]),
    'emlife.bias': keys([0, 0]),
    'emlife.life': keys([0, 2]),
    'emrate.rate': keys([0, 1200], [0.1, 0]),
    'emspeed.bias': keys([0, 0]),
    'emspeed.speed': keys([0, 20]),
    'force.forcez': keys([0, 0], [0.2, 16], [0.3, 16]),
    'friction.friction': keys([0, 0.85]),
    'size.sizex': keys([0, 0.111], [0.001, 3], [1, 2]),
    ...extra,
  });

describe('one-shot fx sim', () => {
  describe('negative cases', () => {
    it('does not draw heat-haze prims or prims without an emission rate', () => {
      expect(isDrawableEmitter(emitter({ 'emrate.rate': keys([0, 3]) }, { name: 'HeatHaze' }))).toBe(false);
      expect(isDrawableEmitter(emitter({}))).toBe(false);
      expect(LayerSim.create(emitter({}), seeded(1))).toBeNull();
    });

    it('emits nothing for a zero or negative rate', () => {
      expect(emissionTimes(keys([0, 0], [0.1, 0]), 0.1, 100)).toStrictEqual([]);
      expect(emissionTimes(keys([0, -50], [0.1, -50]), 0.1, 100)).toStrictEqual([]);
      expect(LayerSim.create(emitter({ 'emrate.rate': keys([0, 0], [0.1, 0]) }), seeded(1))).toBeNull();
    });

    it('never spawns more than the cap, however large the authored rate', () => {
      const times = emissionTimes(keys([0, 100000], [1, 100000]), 1, 40);
      expect(times).toHaveLength(40);
      expect(
        LayerSim.create(fireball({ 'emrate.rate': keys([0, 90000], [0.5, 90000]) }), seeded(2), { maxParticles: 25 })!
          .count,
      ).toBe(25);
    });

    it('clamps an absurd emission window', () => {
      expect(emissionWindow(keys([0, 10], [9999, 0]), 1)).toBe(10);
      expect(emissionWindow(keys([0, 10]), -4)).toBe(0);
    });

    it('keeps unborn particles invisible and finished ones invisible', () => {
      const sim = LayerSim.create(fireball(), seeded(3))!;
      sim.step(0);
      expect(Array.from(sim.sizes).every((size) => size === 0)).toBe(true);
      expect(
        Array.from(sim.colors)
          .filter((_, i) => i % 4 === 3)
          .every((alpha) => alpha === 0),
      ).toBe(true);
      sim.step(sim.lifetime + 1);
      expect(sim.finished).toBe(true);
      expect(Array.from(sim.sizes).every((size) => size === 0)).toBe(true);
    });

    it('does not advance time for a negative step', () => {
      const sim = LayerSim.create(fireball(), seeded(4))!;
      sim.step(-5);
      expect(sim.finished).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('spawns the integral of the rate track (the explosion fireball is ~60 particles, not 1200)', () => {
      const times = emissionTimes(keys([0, 1200], [0.1, 0]), 3, 500);
      expect(times.length).toBeGreaterThanOrEqual(59);
      expect(times.length).toBeLessThanOrEqual(60);
      expect(Math.max(...times)).toBeLessThanOrEqual(0.1);
      expect(times).toStrictEqual([...times].sort((a, b) => a - b));
    });

    it('uses the supplied length for a constant-rate prim (camera flash: 60/s for 0.1 s)', () => {
      expect(emissionWindow(keys([0, 60]), 0.1)).toBe(0.1);
      expect(emissionTimes(keys([0, 60]), 0.1, 100)).toHaveLength(6);
    });

    it('ends the last key time of a multi-key rate track', () => {
      expect(emissionWindow(keys([0, 1000], [0.01, 0]), 3)).toBe(0.01);
    });

    it('is deterministic for a seed', () => {
      const a = LayerSim.create(fireball(), seeded(7))!;
      const b = LayerSim.create(fireball(), seeded(7))!;
      for (let i = 0; i < 30; i += 1) {
        a.step(1 / 60);
        b.step(1 / 60);
      }
      expect(Array.from(a.positions)).toStrictEqual(Array.from(b.positions));
      expect(a.lifetime).toBe(b.lifetime);
    });

    it('applies the native friction law: the burst travels a bounded distance, not speed x life', () => {
      // 20 m/s with friction 0.85^(50 dt): total travel ~ 20 / (-50 ln 0.85) = 2.46 m, never the 40 m of 20 m/s x 2 s.
      const sim = LayerSim.create(
        fireball({ 'emangle.max': keys([0, 0]), 'emsize.radius': keys([0, 0]), 'force.forcez': keys([0, 0]) }),
        seeded(5),
      )!;
      for (let i = 0; i < 150; i += 1) sim.step(1 / 60);
      const zs = Array.from({ length: sim.count }, (_, i) => sim.positions[i * 3 + 2]);
      expect(Math.max(...zs)).toBeGreaterThan(2.0);
      expect(Math.max(...zs)).toBeLessThan(3.0);
    });

    it('integrates the force upward (smoke terminal speed ~ force*dt / (1 - f^(50dt)) ~ 3 m/s)', () => {
      const smoke = emitter({
        'emangle.max': keys([0, 0]),
        'emlife.life': keys([0, 3]),
        'emrate.rate': keys([0, 100], [0.05, 0]),
        'emspeed.speed': keys([0, 0]),
        'force.forcez': keys([0, 22]),
        'friction.friction': keys([0, 0.85]),
        'size.sizex': keys([0, 4], [1, 12]),
      });
      const sim = LayerSim.create(smoke, seeded(6))!;
      for (let i = 0; i < 120; i += 1) sim.step(1 / 60); // 2 s
      const z = sim.positions[2];
      expect(z).toBeGreaterThan(3);
      expect(z).toBeLessThan(8);
    });

    it('keeps every velocity inside the emission cone around +Z', () => {
      const sim = LayerSim.create(
        fireball({
          'emangle.max': keys([0, 30]),
          'emsize.radius': keys([0, 0]),
          'force.forcez': keys([0, 0]),
          'friction.friction': keys([0, 1]),
        }),
        seeded(8),
      )!;
      sim.step(0.15);
      for (let i = 0; i < sim.count; i += 1) {
        const x = sim.positions[i * 3];
        const y = sim.positions[i * 3 + 1];
        const z = sim.positions[i * 3 + 2];
        if (Math.hypot(x, y, z) < 1e-3) continue; // not yet born
        expect(Math.atan2(Math.hypot(x, y), z)).toBeLessThanOrEqual((30 * Math.PI) / 180 + 1e-3);
      }
    });

    it('samples size and colour from the age curves of live particles', () => {
      const sim = LayerSim.create(fireball(), seeded(9))!;
      sim.step(0.2); // emission over, early particles live
      const live = Array.from({ length: sim.count }, (_, i) => i).filter((i) => sim.sizes[i] > 0);
      expect(live.length).toBeGreaterThan(10);
      const alpha = live.map((i) => sim.colors[i * 4 + 3]);
      expect(Math.max(...alpha)).toBeLessThanOrEqual(150 / 255 + 1e-6);
      expect(Math.max(...live.map((i) => sim.sizes[i]))).toBeGreaterThan(2.5);
    });

    it('reports the lifetime as the last death (window + life)', () => {
      const sim = LayerSim.create(fireball(), seeded(10))!;
      expect(sim.lifetime).toBeGreaterThan(2);
      expect(sim.lifetime).toBeLessThanOrEqual(2.101);
      sim.step(sim.lifetime / 2);
      expect(sim.finished).toBe(false);
      sim.step(sim.lifetime);
      expect(sim.finished).toBe(true);
    });
  });
});
