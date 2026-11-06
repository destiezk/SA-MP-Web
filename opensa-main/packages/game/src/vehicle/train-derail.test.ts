import { describe, expect, it } from 'vitest';
import { parseTrainTrack, type TrainTrack } from './train-track';
import { stepTrainRailBody, trainRailBodyPose, type TrainRailBody } from './train-rail-body';
import {
  TRAIN_DERAIL_MAX_TURN_DOT,
  TRAIN_DERAIL_MIN_SPEED,
  trainBoardingAllowed,
  trainDerails,
  trainDerailsAfterStep,
  trainNodeIndexAt,
  trainTurnDot,
} from './train-derail';

const polygon = (nodes: number, radius: number): TrainTrack => parseTrainTrack(
  [String(nodes), ...Array.from({ length: nodes }, (_, i) => {
    const a = (i / nodes) * Math.PI * 2;
    return `${(Math.cos(a) * radius).toFixed(3)} ${(Math.sin(a) * radius).toFixed(3)} 10 0`;
  })].join('\n'),
);
const square = parseTrainTrack('4\n0 0 0 0\n100 0 0 0\n100 100 0 0\n0 100 0 0');
const gentle = polygon(120, 1000); // 3 degree turns: cos 3deg = 0.99863 > 0.996
const sharp = polygon(60, 1000); // 6 degree turns: cos 6deg = 0.99452 < 0.996
const base = { track: sharp, nodeIndex: 10, speed: 1.5, playerControlled: true, anyCarriageInTunnel: false };

describe('train derailment rule (CTrain::ProcessControl 0x6f8c41..0x6f8e25)', () => {
  it('uses the native constants 1.0 and 0.996f', () => {
    expect(TRAIN_DERAIL_MIN_SPEED).toBe(1);
    expect(TRAIN_DERAIL_MAX_TURN_DOT).toBe(Math.fround(0.996));
  });

  it('negatives first: no derail unless every native condition holds', () => {
    expect(trainDerails(base)).toBe(true); // control: all conditions hold
    expect(trainDerails({ ...base, speed: 1 })).toBe(false); // strictly greater than 1.0
    expect(trainDerails({ ...base, speed: 0.999 })).toBe(false);
    expect(trainDerails({ ...base, speed: 0 })).toBe(false);
    expect(trainDerails({ ...base, playerControlled: false })).toBe(false); // STATUS_PLAYER only
    expect(trainDerails({ ...base, anyCarriageInTunnel: true })).toBe(false);
    expect(trainDerails({ ...base, track: gentle })).toBe(false); // turn dot above 0.996
  });

  it('compares the absolute speed, so reverse running derails too', () => {
    expect(trainDerails({ ...base, speed: -1.5 })).toBe(true);
    expect(trainDerails({ ...base, speed: -1 })).toBe(false);
  });

  it('rejects non-finite or out-of-range input instead of guessing', () => {
    expect(() => trainDerails({ ...base, speed: NaN })).toThrow();
    expect(() => trainDerails({ ...base, speed: Infinity })).toThrow();
    expect(() => trainDerails({ ...base, nodeIndex: -1 })).toThrow();
    expect(() => trainDerails({ ...base, nodeIndex: 60 })).toThrow();
    expect(() => trainDerails({ ...base, nodeIndex: 1.5 })).toThrow();
  });

  it('computes the turn dot of (node - previous) against (previous - previous2)', () => {
    for (let i = 0; i < 4; i += 1) expect(trainTurnDot(square, i)).toBeCloseTo(0, 6); // 90 degrees
    expect(trainTurnDot(gentle, 10)!).toBeCloseTo(Math.cos(Math.PI / 60), 3);
    expect(trainTurnDot(sharp, 10)!).toBeCloseTo(Math.cos(Math.PI / 30), 3);
    expect(() => trainTurnDot(square, 4)).toThrow();
  });

  it('wraps the previous nodes at indices 0 and 1 [JUDGEMENT: native reads one past the array]', () => {
    expect(trainTurnDot(sharp, 0)!).toBeCloseTo(trainTurnDot(sharp, 10)!, 3);
    expect(trainTurnDot(sharp, 1)!).toBeCloseTo(trainTurnDot(sharp, 10)!, 3);
  });

  it('does not derail on a zero-length segment [JUDGEMENT: native normalise is unproven]', () => {
    const duplicate = parseTrainTrack('4\n0 0 0 0\n0 0 0 0\n100 0 0 0\n100 100 0 0');
    expect(trainTurnDot(duplicate, 2)).toBeNull();
    expect(trainDerails({ ...base, track: duplicate, nodeIndex: 2 })).toBe(false);
  });

  it('selects the node containing the rail distance, using the previous frame distance', () => {
    expect(trainNodeIndexAt(square, 0)).toBe(0);
    expect(trainNodeIndexAt(square, 50)).toBe(0);
    expect(trainNodeIndexAt(square, 150)).toBe(1);
    expect(trainNodeIndexAt(square, 399)).toBe(3);
    expect(trainNodeIndexAt(square, 450)).toBe(0); // wraps
    expect(trainNodeIndexAt(square, -50)).toBe(3);
    expect(() => trainNodeIndexAt(square, NaN)).toThrow();
  });
});

describe('boarding a derailed train (CTaskComplexEnterCar::CreateFirstSubTask 0x643adc..0x643af7)', () => {
  it('refuses entry once the train is off its rails', () => {
    expect(trainBoardingAllowed({ derailed: true })).toBe(false);
    expect(trainBoardingAllowed({ derailed: false })).toBe(true);
  });
});

describe('driving into a derailment (stepTrainRailBody + trainDerailsAfterStep)', () => {
  const drive = (track: TrainTrack, frames: number, context: { playerControlled: boolean; anyCarriageInTunnel: boolean }) => {
    let body: TrainRailBody = trainRailBodyPose(track, { speed: 0, distance: 3 }, 20, 1, true)!;
    for (let frame = 0; frame < frames; frame += 1) {
      const next = stepTrainRailBody(track, body, { length: 20, height: 1, clockwise: true, accelerate: 256, brake: 0, carriagesPulled: 0, seconds: 1 / 50 })!;
      if (trainDerailsAfterStep(track, body, next, context)) return { frame, speed: next.state.speed };
      body = next;
    }
    return null;
  };
  const player = { playerControlled: true, anyCarriageInTunnel: false };

  it('full throttle through 6 degree turns derails just after passing 1.0 m/frame', () => {
    const result = drive(sharp, 6000, player)!;
    expect(result).not.toBeNull();
    expect(result.speed).toBeGreaterThan(1);
    expect(result.speed).toBeLessThan(1.01);
    expect(result.frame).toBeGreaterThan(1500); // about 1880 frames at 255/256 gas for 0 carriages
  });

  it('never derails on gentle curves, in a tunnel, or under autopilot', () => {
    expect(drive(gentle, 8000, player)).toBeNull();
    expect(drive(sharp, 6000, { playerControlled: true, anyCarriageInTunnel: true })).toBeNull();
    expect(drive(sharp, 6000, { playerControlled: false, anyCarriageInTunnel: false })).toBeNull();
  });
});
