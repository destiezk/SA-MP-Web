import { describe, expect, it, vi } from 'vitest';

import type { RadarBlip, RadarFrame, RadarInput } from './radar-state';

import { drawRadar, RADAR_CANVAS_SIZE, radarPixelsPerUnit } from './draw-radar';
import { radarFrame } from './radar-state';

type Spy = ReturnType<typeof vi.fn<(...args: unknown[]) => void>>;

const { height: HEIGHT, width: WIDTH } = RADAR_CANVAS_SIZE;
const METHODS = [
  'beginPath',
  'clearRect',
  'clip',
  'closePath',
  'drawImage',
  'ellipse',
  'fill',
  'fillRect',
  'fillText',
  'lineTo',
  'moveTo',
  'restore',
  'rotate',
  'save',
  'scale',
  'stroke',
  'strokeText',
  'translate',
];

function blip(overrides: Partial<RadarBlip>): RadarBlip {
  return {
    clamped: false,
    color: '#00ff00',
    elevation: 'level',
    key: 'player:3',
    kind: 'player',
    name: 'Walker',
    sprite: null,
    x: 0,
    y: -0.5,
    ...overrides,
  };
}
function context(): { ctx: CanvasRenderingContext2D; spy: Record<string, Spy> } {
  const spy = Object.fromEntries(METHODS.map((key) => [key, vi.fn<(...args: unknown[]) => void>()]));

  return { ctx: spy as unknown as CanvasRenderingContext2D, spy };
}
function frame(): RadarFrame {
  return {
    blips: [],
    cameraHeadingRadians: 0,
    gangZones: [],
    headingRadians: Math.PI / 2,
    interior: 0,
    north: { x: 0, y: -1 },
    origin: { x: -2750, y: 2750, z: 0 },
    range: 180,
    reason: null,
    visible: true,
  };
}
const empty = { sprites: new Map<number, CanvasImageSource>(), tiles: new Map<number, CanvasImageSource>() };

describe('drawRadar', () => {
  describe('negative cases', () => {
    it('clears a hidden frame without drawing stale tiles or arrows', () => {
      const { ctx, spy } = context();
      drawRadar(ctx, { ...frame(), reason: 'offline', visible: false }, empty, WIDTH, HEIGHT);
      expect(spy.clearRect).toHaveBeenCalledWith(0, 0, WIDTH, HEIGHT);
      expect(spy.drawImage).not.toHaveBeenCalled();
      expect(spy.rotate).not.toHaveBeenCalled();
    });

    it('never draws an overworld tile in an interior', () => {
      const { ctx, spy } = context();
      drawRadar(
        ctx,
        { ...frame(), interior: 5 },
        { ...empty, tiles: new Map([[0, {} as CanvasImageSource]]) },
        WIDTH,
        HEIGHT,
      );
      expect(spy.drawImage).not.toHaveBeenCalled();
    });

    it('writes no player names on the radar (the native radar has none)', () => {
      const { ctx, spy } = context();
      drawRadar(ctx, { ...frame(), blips: [blip({})] }, empty, WIDTH, HEIGHT);
      expect(spy.fillText).not.toHaveBeenCalledWith('Walker', expect.anything(), expect.anything());
    });

    it('falls back to a stroked ellipse ring and a text N when the hud textures are missing', () => {
      const { ctx, spy } = context();
      drawRadar(ctx, frame(), empty, WIDTH, HEIGHT);
      expect(spy.stroke).toHaveBeenCalled();
      expect(spy.fillText).toHaveBeenCalledWith('N', WIDTH / 2, 0 + (HEIGHT / 2 - 38 * 2));
    });
  });

  describe('positive cases', () => {
    it('draws the northwest tile in rotated world space with its north edge at the top', () => {
      const { ctx, spy } = context();
      const tile = {} as CanvasImageSource;
      drawRadar(
        ctx,
        { ...frame(), cameraHeadingRadians: 0.5 },
        { ...empty, tiles: new Map([[0, tile]]) },
        WIDTH,
        HEIGHT,
      );
      const call = spy.drawImage.mock.calls[0];
      expect(call[0]).toBe(tile);
      expect(call[1]).toBeCloseTo(-250 / 180);
      expect(call[2]).toBeCloseTo(-250 / 180);
      expect(call[3]).toBeCloseTo((500 / 180) * 1.004);
      expect(spy.scale).toHaveBeenCalledWith(47 * 2, 38 * 2);
      expect(spy.rotate).toHaveBeenCalledWith(0.5);
    });

    it('turns the local arrow by the player heading relative to the camera', () => {
      const { ctx, spy } = context();
      drawRadar(ctx, { ...frame(), cameraHeadingRadians: 0.25, headingRadians: 1 }, empty, WIDTH, HEIGHT);
      expect(spy.rotate).toHaveBeenLastCalledWith(0.25 - 1);
    });

    it('renders an authored map sprite 16 units wide and a player square independently', () => {
      const { ctx, spy } = context();
      const state = frame();
      state.blips = [blip({ key: 'icon:1', kind: 'icon', sprite: 30, x: 0.5, y: 0 }), blip({ y: -0.5 })];
      const sprite = {} as CanvasImageSource;
      drawRadar(ctx, state, { ...empty, sprites: new Map([[30, sprite]]) }, WIDTH, HEIGHT);
      expect(spy.drawImage).toHaveBeenCalledWith(sprite, WIDTH / 2 + 0.5 * 94 - 16, HEIGHT / 2 - 16, 32, 32);
      // black 6-unit-half outline then the 4-unit fill: native ShowRadarTraceWithHeight (size 2)
      expect(spy.fillRect).toHaveBeenCalledWith(WIDTH / 2 - 6, HEIGHT / 2 - 38 - 6, 12, 12);
      expect(spy.fillRect).toHaveBeenCalledWith(WIDTH / 2 - 4, HEIGHT / 2 - 38 - 4, 8, 8);
    });

    it('draws triangles for blips above or below the player and no fillRect for them', () => {
      const { ctx, spy } = context();
      const state = frame();
      state.blips = [blip({ elevation: 'above' }), blip({ elevation: 'below', key: 'player:4' })];
      drawRadar(ctx, state, empty, WIDTH, HEIGHT);
      // two triangles (outline + fill each) and the fallback local arrow
      expect(spy.closePath).toHaveBeenCalledTimes(5);
      // the only fillRect is the map background
      expect(spy.fillRect).toHaveBeenCalledTimes(1);
    });

    it('draws the radar ring as four mirrored quadrants and the N sprite on the rim', () => {
      const { ctx, spy } = context();
      const ring = {} as CanvasImageSource;
      const north = {} as CanvasImageSource;
      drawRadar(ctx, { ...frame(), north: { x: -1, y: 0 } }, { ...empty, hud: { north, ring } }, WIDTH, HEIGHT);
      const ringDraws = spy.drawImage.mock.calls.filter((call) => call[0] === ring);
      expect(ringDraws).toHaveLength(4);
      expect(spy.scale.mock.calls).toEqual(
        expect.arrayContaining([
          [1, 1],
          [-1, 1],
          [1, -1],
          [-1, -1],
        ]),
      );
      expect(spy.drawImage).toHaveBeenCalledWith(north, WIDTH / 2 - 94 - 16, HEIGHT / 2 - 16, 32, 32);
    });
  });
});

describe('radarPixelsPerUnit', () => {
  describe('negative cases', () => {
    it('keeps the default 2 px per unit for a hidden canvas, garbage widths and garbage pixel ratios', () => {
      expect(radarPixelsPerUnit(0, 2)).toBe(2);
      expect(radarPixelsPerUnit(-300, 1)).toBe(2);
      expect(radarPixelsPerUnit(NaN, 1)).toBe(2);
      expect(radarPixelsPerUnit(Infinity, 1)).toBe(2);
      expect(radarPixelsPerUnit(354, NaN)).toBe(3);
      expect(radarPixelsPerUnit(354, 0)).toBe(3);
      expect(radarPixelsPerUnit(354, -2)).toBe(3);
    });

    it('never goes below the default for a small box and never above 6 for a huge one', () => {
      expect(radarPixelsPerUnit(140, 1)).toBe(2);
      expect(radarPixelsPerUnit(100000, 3)).toBe(6);
    });
  });

  describe('positive cases', () => {
    it('gives one backing pixel per device pixel, rounded up', () => {
      expect(radarPixelsPerUnit(354, 1)).toBe(3);
      expect(radarPixelsPerUnit(236, 2)).toBe(4);
      expect(radarPixelsPerUnit(354, 2)).toBe(6);
      expect(radarPixelsPerUnit(140, 2)).toBe(3);
    });
  });
});

/** A world with one player north-east, one checkpoint and one map icon on the rim, at a polled camera heading. */
function worldInput(cameraHeadingRadians: number, speed = 0): RadarInput {
  return {
    cameraHeadingRadians,
    checkpoint: { position: { x: -30, y: 60, z: 0 }, size: 4 },
    connection: 'online',
    gangZones: new Map(),
    headingRadians: 0.7,
    interior: 0,
    mapIcons: new Map(),
    origin: { x: 100, y: -200, z: 10 },
    players: [{ color: 0x00ff00ff, id: 3, isNpc: false, name: 'Walker', position: { x: 190, y: -110, z: 12 } }],
    raceCheckpoint: null,
    selecting: false,
    vehicle: { altitude: 10, plane: false, speed },
  };
}
const flags = { flyCamera: false, mapViewer: false };
function callsOf(spy: Spy): unknown[][] {
  return spy.mock.calls.map((call) => [...call]);
}
function expectCallsClose(actual: unknown[][], expected: unknown[][]): void {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((call, index) => {
    call.forEach((value, argument) => {
      if (typeof value === 'number') expect(value).toBeCloseTo(expected[index][argument] as number, 6);
    });
  });
}

describe('drawRadar live view', () => {
  describe('negative cases', () => {
    it('draws exactly the same with a view equal to the frame headings as without one', () => {
      const polled = radarFrame(worldInput(0.4), flags, 0);
      const plain = context();
      drawRadar(plain.ctx, polled, empty, WIDTH, HEIGHT);
      const viewed = context();
      drawRadar(viewed.ctx, polled, empty, WIDTH, HEIGHT, {
        cameraHeadingRadians: polled.cameraHeadingRadians,
        playerHeadingRadians: polled.headingRadians,
      });
      for (const key of ['fillRect', 'rotate', 'moveTo', 'lineTo', 'translate', 'scale', 'fillText']) {
        expect(callsOf(viewed.spy[key])).toEqual(callsOf(plain.spy[key]));
      }
    });

    it('leaks no layout between draws: the same frame draws identically after another frame and view', () => {
      const first = context();
      const polled = radarFrame(worldInput(0.4), flags, 0);
      drawRadar(first.ctx, polled, empty, WIDTH, HEIGHT);
      drawRadar(context().ctx, radarFrame(worldInput(2), flags, 0), empty, WIDTH / 2, HEIGHT / 2, {
        cameraHeadingRadians: -1,
        playerHeadingRadians: 3,
      });
      const again = context();
      drawRadar(again.ctx, polled, empty, WIDTH, HEIGHT);
      for (const key of ['fillRect', 'rotate', 'moveTo', 'lineTo', 'translate', 'scale', 'fillText']) {
        expect(callsOf(again.spy[key])).toEqual(callsOf(first.spy[key]));
      }
    });

    it('clears and draws nothing from a hidden frame even with a view', () => {
      const { ctx, spy } = context();
      drawRadar(ctx, { ...frame(), reason: 'offline', visible: false }, empty, WIDTH, HEIGHT, {
        cameraHeadingRadians: 1,
        playerHeadingRadians: 2,
      });
      expect(spy.rotate).not.toHaveBeenCalled();
      expect(spy.fillRect).not.toHaveBeenCalled();
    });
  });

  describe('positive cases', () => {
    it('turns the map and the local arrow by the view headings', () => {
      const { ctx, spy } = context();
      drawRadar(ctx, frame(), empty, WIDTH, HEIGHT, { cameraHeadingRadians: 1.5, playerHeadingRadians: 0.25 });
      expect(spy.rotate).toHaveBeenCalledWith(1.5);
      expect(spy.rotate).toHaveBeenLastCalledWith(1.5 - 0.25);
    });

    it('turns a polled blip by the heading change: (0, -0.5) after a quarter turn sits at (0.5, 0)', () => {
      const { ctx, spy } = context();
      const state = frame();
      state.blips = [blip({ x: 0, y: -0.5 })];
      drawRadar(ctx, state, empty, WIDTH, HEIGHT, { cameraHeadingRadians: Math.PI / 2, playerHeadingRadians: 0 });
      const outline = spy.fillRect.mock.calls.find((call) => call[2] === 12);
      expect(outline?.[0]).toBeCloseTo(WIDTH / 2 + 0.5 * 94 - 6, 6);
      expect(outline?.[1]).toBeCloseTo(HEIGHT / 2 - 6, 6);
    });

    it.each([
      [0, 1.2],
      [0.4, -2.5],
      [-3, 3],
      [2, 2.0001],
    ])('a frame polled at camera heading %f redrawn at %f equals a frame built at the new heading', (polledAt, now) => {
      const stale = radarFrame(worldInput(polledAt), flags, 0);
      const fresh = radarFrame(worldInput(now), flags, 0);
      const north = {} as CanvasImageSource;
      const images = { ...empty, hud: { north } };
      const viewed = context();
      drawRadar(viewed.ctx, stale, images, WIDTH, HEIGHT, { cameraHeadingRadians: now, playerHeadingRadians: 0.7 });
      const direct = context();
      drawRadar(direct.ctx, fresh, images, WIDTH, HEIGHT);
      expectCallsClose(callsOf(viewed.spy.fillRect), callsOf(direct.spy.fillRect));
      expectCallsClose(callsOf(viewed.spy.drawImage), callsOf(direct.spy.drawImage));
      expectCallsClose(callsOf(viewed.spy.rotate), callsOf(direct.spy.rotate));
    });

    it('lays tiles out against the range of the frame: at 350 m the tile is 500/350 wide', () => {
      const { ctx, spy } = context();
      const tile = {} as CanvasImageSource;
      drawRadar(ctx, { ...frame(), range: 350 }, { ...empty, tiles: new Map([[0, tile]]) }, WIDTH, HEIGHT);
      const call = spy.drawImage.mock.calls[0];
      expect(call[1]).toBeCloseTo(-250 / 350);
      expect(call[2]).toBeCloseTo(-250 / 350);
      expect(call[3]).toBeCloseTo((500 / 350) * 1.004);
    });
  });
});

describe('drawRadar tile culling', () => {
  const tile = {} as CanvasImageSource;
  const allTiles = new Map<number, CanvasImageSource>(Array.from({ length: 144 }, (_, index) => [index, tile]));
  function drawn(origin: { x: number; y: number }, range = 180, tiles = allTiles): number {
    const { ctx, spy } = context();
    drawRadar(ctx, { ...frame(), origin: { ...origin, z: 0 }, range }, { ...empty, tiles }, WIDTH, HEIGHT);

    return spy.drawImage.mock.calls.filter((call) => call[0] === tile).length;
  }

  describe('negative cases', () => {
    it('draws no tile that lies wholly outside the radar circle', () => {
      // tile 0 is x -3000..-2500, y 2500..3000; the origin is 400 m south-east of it
      expect(drawn({ x: -2100, y: 2100 }, 180, new Map([[0, tile]]))).toBe(0);
    });

    it('skips a tile whose drawn square is exactly one range away (it only touches the circle) and one just beyond', () => {
      expect(drawn({ x: -2498 + 180, y: 2750 }, 180, new Map([[0, tile]]))).toBe(0); // drawn square ends at -2498
      // east of the tile the 0.4 % oversize (2 m) counts: gap 183 m real = 181 m drawn, still outside 180
      expect(drawn({ x: -2500 + 183, y: 2750 }, 180, new Map([[0, tile]]))).toBe(0);
    });

    it('does not draw the full 144-tile cache every repaint: a Los Santos position draws at most four', () => {
      expect(drawn({ x: 2495, y: -1675 })).toBeLessThanOrEqual(4);
      expect(drawn({ x: 2495, y: -1675 })).toBeGreaterThan(0);
    });
  });

  describe('positive cases', () => {
    it('still draws a tile whose seam oversize alone reaches the circle (real gap 181 m, drawn gap 179 m)', () => {
      expect(drawn({ x: -2500 + 181, y: 2750 }, 180, new Map([[0, tile]]))).toBe(1);
    });

    it('draws a tile the origin stands on and every tile a wider range reaches', () => {
      expect(drawn({ x: -2750, y: 2750 }, 180, new Map([[0, tile]]))).toBe(1);
      expect(drawn({ x: -2100, y: 2100 }, 350, new Map([[0, tile]]))).toBe(0); // 400 m diagonal gap is still beyond 350
      expect(drawn({ x: -2350, y: 2350 }, 350, new Map([[0, tile]]))).toBe(1); // 212 m diagonal gap is inside
    });

    it('draws more tiles when the range grows', () => {
      expect(drawn({ x: 2495, y: -1675 }, 350)).toBeGreaterThan(drawn({ x: 2495, y: -1675 }, 180));
    });
  });
});
