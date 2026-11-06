import { describe, expect, it } from 'vitest';
import { trainTwinMode } from './train-twin-mode';

describe('train twin authority', () => {
  const pose = [0.1, 0.2, 0.3, 0.9] as const;
  it.each([537, 538, 449])('gives model %i passenger only a received pose', (id) => {
    expect(trainTwinMode(id, true, 270, pose)).toEqual({ kind: 'passenger', rotation: pose });
  });
  it('keeps the existing driver direction seed rather than the passenger pose', () => {
    expect(trainTwinMode(537, false, 270, pose)).toEqual({ kind: 'driver', clockwise: true });
    expect(trainTwinMode(537, false, 180, pose)).toEqual({ kind: 'driver', clockwise: false });
  });
  it('carries the capture data only into the driver mode', () => {
    const capture = { wireWord: 0x3f000000, velocityMps: [1, 0, 0] as const, ageMs: 20 };
    expect(trainTwinMode(537, false, 270, pose, capture)).toEqual({ kind: 'driver', clockwise: true, capture });
    expect(trainTwinMode(537, true, 270, pose, capture)).toEqual({ kind: 'passenger', rotation: pose });
    expect(trainTwinMode(537, false, 270, pose, null)).toEqual({ kind: 'driver', clockwise: true });
    expect('capture' in trainTwinMode(537, false, 270, pose)!).toBe(false);
  });
  it.each([0, 400, 569, 570])('does not grant unimplemented model %i train authority', (id) => {
    expect(trainTwinMode(id, true, 270, pose)).toBeUndefined();
    expect(trainTwinMode(id, false, 270, pose, { wireWord: 0x3f000000, velocityMps: null, ageMs: 0 })).toBeUndefined();
  });
});
