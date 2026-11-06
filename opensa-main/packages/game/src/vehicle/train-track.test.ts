import { describe, expect, it } from 'vitest';
import { closestTrainTrackNode, initialTrainTrackPose, loadTrainTracks, parseTrainTrack, projectTrainOnTrack, TRAIN_TRACK_FILES, trainTrackPosition } from './train-track';

describe('native train track loading', () => {
  it('quantises signed coordinates, accumulates horizontal distance, and closes the loop', () => {
    const track = parseTrainTrack('3\n0.24 -0.24 2.99 1\n3.01 0 8 0\n3 4 100 0\n');
    expect(track.nodes[0]).toEqual({ position: [0.125, -0.125, 2.875], distance: 0, station: true });
    expect(track.nodes[1].distance).toBeCloseTo(2.6666666667);
    expect(track.totalDistance).toBeCloseTo(Math.hypot(2.875, 0.125) + 4 + Math.hypot(2.875, 4.125), 5);
    expect(trainTrackPosition(track, 0)).toEqual([0.125, -0.125, 2.875]);
    expect(trainTrackPosition(track, -0.01)[0]).toBeCloseTo(0.13, 1);
    expect(trainTrackPosition(track, track.totalDistance)).toEqual([0.125, -0.125, 2.875]);
  });

  it('supports the native processed header and rejects incomplete, malformed or unsafe data', () => {
    expect(parseTrainTrack('processed\n2\n0 0 0 0\n1 0 0 0\n').nodes).toHaveLength(2);
    for (const text of ['2\n0 0 0 0', '2\n0 0 0 0\nno 0 0 0', '2\n5000 0 0 0\n1 0 0 0', '2\n0 0 0 0\n0 0 0 0']) {
      expect(() => parseTrainTrack(text)).toThrow();
    }
  });

  it('requests the four existing catalogued tracks before reading them', async () => {
    const requests: readonly string[][] = [];
    const fs = { ensure: async (names: readonly string[]) => { (requests as string[][]).push([...names]); }, getText: () => '2\n0 0 0 0\n1 0 0 0' };
    expect(await loadTrainTracks(fs)).toHaveLength(4);
    expect(requests).toEqual([[...TRAIN_TRACK_FILES]]);
    await expect(loadTrainTracks({ getText: () => null })).rejects.toThrow('Missing train track');
  });

  it('selects the closest node across four tracks in 3D and keeps the first tie', () => {
    const elevated = parseTrainTrack('2\n0 0 20 0\n2 0 20 0');
    const lower = parseTrainTrack('2\n0 0 0 0\n2 0 0 0');
    expect(closestTrainTrackNode([elevated, lower], [1, 0, 1])).toEqual({ trackIndex: 1, nodeIndex: 0, distance: Math.fround(Math.SQRT2) });
    expect(closestTrainTrackNode([lower, lower], [0, 0, 0])).toEqual({ trackIndex: 0, nodeIndex: 0, distance: 0 });
    expect(closestTrainTrackNode([], [0, 0, 0])).toBeNull();
    expect(closestTrainTrackNode([lower], [200000, 0, 0])).toBeNull();
    expect(() => closestTrainTrackNode([lower], [NaN, 0, 0])).toThrow();
  });

  it('projects onto the first eligible XY segment and subtracts half the model length', () => {
    const track = parseTrainTrack('3\n0 0 0 0\n10 0 0 0\n10 10 0 0');
    expect(projectTrainOnTrack(track, [5, 2, 999], 4)).toEqual({ segmentIndex: 0, fraction: 0.5, railDistance: 3 });
    expect(projectTrainOnTrack(track, [5, -3, 0], 4)).toBeNull();
    expect(projectTrainOnTrack(track, [0, 0, 0], 4)?.segmentIndex).toBe(2);
    expect(() => projectTrainOnTrack(track, [5, 2, 0], -1)).toThrow();
    const wrapped = projectTrainOnTrack(track, [1, 0, 0], 8);
    expect(wrapped?.railDistance).toBeCloseTo(track.totalDistance - 3, 5);
  });

  it('forms the locomotive centre and forward from two rail points and true COL height', () => {
    const track = parseTrainTrack('3\n0 0 0 0\n10 0 0 0\n10 10 0 0');
    const bounds = { min: [-1, -2, -1] as const, max: [1, 2, 2] as const };
    const forward = initialTrainTrackPose([track], [5, 0, 0], true, bounds, -0.25)!;
    expect(forward.position).toEqual([5, 0, 0.75]);
    expect(forward.forward).toEqual([1, 0, 0]);
    expect(initialTrainTrackPose([track], [5, 0, 0], false, bounds, -0.25)!.forward[0]).toBe(-1);
    expect(initialTrainTrackPose([track], [100, 100, 0], true, bounds, -0.25)).toBeNull();
  });
});
