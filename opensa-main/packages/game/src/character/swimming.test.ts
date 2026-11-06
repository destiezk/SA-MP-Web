import { describe, expect, it } from 'vitest';

import type { SwimmingInput } from './swimming';

import { SWIMMING_NATIVE_MOTION, SwimmingController } from './swimming';

const input: SwimmingInput = {
  ascend: false,
  dive: false,
  dt: 1 / 60,
  enabled: true,
  grounded: false,
  groundHeight: null,
  interior: 0,
  move: [0, 0],
  position: [0, 0, -0.55],
  sprint: false,
  velocity: [0, 0, 0],
};
const controller = (maxBreathSeconds = 20): SwimmingController =>
  new SwimmingController({ maxBreathSeconds, waterHeightAt: () => 0 });

describe('SwimmingController', () => {
  describe('negative cases', () => {
    it('requires finite authored exterior water rather than a sea-level fallback', () => {
      expect(new SwimmingController({ waterHeightAt: (): null => null }).step(input).active).toBe(false);
      expect(new SwimmingController({ waterHeightAt: (): number => NaN }).step(input).active).toBe(false);
      expect(controller().step({ ...input, interior: 1 }).active).toBe(false);
      expect(controller().step({ ...input, enabled: false }).active).toBe(false);
    });
    it('rejects invalid physics and does not advance invalid steps', () => {
      const swim = controller();
      for (const dt of [0, -1, Infinity, NaN]) {
        const row = swim.step({ ...input, dt });
        expect(row.displacement).toEqual([0, 0, 0]);
        expect(row.drowningDamage).toBe(0);
        expect(row.breathSeconds).toBe(20);
      }
      expect(swim.step({ ...input, position: [NaN, 0, -2] }).active).toBe(false);
      expect(swim.step({ ...input, velocity: [0, Infinity, 0] }).active).toBe(false);
    });
    it('does not float airborne players or replace collision-supported shallow walking', () => {
      expect(controller().step({ ...input, position: [0, 0, 5] }).active).toBe(false);
      expect(controller().step({ ...input, grounded: true, groundHeight: -0.6 }).active).toBe(false);
      expect(controller().step({ ...input, grounded: true, groundHeight: 2 }).active).toBe(false);
    });
    it('requires real head-clear shallow support at the full capsule wading boundary', () => {
      expect(controller().step({ ...input, grounded: true, groundHeight: -1.29 }).active).toBe(false);
      expect(controller().step({ ...input, grounded: true, groundHeight: -1.31 }).active).toBe(true);
      expect(controller().step({ ...input, grounded: true, groundHeight: -1.2, position: [0, 0, -0.8] }).active).toBe(
        true,
      );
    });
    it('does not invent missing floor or mutate the supplied physical position', () => {
      const original = [...input.position];
      expect(controller().step({ ...input, grounded: true }).active).toBe(true);
      expect(input.position).toEqual(original);
    });
    it('bounds long paused steps instead of draining sixty seconds of oxygen', () => {
      const row = controller().step({ ...input, dt: 60, move: [0, 1], position: [0, 0, -3] });
      expect(row.breathSeconds).toBeCloseTo(19.9);
      expect(Math.hypot(...row.displacement)).toBeLessThan(0.4);
    });
    it('bounds invalid and oversized input without nonfinite movement', () => {
      expect(controller().step({ ...input, move: [NaN, 1] }).velocity).toEqual([0, 0, 0]);
      const row = controller().step({ ...input, dt: 0.1, lookPitch: Infinity, move: [100, 100] });
      expect(row.displacement.every(Number.isFinite)).toBe(true);
      expect(Math.hypot(...row.velocity)).toBeLessThanOrEqual(2.5);
    });
    it('preserves valid telemetry and breath when an active frame has invalid dt', () => {
      const swim = controller();
      swim.step({ ...input, position: [0, 0, -3] });
      const before = swim.snapshot();
      const invalid = swim.step({ ...input, dt: NaN });
      expect(invalid).toMatchObject(before);
      expect(invalid.displacement).toEqual([0, 0, 0]);
      expect(invalid.drowningDamage).toBe(0);
    });
    it('does not restart a dive animation while the key remains held', () => {
      const swim = controller();
      expect(swim.step({ ...input, dive: true }).state).toBe('dive');
      let row = swim.snapshot();
      for (let tick = 0; tick < 80; tick++) row = swim.step({ ...input, dive: true, position: [0, 0, -2] });
      expect(row.state).toBe('underwater');
    });
    it('damages only the fractional elapsed time after oxygen is exhausted', () => {
      const row = controller(0.05).step({ ...input, dt: 0.1, position: [0, 0, -3] });
      expect(row.breathSeconds).toBe(0);
      expect(row.drowningDamage).toBeCloseTo(0.5);
    });
  });

  describe('positive cases', () => {
    it('treads at native immersion and accepts authored water height zero', () => {
      expect(controller().step(input)).toMatchObject({
        active: true,
        clip: 'swim_tread',
        state: 'tread',
        submerged: false,
        velocity: [0, 0, 0],
        waterHeight: 0,
      });
    });
    it('uses breast/crawl clips and faster sprint propulsion', () => {
      const regular = controller().step({ ...input, move: [0, 1] });
      const sprint = controller().step({ ...input, move: [0, 1], sprint: true });
      expect(regular.clip).toBe('swim_breast');
      expect(sprint.clip).toBe('swim_crawl');
      expect(sprint.velocity[1]).toBeGreaterThan(regular.velocity[1]);
      expect(sprint.velocity[2]).toBeGreaterThan(regular.velocity[2]);
    });
    it('uses measured native root displacement divided by clip duration', () => {
      expect(SWIMMING_NATIVE_MOTION.breastSpeed).toBeCloseTo(3.0107421875 / 1.3);
      expect(SWIMMING_NATIVE_MOTION.crawlSpeed).toBeCloseTo(2.5048828125 / 0.9);
      expect(SWIMMING_NATIVE_MOTION.underwaterSpeed).toBeCloseTo(2.4951171875 / 1.5);
      const swim = controller();
      expect(swim.step({ ...input, dive: true, dt: 0.1 }).state).toBe('dive');
      for (let i = 0; i < 9; i++)
        expect(swim.step({ ...input, dive: true, dt: 0.1, position: [0, 0, -2] }).state).toBe('dive');
      swim.step({ ...input, dive: true, dt: 0.1, position: [0, 0, -2] });
      expect(swim.step({ ...input, dive: true, dt: 0.1, position: [0, 0, -2] }).state).toBe('underwater');
    });
    it('dives on the key edge and ascends through requested collision sweeps', () => {
      const swim = controller();
      const dive = swim.step({ ...input, dive: true });
      expect(dive.clip).toBe('swim_dive_under');
      expect(dive.velocity[2]).toBeLessThan(0);
      expect(dive.pitch).toBeCloseTo((-35 * Math.PI) / 180);
      const rise = swim.step({ ...input, ascend: true, position: [0, 0, -3] });
      expect(rise.state).toBe('ascent');
      expect(rise.velocity[2]).toBeGreaterThan(0);
      expect(rise.displacement[2]).toBeLessThan(0.1);
      expect(swim.step({ ...input, ascend: true }).state).toBe('tread');
    });
    it('enters underwater when deeply submerged and selects powered or glide animation', () => {
      const swim = controller();
      const row = swim.step({ ...input, move: [1, 0], position: [0, 0, -3], sprint: true });
      expect(row).toMatchObject({ clip: 'swim_under', state: 'underwater', submerged: true });
      expect(row.breathSeconds).toBeCloseTo(20 - 2 / 60);
      expect(swim.step({ ...input, position: [0, 0, -3] }).clip).toBe('swim_glide');
    });
    it('uses upward and downward camera pitch for underwater propulsion', () => {
      const row = controller().step({ ...input, lookPitch: -Math.PI / 4, move: [0, 1], position: [0, 0, -3] });
      expect(row.velocity[1]).toBeGreaterThan(0);
      expect(row.velocity[2]).toBeLessThan(0);
      expect(row.pitch).toBeCloseTo(-Math.PI / 4);
    });
    it('reports drowning damage and replenishes breath twice as quickly on surfacing', () => {
      const swim = controller(0.1);
      swim.step({ ...input, dt: 0.1, position: [0, 0, -3] });
      expect(swim.step({ ...input, dt: 0.1, position: [0, 0, -3] }).drowningDamage).toBeCloseTo(1);
      expect(swim.step({ ...input, dt: 0.1 })).toMatchObject({
        breathFraction: 1,
        breathSeconds: 0.1,
        drowningDamage: 0,
        submerged: false,
      });
    });
    it('suspends controls and dive state while preserving breath until a life reset', () => {
      const swim = controller();
      swim.step({ ...input, position: [0, 0, -3] });
      const before = swim.snapshot().breathSeconds;
      swim.suspend();
      expect(swim.snapshot()).toMatchObject({ active: false, breathSeconds: before, clip: null, state: 'dry' });
      expect(swim.step({ ...input, dive: true }).state).toBe('dive');
      swim.reset();
      expect(swim.snapshot().breathSeconds).toBe(20);
    });
    it('walks onto real shallow support and resets all state for life or teleport changes', () => {
      const swim = controller();
      swim.step({ ...input, position: [0, 0, -3] });
      expect(swim.step({ ...input, grounded: true, groundHeight: -0.8 }).state).toBe('dry');
      swim.step({ ...input, dive: true });
      swim.reset();
      expect(swim.snapshot()).toMatchObject({
        active: false,
        breathFraction: 1,
        breathSeconds: 20,
        clip: null,
        state: 'dry',
      });
      expect(swim.step({ ...input, dive: true }).state).toBe('dive');
    });
    it('releases swimming at authored polygon boundaries or on entering interiors', () => {
      const swim = new SwimmingController({ waterHeightAt: (x): null | number => (x < 1 ? 0 : null) });
      expect(swim.step(input).active).toBe(true);
      expect(swim.step({ ...input, position: [2, 0, -0.55] }).active).toBe(false);
      expect(swim.step(input).active).toBe(true);
      expect(swim.step({ ...input, interior: 1 }).active).toBe(false);
    });
  });
});
