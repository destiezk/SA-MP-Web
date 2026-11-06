import { describe, expect, it, vi } from 'vitest';

import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { PedHitZone } from '../plugins/mp/ped-hit-zones';

import { raycastPedHitZones } from '../plugins/mp/ped-hit-zones';
import { aggregateShotgunPellets, shotgunCoarseNormal, shotgunFallbackAxis } from './shotgun-pellets';

/** A standing ped at root (0, 5, 0): torso/head spheres plus one leg sphere, GTA Z-up. */
const PED_ZONES: readonly PedHitZone[] = [
  { bodypart: 9, boneId: 5, center: [0, 5, 1.7], radius: 0.15 },
  { bodypart: 3, boneId: 3, center: [0, 5, 1.1], radius: 0.2 },
  { bodypart: 7, boneId: 42, center: [-0.15, 5, 0.4], radius: 0.18 },
];

/** Zone-segment seam exactly like the browser victim path. */
const zoneSegmentHit = (zones: readonly PedHitZone[]) => (from: Vec3, dir: Vec3, length: number) =>
  raycastPedHitZones(from, dir, length, zones);

describe('shotgun pellet aggregation', () => {
  describe('negative cases', () => {
    it('rejects non-shotgun weapons and unusable coarse geometry', () => {
      const base = {
        accuracy: 1.2,
        normal: [0, -1, 0] as Vec3,
        origin: [0, 0, 1.1] as Vec3,
        point: [0, 4.8, 1.1] as Vec3,
        random: (): number => 0.5,
        segmentHit: zoneSegmentHit(PED_ZONES),
      };
      expect(aggregateShotgunPellets({ ...base, weapon: 'PISTOL' })).toBeNull();
      expect(aggregateShotgunPellets({ ...base, weapon: 'SHOTGUN', accuracy: 0 })).toBeNull();
      expect(aggregateShotgunPellets({ ...base, weapon: 'SHOTGUN', origin: [0, 4.8, 1.1] })).toBeNull();
    });

    it('reports zero collided pellets when the entity geometry rejects every segment', () => {
      const aggregate = aggregateShotgunPellets({
        accuracy: 1.2,
        normal: [0, -1, 0],
        origin: [0, 0, 1.1],
        point: [0, 4.8, 1.1],
        random: (): number => 0.5,
        segmentHit: () => null,
        weapon: 'SHOTGUN',
      });

      expect(aggregate).toMatchObject({ bodypart: null, count: 0, total: 15 });
    });
  });

  describe('positive cases', () => {
    it('close-range torso shot collides every pump pellet', () => {
      const aggregate = aggregateShotgunPellets({
        accuracy: 1.2,
        normal: [0, -1, 0],
        origin: [0, 3, 1.1],
        point: [0, 4.8, 1.1],
        random: (): number => 0,
        segmentHit: zoneSegmentHit(PED_ZONES),
        weapon: 'SHOTGUN',
      });

      expect(aggregate).toMatchObject({ bodypart: 3, count: 15, total: 15 });
    });

    it('SPAS uses its eight-pellet pattern', () => {
      const aggregate = aggregateShotgunPellets({
        accuracy: 1.8,
        normal: [0, -1, 0],
        origin: [0, 3, 1.1],
        point: [0, 4.8, 1.1],
        random: (): number => 0,
        segmentHit: zoneSegmentHit(PED_ZONES),
        weapon: 'SPAS12',
      });

      expect(aggregate).toMatchObject({ count: 8, total: 8 });
    });

    it('long-range scatter reduces collided pellets (native falloff)', () => {
      // 20 m shot: the annulus reaches far past the torso sphere, so only pellets
      // whose sampled offset stays inside ~0.2 m can collide.
      const random = vi.fn(() => 0.999);
      const aggregate = aggregateShotgunPellets({
        accuracy: 1.2,
        normal: [0, -1, 0],
        origin: [0, -15, 1.1],
        point: [0, 4.8, 1.1],
        random,
        segmentHit: zoneSegmentHit(PED_ZONES),
        weapon: 'SHOTGUN',
      });

      expect(aggregate).not.toBeNull();
      expect(aggregate!.total).toBe(15);
      expect(aggregate!.count).toBeLessThan(15);
      expect(aggregate!.count).toBeGreaterThanOrEqual(1); // the centered first segment
    });

    it('counts independently sampled pellets and reports the last successful part', () => {
      // Alternating angle/radius samples: half the pellets scatter beyond the torso
      // radius at this 4.8 m distance, half stay inside it.
      let call = 0;
      const aggregate = aggregateShotgunPellets({
        accuracy: 1.2,
        normal: [0, -1, 0],
        origin: [0, 0, 1.1],
        point: [0, 4.8, 1.1],
        random: (): number => (call++ % 2 === 0 ? 0 : 0.999),
        segmentHit: (from, dir, length) => {
          const torso = raycastPedHitZones(from, dir, length, [PED_ZONES[1]]);
          return torso ?? raycastPedHitZones(from, dir, length, PED_ZONES);
        },
        weapon: 'SHOTGUN',
      });

      expect(aggregate).not.toBeNull();
      expect(aggregate!.count).toBeGreaterThan(0);
      expect(aggregate!.count).toBeLessThan(15);
      expect(aggregate!.bodypart).toBe(3);
    });
  });
});

describe('shotgunCoarseNormal', () => {
  describe('negative cases', () => {
    it('returns null for degenerate segments and nearby-zone-free input', () => {
      expect(shotgunCoarseNormal([0, 0, 0], [0, 0, 0], PED_ZONES)).toBeNull();
      expect(shotgunCoarseNormal([0, 0, 9], [0, 0.0000001, 9], PED_ZONES)).toBeNull();
      expect(shotgunCoarseNormal([0, 0, 5], [40, 5, 5], PED_ZONES)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('derives a unit outward sphere normal along the shooter segment', () => {
      const normal = shotgunCoarseNormal([0, 0, 1.1], [0, 4.8, 1.1], PED_ZONES);

      expect(normal).not.toBeNull();
      expect(Math.hypot(...normal!)).toBeCloseTo(1, 8);
      expect(normal![1]).toBeLessThan(0); // the torso surface faces the shooter
    });

    it('falls back to the nearest zone through the reported point', () => {
      // A point slightly past the torso still resolves through the contained-zone fallback.
      const normal = shotgunCoarseNormal([0, 0, 1.1], [0, 4.95, 1.1], PED_ZONES);

      expect(normal).not.toBeNull();
      expect(Math.hypot(...normal!)).toBeCloseTo(1, 8);
    });
  });
});

describe('shotgunFallbackAxis', () => {
  it('returns the horizontal shot axis, or +X when the shot is vertical and coincident', () => {
    expect(shotgunFallbackAxis([0, 0, 0], [0, 10, 5])).toEqual([0, 1, 0]);
    expect(shotgunFallbackAxis([5, 0, 0], [0, 0, 0])).toEqual([-1, 0, 0]);
    expect(shotgunFallbackAxis([1, 1, 0], [1, 1, 9])).toEqual([1, 0, 0]);
  });
});
