import { describe, expect, it } from 'vitest';
import { trainSpeedFromWire, trainSpeedWire } from './train-wire';

describe('train packet union', () => {
  it('preserves the IEEE-754 float word including negative speed', () => {
    expect(trainSpeedWire(0)).toBe(0);
    expect(trainSpeedWire(1)).toBe(0x3f800000);
    expect(trainSpeedWire(-0.5)).toBe(0xbf000000);
    expect(trainSpeedWire(0.125)).toBe(0x3e000000);
  });
  it('rejects non-finite values', () => {
    for (const speed of [NaN, Infinity, -Infinity]) expect(() => trainSpeedWire(speed)).toThrow();
  });
});

describe('train packet union decode', () => {
  it('round-trips the float word and keeps the sign', () => {
    for (const speed of [0, 0.125, -0.5, 1, -2.25]) expect(trainSpeedFromWire(trainSpeedWire(speed))).toBe(speed);
  });
  it('returns null for NaN and infinity bit patterns and for non-uint32 input', () => {
    expect(trainSpeedFromWire(0x7fc00000)).toBeNull();
    expect(trainSpeedFromWire(0x7f800000)).toBeNull();
    expect(trainSpeedFromWire(0xff800000)).toBeNull();
    expect(trainSpeedFromWire(-1)).toBeNull();
    expect(trainSpeedFromWire(1.5)).toBeNull();
    expect(trainSpeedFromWire(2 ** 32)).toBeNull();
  });
});
