import { projectRadarPoint } from '@opensa/game/radar/projection';
import { describe, expect, it } from 'vitest';

import { bytesPerCall } from '@opensa/game/diagnostics/alloc-probe';
import { cssColor } from '@opensa/game/plugins/mp/scoreboard';
import { MARKER_WORLD_LIMIT, projectInto, type ProjectedPoint, radarFrame, type RadarBlip, type RadarFrame, type RadarInput, type RadarPosition } from './radar-state';
import { radarRangeOf } from './radar-range';

/* ------------------------------------------------------------------------------------------------------------------------
 * REFERENCE: the implementation before the allocation pass (copied verbatim from the pre-change radar-state.ts: per-blip
 * closure, spread, `every` arrays, `projectRadarPoint` objects, per-call string building). The differential tests below
 * require the new `radarFrame` to produce deeply equal frames for seeded random inputs.
 * ---------------------------------------------------------------------------------------------------------------------- */
function referenceRadarFrame(
  input: RadarInput,
  modes: { flyCamera: boolean; mapViewer: boolean },
  now: number,
): RadarFrame {
  const reason = hiddenReason(input, modes);
  const cameraHeading = Number.isFinite(input.cameraHeadingRadians) ? (input.cameraHeadingRadians ?? 0) : 0;
  const range = radarRangeOf(input.vehicle);
  const north = projectRadarPoint(
    { x: input.origin.x, y: input.origin.y + range * Math.SQRT2 },
    input.origin,
    cameraHeading,
    range,
  );
  const frame: RadarFrame = {
    blips: [],
    cameraHeadingRadians: cameraHeading,
    gangZones: [],
    headingRadians: input.headingRadians,
    interior: input.interior,
    north: { x: north.x, y: -north.y },
    origin: { ...input.origin },
    range,
    reason,
    visible: reason === null,
  };
  if (!frame.visible) return frame;
  const add = (
    position: RadarPosition,
    blip: Omit<RadarBlip, 'clamped' | 'elevation' | 'x' | 'y'>,
    global = true,
  ): void => {
    if (![position.x, position.y, position.z].every(Number.isFinite)) return;
    const projected = projectRadarPoint(position, input.origin, cameraHeading, range);
    if (!global && projected.distance > 1) return;
    frame.blips.push({
      ...blip,
      clamped: projected.clamped,
      elevation: elevationOf(position.z - input.origin.z),
      x: projected.x,
      y: -projected.y,
    });
  };
  for (const player of input.players) {
    if (invisibleOnRadar(player.color)) continue;
    add(
      player.position,
      { color: cssColor(player.color), key: `player:${player.id}`, kind: 'player', name: player.name, sprite: null },
      input.streamedPlayersGlobal === true,
    );
  }
  for (const marker of input.markers ?? []) {
    if (Math.abs(marker.position.x) > MARKER_WORLD_LIMIT || Math.abs(marker.position.y) > MARKER_WORLD_LIMIT) continue;
    if (invisibleOnRadar(marker.color)) continue;
    add(
      marker.position,
      { color: cssColor(marker.color), key: `player:${marker.id}`, kind: 'player', name: marker.name, sprite: null },
      true,
    );
  }
  for (const [id, icon] of input.mapIcons) {
    if (icon.Style > 3) continue;
    add(
      icon.Pos,
      { color: rgba(icon.Col), key: `icon:${id}`, kind: 'icon', name: `Map icon ${id}`, sprite: icon.Type },
      icon.Style === 1 || icon.Style === 3,
    );
  }
  if (input.checkpoint)
    add(input.checkpoint.position, {
      color: '#ff3333',
      key: 'checkpoint',
      kind: 'checkpoint',
      name: 'Checkpoint',
      sprite: null,
    });
  if (input.raceCheckpoint)
    add(input.raceCheckpoint.position, {
      color: '#ff3333',
      key: 'race',
      kind: 'race',
      name: 'Race checkpoint',
      sprite: null,
    });
  if (input.interior !== 0) return frame;
  for (const [id, zone] of input.gangZones) {
    const color = zone.FlashColor !== null && Math.floor(now / 500) % 2 === 1 ? zone.FlashColor : zone.Col;
    const min = projectRadarPoint(zone.Min, input.origin, 0, range, false);
    const max = projectRadarPoint(zone.Max, input.origin, 0, range, false);
    frame.gangZones.push({ color: rgba(color), id, maxX: max.x, maxY: -min.y, minX: min.x, minY: -max.y });
  }

  return frame;
}
function elevationOf(zDifference: number): RadarBlip['elevation'] {
  if (zDifference > 2) return 'above';

  return zDifference >= -4 ? 'level' : 'below';
}
function hiddenReason(input: RadarInput, modes: { flyCamera: boolean; mapViewer: boolean }): RadarFrame['reason'] {
  if (modes.mapViewer) return 'map-viewer';
  if (modes.flyCamera) return 'fly-camera';
  if (input.connection !== 'online') return 'offline';

  return input.selecting ? 'class-selection' : null;
}
function invisibleOnRadar(color: number | undefined): boolean {
  return color !== undefined && (color & 0xff) === 0;
}
function rgba(color: { a: number; b: number; g: number; r: number }): string {
  return `rgba(${color.r},${color.g},${color.b},${color.a / 255})`;
}

/** Seeded generator (mulberry32). */
function random(seed: number): () => number {
  let state = seed;

  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomInput(next: () => number): { input: RadarInput; modes: { flyCamera: boolean; mapViewer: boolean } } {
  const pick = <T,>(values: readonly T[]): T => values[Math.floor(next() * values.length)];
  const coordinate = (spread: number): number =>
    next() < 0.04 ? pick([NaN, Infinity, -Infinity]) : (next() - 0.5) * 2 * spread;
  const position = (spread: number): RadarPosition => ({ x: coordinate(spread), y: coordinate(spread), z: coordinate(30) });
  const colour32 = (): number | undefined =>
    next() < 0.1 ? undefined : next() < 0.15 ? Math.floor(next() * 0x1000000) * 256 : Math.floor(next() * 4294967296);
  const byte = (): number => (next() < 0.05 ? pick([-1, 256, 12.5, NaN]) : Math.floor(next() * 256));
  const rgbaColour = (): { a: number; b: number; g: number; r: number } => ({ a: byte(), b: byte(), g: byte(), r: byte() });
  const origin = { x: (next() - 0.5) * 6000, y: (next() - 0.5) * 6000, z: (next() - 0.5) * 100 };
  const around = (spread: number): RadarPosition => {
    const p = position(spread);

    return { x: origin.x + p.x, y: origin.y + p.y, z: origin.z + p.z };
  };
  const entry = (id: number, spread: number): RadarInput['players'][number] => ({
    color: colour32(),
    id,
    isNpc: false,
    name: `Player_${id}`,
    ping: 40,
    score: 0,
    position: around(spread),
  });
  const players = Array.from({ length: Math.floor(next() * 20) }, (_, i) => entry(i, 400));
  const markers = Array.from({ length: Math.floor(next() * 8) }, (_, i) => entry(100 + i, 9000));
  const mapIcons = new Map<number, never>();
  for (let i = 0; i < Math.floor(next() * 8); i++) {
    mapIcons.set(next() < 0.1 ? pick([-1, 0.5, 70000]) : Math.floor(next() * 99), {
      Col: rgbaColour(),
      Pos: around(600),
      Style: Math.floor(next() * 6),
      Type: Math.floor(next() * 64),
    } as never);
  }
  const gangZones = new Map<number, never>();
  for (let i = 0; i < Math.floor(next() * 5); i++) {
    const min = around(500);
    gangZones.set(i, {
      Col: rgbaColour(),
      FlashColor: next() < 0.5 ? null : rgbaColour(),
      ID: i,
      Max: { x: min.x + next() * 300, y: min.y + next() * 300 },
      Min: { x: min.x, y: min.y },
    } as never);
  }
  const vehicle =
    next() < 0.5
      ? null
      : { altitude: next() < 0.1 ? NaN : next() * 400, plane: next() < 0.3, speed: next() < 0.1 ? NaN : next() * 1.2 };
  const input: RadarInput = {
    cameraHeadingRadians: next() < 0.1 ? pick([undefined, NaN, Infinity]) : (next() - 0.5) * 12.6,
    checkpoint: next() < 0.5 ? null : ({ position: around(500), size: 4 } as never),
    connection: next() < 0.05 ? 'closed' : 'online',
    gangZones,
    headingRadians: (next() - 0.5) * 6.3,
    interior: next() < 0.15 ? 5 : 0,
    mapIcons,
    markers: next() < 0.1 ? undefined : markers,
    origin: next() < 0.03 ? { x: NaN, y: origin.y, z: origin.z } : origin,
    players,
    raceCheckpoint: next() < 0.5 ? null : ({ nextPosition: around(100), position: around(500), size: 3, type: 0 } as never),
    selecting: next() < 0.05,
    streamedPlayersGlobal: pick([true, false, undefined]),
    vehicle,
  };

  return { input, modes: { flyCamera: next() < 0.03, mapViewer: next() < 0.03 } };
}

describe('radarFrame allocation pass', () => {
  describe('negative cases', () => {
    it('keeps non-finite blips, out-of-world markers and culled streamed players out, exactly like the reference', () => {
      const next = random(7);
      let dropped = 0;
      for (let i = 0; i < 300; i++) {
        const { input, modes } = randomInput(next);
        const frame = radarFrame(input, modes, 1000);
        dropped += input.players.length + (input.markers?.length ?? 0) - frame.blips.filter((b) => b.kind === 'player').length;
        expect(frame).toEqual(referenceRadarFrame(input, modes, 1000));
      }
      expect(dropped).toBeGreaterThan(0); // the generator really exercised the drop paths
    });

    it('rgba colours with non-byte parts are formatted verbatim, never aliased through the byte-keyed cache', () => {
      const input = {
        checkpoint: null,
        connection: 'online',
        gangZones: new Map(),
        headingRadians: 0,
        interior: 0,
        mapIcons: new Map([
          [1, { Col: { a: 255, b: 0, g: 0, r: 12.5 }, Pos: { x: 1, y: 1, z: 0 }, Style: 0, Type: 1 }],
          [2, { Col: { a: 255, b: 0, g: 0, r: 12 }, Pos: { x: 2, y: 2, z: 0 }, Style: 0, Type: 1 }],
          [3, { Col: { a: 255, b: 0, g: 0, r: 268 }, Pos: { x: 3, y: 3, z: 0 }, Style: 0, Type: 1 }],
          [4, { Col: { a: 255, b: 0, g: 0, r: 12 }, Pos: { x: 4, y: 4, z: 0 }, Style: 0, Type: 1 }],
        ]),
        origin: { x: 0, y: 0, z: 0 },
        players: [],
        raceCheckpoint: null,
        selecting: false,
      } as unknown as RadarInput;
      const colours = radarFrame(input, { flyCamera: false, mapViewer: false }, 0).blips.map((blip) => blip.color);
      expect(colours).toEqual([
        'rgba(12.5,0,0,1)',
        'rgba(12,0,0,1)',
        'rgba(268,0,0,1)',
        'rgba(12,0,0,1)',
      ]);
    });

    it('projectInto reproduces projectRadarPoint on non-finite input and range <= 0 (zeros, not NaN)', () => {
      const out: ProjectedPoint = { clamped: true, distance: 9, x: 9, y: 9 };
      for (const [x, y, ox, oy, heading, range] of [
        [NaN, 0, 0, 0, 0, 180],
        [0, 0, Infinity, 0, 0, 180],
        [0, 0, 0, 0, NaN, 180],
        [5, 5, 0, 0, 0, 0],
        [5, 5, 0, 0, 0, -3],
        [5, 5, 0, 0, 0, NaN],
      ] as const) {
        projectInto(out, x, y, { x: ox, y: oy, z: 0 }, heading, range, true);
        expect(out).toEqual({ ...projectRadarPoint({ x, y }, { x: ox, y: oy }, heading, range) });
      }
    });
  });

  describe('positive cases', () => {
    it('produces deeply equal frames to the reference for 3000 seeded random inputs (players, markers, icons, zones, vehicle zoom)', () => {
      const next = random(0xc0ffee);
      for (let i = 0; i < 3000; i++) {
        const { input, modes } = randomInput(next);
        const now = Math.floor(next() * 5000);
        expect(radarFrame(input, modes, now)).toEqual(referenceRadarFrame(input, modes, now));
      }
    });

    it('is stable when the caches fill and clear: 5000 distinct ids and colours still match the reference', () => {
      const players = Array.from({ length: 1500 }, (_, i) => ({
        color: (i * 2654435761) >>> 0 | 0xff,
        id: i,
        isNpc: false,
        name: `P${i}`,
        position: { x: i % 90, y: (i * 7) % 90, z: 0 },
        ping: 1,
        score: 1,
      }));
      const mapIcons = new Map(
        Array.from({ length: 1500 }, (_, i) => [i, { Col: { a: i % 256, b: i % 251, g: i % 241, r: i % 239 }, Pos: { x: i % 80, y: i % 70, z: 0 }, Style: 0, Type: 1 }] as const),
      );
      const input = { checkpoint: null, connection: 'online', gangZones: new Map(), headingRadians: 0, interior: 0, mapIcons, origin: { x: 0, y: 0, z: 0 }, players, raceCheckpoint: null, selecting: false } as unknown as RadarInput;
      const modes = { flyCamera: false, mapViewer: false };
      for (let round = 0; round < 3; round++) {
        expect(radarFrame(input, modes, 0)).toEqual(referenceRadarFrame(input, modes, 0));
      }
    });

    it('projectInto equals projectRadarPoint bit for bit over 20000 random points, clamped and unclamped', () => {
      const next = random(99);
      const out: ProjectedPoint = { clamped: false, distance: 0, x: 0, y: 0 };
      for (let i = 0; i < 20_000; i++) {
        const origin = { x: (next() - 0.5) * 6000, y: (next() - 0.5) * 6000, z: 0 };
        const point = { x: origin.x + (next() - 0.5) * 900, y: origin.y + (next() - 0.5) * 900 };
        const heading = (next() - 0.5) * 12.6;
        const range = 180 + next() * 170;
        const clamp = next() < 0.5;
        projectInto(out, point.x, point.y, origin, heading, range, clamp);
        expect({ ...out }).toEqual({ ...projectRadarPoint(point, origin, heading, range, clamp) });
      }
    });

    // The BOUND is a ratio of sampled allocation bytes, which does not depend on machine load; only the probe's own
    // runtime (thousands of iterations under the sampling profiler, then walking the sampled profile) stretches under
    // full-suite parallelism. So the counts stay bounded (2000 iterations still give the sampler ~120k samples on the
    // new code and ~350k on the reference at the 128 B mean interval — the bound below has an order-of-magnitude
    // margin) and the test carries an explicit timeout that holds when the suite runs many workers in parallel.
    it(
      'allocates well under the reference per poll: 15 players + 6 icons + 2 checkpoints',
      () => {
        const players = Array.from({ length: 15 }, (_, i) => ({
          color: 0xff0000ff,
          id: i,
          isNpc: false,
          name: `Player_${i}`,
          position: { x: i * 10, y: i * 5, z: 1 },
          ping: 1,
          score: 1,
        }));
        const mapIcons = new Map(
          Array.from({ length: 6 }, (_, i) => [i, { Col: { a: 255, b: 0, g: 0, r: 255 }, Pos: { x: i * 30, y: 0, z: 0 }, Style: 0, Type: 30 }] as const),
        );
        const input = {
          checkpoint: { position: { x: 10, y: 20, z: 0 }, size: 4 },
          connection: 'online',
          gangZones: new Map(),
          headingRadians: 0,
          interior: 0,
          mapIcons,
          origin: { x: 1, y: 2, z: 3 },
          players,
          raceCheckpoint: null,
          selecting: false,
        } as unknown as RadarInput;
        const modes = { flyCamera: false, mapViewer: false };
        let sink = 0;
        const now = bytesPerCall(() => {
          sink += radarFrame(input, modes, 0).blips.length;
        }, 2_000);
        const before = bytesPerCall(() => {
          sink += referenceRadarFrame(input, modes, 0).blips.length;
        }, 2_000);
        expect(sink).toBeGreaterThan(0);
        expect(now).toBeGreaterThan(0); // the probe really measured: a frame allocates its frame object and blips
        expect(now).toBeLessThan(before * 0.6); // measured 7.9 KB vs 22.4 KB (Node 26)
      },
      30_000,
    );
  });
});
