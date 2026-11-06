import { describe, expect, it } from 'vitest';
import { parseTrainTrack } from './train-track';
import { stepTrainRailBody, trainRailBodyPose } from './train-rail-body';

const track = parseTrainTrack('4\n0 0 0 0\n100 0 0 0\n100 100 0 0\n0 100 0 0');
const options = { length: 4, height: 0.75, clockwise: true, accelerate: 256, brake: 0, carriagesPulled: 0, seconds: 1 / 50 };

describe('standalone train rail body', () => {
  it('forms a pose from two rail samples and wraps at the track end', () => {
    const first = trainRailBodyPose(track, { speed: 0, distance: 3 }, 4, 0.75, true)!;
    expect(first.position).toEqual([5, 0, 0.75]);
    expect(first.forward).toEqual([1, 0, 0]);
    expect(trainRailBodyPose(track, { speed: 0, distance: track.totalDistance + 3 }, 4, 0.75, true)!.position).toEqual(first.position);
    expect(trainRailBodyPose(track, { speed: 0, distance: 3 }, 4, 0.75, false)!.forward[0]).toBe(-1);
  });
  it('advances under power and slows under the opposite pedal without mutating the input', () => {
    const initial = trainRailBodyPose(track, { speed: 0, distance: 3 }, 4, 0.75, true)!;
    const moving = stepTrainRailBody(track, initial, options)!;
    expect(moving.state.speed).toBeGreaterThan(0);
    expect(moving.position[0]).toBeGreaterThan(initial.position[0]);
    expect(initial.state).toEqual({ speed: 0, distance: 3 });
    const braking = stepTrainRailBody(track, moving, { ...options, accelerate: 0, brake: 256 })!;
    expect(braking.state.speed).toBeLessThan(moving.state.speed);
  });
  it('cuts reverse propulsion with the engine off while retaining braking', () => {
    const stopped = trainRailBodyPose(track, { speed: 0, distance: 3 }, 4, 0, true)!;
    const reverse = stepTrainRailBody(track, stopped, { ...options, accelerate: 0, brake: 256, propulsion: false })!;
    expect(reverse.state.speed).toBe(0);
    const moving = trainRailBodyPose(track, { speed: 0.1, distance: 3 }, 4, 0, true)!;
    const braking = stepTrainRailBody(track, moving, { ...options, accelerate: 0, brake: 256, propulsion: false })!;
    expect(braking.state.speed).toBeLessThan(moving.state.speed);
  });
  it('rejects invalid timing, state and geometry instead of producing a body pose', () => {
    const initial = trainRailBodyPose(track, { speed: 0, distance: 3 }, 4, 0, true)!;
    expect(stepTrainRailBody(track, initial, { ...options, seconds: 0 })).toBeNull();
    expect(stepTrainRailBody(track, initial, { ...options, carriagesPulled: -1 })).toBeNull();
    expect(trainRailBodyPose(track, { speed: NaN, distance: 3 }, 4, 0, true)).toBeNull();
    expect(trainRailBodyPose(track, initial.state, 0, 0, true)).toBeNull();
  });
});
