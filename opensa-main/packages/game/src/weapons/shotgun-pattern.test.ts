import { describe, expect, it, vi } from 'vitest';

import type { ShotgunPelletInput } from './shotgun-pattern';

import { createShotgunPelletPattern } from './shotgun-pattern';

const INPUT: ShotgunPelletInput = {
  accuracy: 1,
  normal: [0, -1, 0],
  origin: [0, 0, 0],
  point: [0, 10, 0],
  random: () => 0.5,
  weapon: 'SHOTGUN',
};

describe('createShotgunPelletPattern', () => {
  describe('negative cases', () => {
    it.each(['PISTOL', '', 'constructor', '__proto__'])('rejects unsupported weapon %s', (weapon) => {
      expect(createShotgunPelletPattern({ ...INPUT, weapon })).toBeNull();
    });

    it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.MIN_VALUE])(
      'rejects invalid accuracy %s',
      (accuracy) => {
        expect(createShotgunPelletPattern({ ...INPUT, accuracy })).toBeNull();
      },
    );

    it('rejects coincident or nonfinite collision geometry', () => {
      expect(createShotgunPelletPattern({ ...INPUT, point: [0, 0, 0] })).toBeNull();
      expect(createShotgunPelletPattern({ ...INPUT, point: [0, Number.NaN, 0] })).toBeNull();
      expect(createShotgunPelletPattern({ ...INPUT, origin: [Number.POSITIVE_INFINITY, 0, 0] })).toBeNull();
      expect(createShotgunPelletPattern({ ...INPUT, normal: [0, 0, 0] })).toBeNull();
      expect(createShotgunPelletPattern({ ...INPUT, normal: [0, -2, 0] })).toBeNull();
    });

    it('requires a usable ped facing axis for near-vertical shots', () => {
      const vertical: ShotgunPelletInput = { ...INPUT, normal: [0, 0, -1], point: [0, 0, 10] };
      expect(createShotgunPelletPattern(vertical)).toBeNull();
      expect(createShotgunPelletPattern({ ...vertical, ownerForward: [0, 0, 1] })).toBeNull();
      expect(createShotgunPelletPattern({ ...vertical, ownerForward: [0, Number.NaN, 0] })).toBeNull();
    });

    it.each([-0.01, 1.01, Number.NaN, Number.POSITIVE_INFINITY])('rejects malformed random sample %s', (sample) => {
      expect(createShotgunPelletPattern({ ...INPUT, random: () => sample })).toBeNull();
    });
  });

  describe('positive cases', () => {
    it.each([
      ['SHOTGUN', 15],
      ['SAWNOFF', 15],
      ['SPAS12', 8],
    ])('uses executable pellet count for %s', (weapon, count) => {
      const random = vi.fn(() => 0.5);
      const result = createShotgunPelletPattern({ ...INPUT, random, weapon: String(weapon) });
      expect(result?.lines).toHaveLength(Number(count));
      expect(random).toHaveBeenCalledTimes((Number(count) - 1) * 2);
    });

    it('keeps the first pellet centered with native depth and normal translation', () => {
      const result = createShotgunPelletPattern(INPUT);
      expect(result?.spreadRate).toBe(0.05);
      expect(result?.depth).toBeCloseTo(0.65);
      expect(result?.lines[0]?.from).toEqual([0, 10, 0]);
      expect(result?.lines[0]?.to[1]).toBeCloseTo(11.3);
    });

    it('places the remaining parallel segments in the native radial annulus', () => {
      for (const radiusSample of [0, 1]) {
        let call = 0;
        const result = createShotgunPelletPattern({ ...INPUT, random: () => (call++ % 2 === 0 ? 0.5 : radiusSample) });
        const pellet = result?.lines[1];
        expect(pellet?.from[0]).toBeCloseTo(-0.65 * (0.2 + radiusSample * 0.8));
        expect(pellet?.from[1]).toBeCloseTo(9.35);
        expect(pellet?.from[2]).toBe(0);
        expect(pellet?.to[0]).toBe(pellet?.from[0]);
        expect(pellet?.to[1]).toBeCloseTo(11.95);
      }
    });

    it('scales the footprint with distance and inversely with weapon accuracy', () => {
      expect(createShotgunPelletPattern({ ...INPUT, accuracy: 2 })?.depth).toBeCloseTo(0.325);
      expect(createShotgunPelletPattern({ ...INPUT, point: [0, 20, 0] })?.depth).toBeCloseTo(1.3);
      expect(createShotgunPelletPattern({ ...INPUT, accuracy: 0.8, weapon: 'SAWNOFF' })?.depth).toBeCloseTo(0.8125);
    });

    it('orients near-vertical pellet segments using actual ped facing', () => {
      const result = createShotgunPelletPattern({
        ...INPUT,
        normal: [0, 0, -1],
        ownerForward: [0, 1, 0],
        point: [0, 0, 10],
      });
      expect(result?.lines[0]?.from).toEqual([0, 0, 10]);
      expect(result?.lines[1]?.from[0]).toBeCloseTo(0.39);
      expect(result?.lines[1]?.from[2]).toBeCloseTo(9.35);
      expect(result?.lines[1]?.to[2]).toBeCloseTo(11.95);
    });

    it('preserves the normal projection for an oblique collision', () => {
      const result = createShotgunPelletPattern({ ...INPUT, normal: [1, 0, 0] });
      expect(result?.lines[0]?.from[1]).toBeCloseTo(9.35);
      expect(result?.lines[0]?.to[1]).toBeCloseTo(10.65);
    });
  });
});
