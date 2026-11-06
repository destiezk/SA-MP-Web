import { describe, expect, it } from 'vitest';
import { parseTrainTrack } from './train-track';
import { trainChainDistances, trainChainPoses, trainCarriageLength } from './train-chain';

const loop = parseTrainTrack('4\n0 0 0 0\n1000 0 0 0\n1000 1000 0 0\n0 1000 0 0'); // total 4000
const parts = [{ length: 20, height: 1 }, { length: 12, height: 1 }, { length: 10, height: 1 }];

describe('carriage chain (CreateMissionTrain 0x6f7715..0x6f7783, ProcessControl 0x6f8e25..0x6f8e7b)', () => {
  it('uses the COL bounding box Y length (max.y - min.y)', () => {
    expect(trainCarriageLength({ min: [-1, -10, -2], max: [1, 10, 2] })).toBe(20);
    expect(() => trainCarriageLength({ min: [0, 5, 0], max: [0, 5, 0] })).toThrow();
    expect(() => trainCarriageLength({ min: [0, NaN, 0], max: [0, 5, 0] })).toThrow();
  });

  it('clockwise: each carriage sits its own length behind the previous one', () => {
    expect(trainChainDistances(500, [20, 12, 10], true, 4000)).toEqual([500, 488, 478]);
  });

  it('counter-clockwise: each carriage sits the PREVIOUS element length ahead in distance', () => {
    expect(trainChainDistances(500, [20, 12, 10], false, 4000)).toEqual([500, 520, 532]);
  });

  it('wraps distances into [0, total) like the native correction loops', () => {
    expect(trainChainDistances(5, [20, 12, 10], true, 4000)).toEqual([5, 3993, 3983]);
    expect(trainChainDistances(3995, [20, 12, 10], false, 4000)).toEqual([3995, 15, 27]);
    expect(trainChainDistances(0, [20], true, 4000)).toEqual([0]);
  });

  it('rejects an empty chain, non-positive or non-finite lengths and a bad track length', () => {
    expect(() => trainChainDistances(0, [], true, 4000)).toThrow();
    expect(() => trainChainDistances(0, [20, 0], true, 4000)).toThrow();
    expect(() => trainChainDistances(0, [20, -3], true, 4000)).toThrow();
    expect(() => trainChainDistances(NaN, [20], true, 4000)).toThrow();
    expect(() => trainChainDistances(0, [20, NaN], true, 4000)).toThrow();
    expect(() => trainChainDistances(0, [20], true, 0)).toThrow();
  });

  it('every carriage shares the head speed and butts against its neighbour without a gap', () => {
    const poses = trainChainPoses(loop, { speed: 0.3, distance: 500 }, parts, true)!;
    expect(poses).toHaveLength(3);
    for (const pose of poses) expect(pose!.state.speed).toBe(0.3);
    // straight section along +X: centre gap = (len_a + len_b) / 2
    expect(poses[0]!.position[0] - poses[1]!.position[0]).toBeCloseTo((20 + 12) / 2, 4);
    expect(poses[1]!.position[0] - poses[2]!.position[0]).toBeCloseTo((12 + 10) / 2, 4);
    for (const pose of poses) expect(pose!.forward[0]).toBeCloseTo(1, 6);
  });

  it('counter-clockwise carriages trail behind a head that faces -X without a gap', () => {
    const poses = trainChainPoses(loop, { speed: -0.3, distance: 500 }, parts, false)!;
    for (const pose of poses) expect(pose!.forward[0]).toBeCloseTo(-1, 6);
    expect(poses[1]!.position[0] - poses[0]!.position[0]).toBeCloseTo((20 + 12) / 2, 4);
    expect(poses[2]!.position[0] - poses[1]!.position[0]).toBeCloseTo((12 + 10) / 2, 4);
  });

  it('returns null rather than a partial chain when any pose is degenerate or input is invalid', () => {
    expect(trainChainPoses(loop, { speed: NaN, distance: 0 }, parts, true)).toBeNull();
    expect(trainChainPoses(loop, { speed: 0, distance: 0 }, [], true)).toBeNull();
    expect(trainChainPoses(loop, { speed: 0, distance: 0 }, [{ length: 0, height: 0 }], true)).toBeNull();
    expect(trainChainPoses(loop, { speed: 0, distance: 0 }, [{ length: 5, height: NaN }], true)).toBeNull();
  });
});
