import { describe, expect, it } from 'vitest';
import { stepTrainRail, trainPlayerForces, type TrainRailForces } from './train-dynamics';

const neutral: TrainRailForces = { gas: 0, brake: 0, carriagesPulled: 0, clockwise: true, frames: 1 };

describe('native player train pad branch', () => {
  it('changes acceleration and braking according to current local direction', () => {
    expect(trainPlayerForces(0, true, 100, 30)).toEqual({ gas: 70, brake: 0 });
    expect(trainPlayerForces(0.01, true, 100, 30)).toEqual({ gas: 100, brake: 30 });
    expect(trainPlayerForces(-0.01, true, 100, 30)).toEqual({ gas: -30, brake: 100 });
    expect(trainPlayerForces(0.01, false, 100, 30)).toEqual({ gas: -30, brake: 100 });
    expect(() => trainPlayerForces(0, true, -1, 0)).toThrow();
  });
});

describe('front carriage rail integration', () => {
  it('applies engine force, drag and distance in native-frame order', () => {
    const result = stepTrainRail({ speed: 0, distance: 7 }, { ...neutral, gas: 256 });
    expect(result.speed).toBeCloseTo(0.002 / 3 * 0.999750018119812, 14);
    expect(result.distance).toBeCloseTo(7 + result.speed, 14);
  });
  it('reduces acceleration with the number of pulled carriages', () => {
    const one = stepTrainRail({ speed: 0, distance: 0 }, { ...neutral, gas: 256, carriagesPulled: 3 });
    const zero = stepTrainRail({ speed: 0, distance: 0 }, { ...neutral, gas: 256 });
    expect(one.speed).toBeCloseTo(zero.speed / 2, 14);
  });
  it('brakes either direction without crossing zero', () => {
    for (const speed of [0.0001, -0.0001]) {
      const result = stepTrainRail({ speed, distance: 10 }, { ...neutral, brake: 256 });
      expect(result.speed).toBeCloseTo(0, 14);
      expect(result.distance).toBe(10);
    }
    const positive = stepTrainRail({ speed: 0.1, distance: 0 }, { ...neutral, brake: 256 });
    const negative = stepTrainRail({ speed: -0.1, distance: 0 }, { ...neutral, brake: 256 });
    expect(positive.speed).toBeCloseTo(0.098 * 0.999750018119812, 14);
    expect(negative.speed).toBeCloseTo(-positive.speed, 14);
  });
  it('reverses local engine direction on counterclockwise track', () => {
    const cw = stepTrainRail({ speed: 0, distance: 0 }, { ...neutral, gas: 256 });
    const ccw = stepTrainRail({ speed: 0, distance: 0 }, { ...neutral, gas: 256, clockwise: false });
    expect(ccw.speed).toBeCloseTo(-cw.speed, 14);
    expect(ccw.distance).toBeCloseTo(-cw.distance, 14);
  });
  it('integrates multiple native frames with the native exponential drag', () => {
    const result = stepTrainRail({ speed: 0.2, distance: 4 }, { ...neutral, frames: 2 });
    expect(result.speed).toBeCloseTo(0.2 * 0.999750018119812 ** 2, 14);
    expect(result.distance).toBeCloseTo(4 + 2 * result.speed, 14);
  });
});
