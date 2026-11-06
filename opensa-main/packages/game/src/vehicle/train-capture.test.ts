import { describe, expect, it } from 'vitest';
import { parseTrainTrack } from './train-track';
import {
  TRAIN_SEED_MAX_AGE_MS,
  type TrainCaptureInput,
  TRAIN_SPEED_BOUND,
  seedTrainSpeed,
  trainMoveSpeedMagnitude,
  trainNativeVelocity,
  trainProjectionSpeedNative,
  trainTravelSpeed,
} from './train-capture';
import { trainSpeedWire } from './train-wire';

// Segment 0 runs +X, segment 1 runs +Y.
const square = parseTrainTrack('4\n0 0 0 0\n100 0 0 0\n100 100 0 0\n0 100 0 0');

describe('captured train speed (FindPositionOnTrackFromCoors tail 0x6f6ff6..0x6f7085)', () => {
  it('takes the 3D magnitude of the move velocity', () => {
    expect(trainMoveSpeedMagnitude([3, 4, 12])).toBe(13);
    expect(trainMoveSpeedMagnitude([0, 0, 0])).toBe(0);
    expect(trainMoveSpeedMagnitude([0, 0, -5])).toBe(5);
    expect(() => trainMoveSpeedMagnitude([NaN, 0, 0])).toThrow();
    expect(() => trainMoveSpeedMagnitude([0, Infinity, 0])).toThrow();
  });

  it('native sign selection: negated exactly when clockwise equals (segment . velocity > 0)', () => {
    // dot = dx*vx + dy*vy + vz*0.0 ; the 0.0 constant is at 0x858b50.
    expect(trainProjectionSpeedNative(square, 0, [0.5, 0, 0], true)).toBe(-0.5);
    expect(trainProjectionSpeedNative(square, 0, [-0.5, 0, 0], true)).toBe(0.5);
    expect(trainProjectionSpeedNative(square, 0, [0.5, 0, 0], false)).toBe(0.5);
    expect(trainProjectionSpeedNative(square, 0, [-0.5, 0, 0], false)).toBe(-0.5);
  });

  it('treats a zero or perpendicular dot as not-greater-than zero and ignores Z in the dot', () => {
    expect(trainProjectionSpeedNative(square, 0, [0, 0.5, 0], true)).toBe(0.5); // dot 0 -> al=0, cw=1 -> no negate
    expect(trainProjectionSpeedNative(square, 0, [0, 0.5, 0], false)).toBe(-0.5);
    expect(trainProjectionSpeedNative(square, 0, [0, 0, 2], true)).toBe(2);
    expect(trainProjectionSpeedNative(square, 0, [0, 0, 0], true)).toBe(0);
  });

  it('rejects an out-of-range segment or a non-finite velocity', () => {
    expect(() => trainProjectionSpeedNative(square, -1, [1, 0, 0], true)).toThrow();
    expect(() => trainProjectionSpeedNative(square, 4, [1, 0, 0], true)).toThrow();
    expect(() => trainProjectionSpeedNative(square, 0, [NaN, 0, 0], true)).toThrow();
  });

  it('[JUDGEMENT] signed travel speed is positive when moving toward increasing rail distance', () => {
    expect(trainTravelSpeed(square, 0, [0.4, 0, 0])).toBeCloseTo(0.4, 6);
    expect(trainTravelSpeed(square, 0, [-0.4, 0, 0])).toBeCloseTo(-0.4, 6);
    expect(trainTravelSpeed(square, 1, [0, 0.3, 0])).toBeCloseTo(0.3, 6);
    expect(trainTravelSpeed(square, 0, [0, 0, 1])).toBe(0); // purely vertical: no rail direction
    expect(trainTravelSpeed(square, 0, [0, 0.5, 0])).toBe(0); // perpendicular
  });

  it('converts m/s to native metres per 1/50 s frame (SetTrainSpeed divides by 50)', () => {
    expect(trainNativeVelocity([50, -25, 5])).toEqual([1, -0.5, 0.1]);
    expect(() => trainNativeVelocity([NaN, 0, 0])).toThrow();
  });

  it('derives the plausibility bound from the native force and drag constants', () => {
    // 255/256 * 0.002 / 3 per frame against drag (1 - 0.999750018119812)
    expect(TRAIN_SPEED_BOUND).toBeGreaterThan(2.6);
    expect(TRAIN_SPEED_BOUND).toBeLessThan(2.7);
  });
});

describe('[JUDGEMENT] takeover speed seed', () => {
  const at = { track: square, segmentIndex: 0 };
  const fresh: TrainCaptureInput = { wireWord: null, velocityMps: null, ageMs: 0 };
  const seed = (capture?: Partial<TrainCaptureInput> | null) =>
    seedTrainSpeed({ ...at, capture: capture === null ? null : capture === undefined ? undefined : { ...fresh, ...capture } });

  it('falls back to rest and never invents speed', () => {
    expect(seed()).toEqual({ speed: 0, source: 'rest' });
    expect(seed(null)).toEqual({ speed: 0, source: 'rest' });
    expect(seed({})).toEqual({ speed: 0, source: 'rest' });
    expect(seed({ wireWord: 0, velocityMps: [0, 0, 0] })).toEqual({ speed: 0, source: 'rest' });
  });

  it('ignores stale or unknown-age capture data (a parked train must not surge)', () => {
    expect(seed({ wireWord: trainSpeedWire(0.5), ageMs: TRAIN_SEED_MAX_AGE_MS + 1 }).source).toBe('rest');
    expect(seed({ wireWord: trainSpeedWire(0.5), ageMs: null }).source).toBe('rest');
    expect(seed({ wireWord: trainSpeedWire(0.5), ageMs: -1 }).source).toBe('rest');
    expect(seed({ wireWord: trainSpeedWire(0.5), ageMs: NaN }).source).toBe('rest');
    expect(seed({ velocityMps: [-15, 0, 0], ageMs: 10_000 }).source).toBe('rest');
    expect(seed({ wireWord: trainSpeedWire(0.5), ageMs: TRAIN_SEED_MAX_AGE_MS }).source).toBe('wire');
  });

  it('rejects garbage wire words and implausible velocities', () => {
    expect(seed({ wireWord: 0x7fc00000 }).source).toBe('rest'); // NaN bits
    expect(seed({ wireWord: 0x7f800000 }).source).toBe('rest'); // +Infinity bits
    expect(seed({ wireWord: trainSpeedWire(50) }).source).toBe('rest'); // above the bound
    expect(seed({ velocityMps: [5000, 0, 0] }).source).toBe('rest'); // 100 m/frame
    expect(seed({ velocityMps: [NaN, 0, 0] }).source).toBe('rest');
  });

  it('prefers a nonzero wire TrainSpeed, preserving its sign', () => {
    expect(seed({ wireWord: trainSpeedWire(-0.25), velocityMps: [25, 0, 0] })).toEqual({ speed: -0.25, source: 'wire' });
    expect(seed({ wireWord: trainSpeedWire(0.5) })).toEqual({ speed: 0.5, source: 'wire' });
  });

  it('uses the move velocity (m/s -> native frames) projected on the segment when the wire word is zero', () => {
    const seeded = seed({ wireWord: 0, velocityMps: [-15, 0, 0] });
    expect(seeded.source).toBe('velocity');
    expect(seeded.speed).toBeCloseTo(-0.3, 6);
    expect(seed({ velocityMps: [15, 0, 0] }).speed).toBeCloseTo(0.3, 6);
  });
});
