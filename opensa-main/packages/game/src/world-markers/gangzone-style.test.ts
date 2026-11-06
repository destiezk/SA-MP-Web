import { describe, expect, it } from 'vitest';

import type { ServerGangZone } from './types';

import { ZONE_FLASH_PERIOD_MS, zoneColorAt, zoneQuadOf, zoneVisible } from './gangzone-style';

function zone(overrides: Partial<ServerGangZone> = {}): ServerGangZone {
  return {
    Col: { a: 0x80, b: 0, g: 255, r: 0 },
    FlashColor: null,
    ID: 1,
    Max: { x: 40, y: 40 },
    Min: { x: 0, y: 0 },
    ...overrides,
  };
}

describe('zoneQuadOf', () => {
  it('centres the quad on the box with its extents', () => {
    expect(zoneQuadOf(zone({ Max: { x: 0, y: 50 }, Min: { x: -40, y: 10 } }))).toEqual({
      centerX: -20,
      centerY: 30,
      depth: 40,
      width: 40,
    });
  });
});

describe('zoneColorAt', () => {
  it('non-flashing zones hold their base colour', () => {
    expect(zoneColorAt(zone(), 12345)).toBe(0x00ff00);
  });

  it('flashing zones alternate base/flash at a ~500 ms cadence', () => {
    const flashing = zone({ FlashColor: { a: 0x80, b: 255, g: 0, r: 0 } });
    expect(zoneColorAt(flashing, 0)).toBe(0x00ff00);
    expect(zoneColorAt(flashing, ZONE_FLASH_PERIOD_MS / 2 + 1)).toBe(0x0000ff);
    expect(zoneColorAt(flashing, ZONE_FLASH_PERIOD_MS + 1)).toBe(0x00ff00);
  });
});

describe('zoneVisible', () => {
  it('visible inside/near the box, culled far away', () => {
    const info = zone();
    expect(zoneVisible(info, { x: 20, y: 20 })).toBe(true); // inside
    expect(zoneVisible(info, { x: 200, y: 200 })).toBe(false); // ~226 m away
    expect(zoneVisible(info, { x: 150, y: 0 })).toBe(true); // 110 m east — within range
  });
});
