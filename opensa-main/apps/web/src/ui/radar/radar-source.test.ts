import type { BoardEntry, LocalPlayerState } from '@samp-web/client/samp-session.js';

import { Group } from 'three';
import { describe, expect, it } from 'vitest';

import type { RadarVehicle } from './radar-range';

import { createRadarSource } from './radar-source';
import { radarFrame } from './radar-state';

type MarkerPool = ReadonlyMap<number, { x: number; y: number; z: number }>;

const LOCAL_ID = 2;

function setup(
  options: {
    entityPosition?: { x: number; y: number; z: number };
    heading?: () => number;
    localId?: null | number;
    markers?: () => MarkerPool;
    mode?: null | number;
    vehicle?: () => null | RadarVehicle;
  } = {},
): {
  board: BoardEntry[];
  entity: { wrapper: Group };
  source: ReturnType<typeof createRadarSource>;
} {
  const board: BoardEntry[] = [
    { color: 0xffffffff, id: LOCAL_ID, isNpc: false, name: 'Me' },
    { color: 0x33aa55ff, id: 3, isNpc: false, name: 'NativeWalker' },
    { color: 0xff0000ff, id: 4, isNpc: false, name: 'NotStreamed' },
  ];
  const wrapper = new Group();
  const at = options.entityPosition ?? { x: -280, y: 2167, z: 107 };
  wrapper.position.set(at.x, at.y, at.z);
  const entity = { wrapper };
  const local: LocalPlayerState = { armour: 0, health: 100, position: { x: -279, y: 2167, z: 112 } };
  const source = createRadarSource({
    connection: {
      checkpointOf: () => null,
      gangZonesOf: () => new Map(),
      interior: () => 0,
      isSelectingClass: () => false,
      localPlayerId: () => (options.localId === undefined ? LOCAL_ID : options.localId),
      mapIconsOf: () => new Map(),
      playerMarkerMode: () => (options.mode === undefined ? 1 : options.mode),
      playerMarkersOf: options.markers ?? ((): MarkerPool => new Map()),
      raceCheckpointOf: () => null,
      status: () => ({ connection: 'online', detail: '', players: 2, session: 'spawned' }),
    },
    localHeading: options.heading,
    localState: () => local,
    localVehicle: options.vehicle,
    playerEntityOf: (id) => (id === 3 ? entity : null),
    players: () => board,
  });

  return { board, entity, source };
}

describe('native MpWorld radar source', () => {
  describe('negative cases', () => {
    it('omits known players without a rendered MpWorld entity', () => {
      expect(
        setup()
          .source.read()
          .players.map((row) => row.name),
      ).toEqual(['NativeWalker']);
    });

    it('draws nothing for any player when the server marker mode is 0 (off), even with markers in the pool', () => {
      const input = setup({ markers: () => new Map([[4, { x: 50, y: 60, z: 7 }]]), mode: 0 }).source.read();
      expect(input.players).toEqual([]);
      expect(input.markers).toEqual([]);
    });

    it('keeps streamed players but drops packet-208 markers in streamed mode 2', () => {
      const input = setup({ markers: () => new Map([[4, { x: 50, y: 60, z: 7 }]]), mode: 2 }).source.read();
      expect(input.players.map((row) => row.name)).toEqual(['NativeWalker']);
      expect(input.markers).toEqual([]);
    });

    it('treats an unknown marker mode as streamed-only and a not yet known mode as no global markers', () => {
      const pool = (): MarkerPool => new Map([[4, { x: 50, y: 60, z: 7 }]]);
      expect(setup({ markers: pool, mode: 7 }).source.read().markers).toEqual([]);
      expect(setup({ markers: pool, mode: null }).source.read().markers).toEqual([]);
      expect(setup({ markers: pool, mode: null }).source.read().players).toHaveLength(1);
    });

    it('does not draw a streamed player 190 m away in streamed mode 2 or an unknown/not yet known mode', () => {
      const far = { x: -279 + 190, y: 2167, z: 112 };
      for (const mode of [2, 7, null]) {
        const input = setup({ entityPosition: far, mode }).source.read();
        expect(input.streamedPlayersGlobal).toBe(false);
        expect(radarFrame(input, { flyCamera: false, mapViewer: false }, 0).blips).toEqual([]);
      }
    });

    it('draws no streamed player 190 m away when the marker mode is 0 (off)', () => {
      const input = setup({ entityPosition: { x: -279 + 190, y: 2167, z: 112 }, mode: 0 }).source.read();
      expect(radarFrame(input, { flyCamera: false, mapViewer: false }, 0).blips).toEqual([]);
    });

    it('reports no markers when the pool is empty', () => {
      expect(setup().source.read().markers).toEqual([]);
    });

    it('never marks our own id, even if the pool lists it', () => {
      const markers = setup({ markers: () => new Map([[LOCAL_ID, { x: 1, y: 2, z: 3 }]]) }).source.read().markers;
      expect(markers).toEqual([]);
    });

    it('ignores a marker for a player id already covered by a rendered entity (no duplicate blip)', () => {
      const markers = setup({ markers: () => new Map([[3, { x: 1, y: 2, z: 3 }]]) }).source.read().markers;
      expect(markers).toEqual([]);
    });

    it('drops a marker once the pool removes it on a later read (stale marker)', () => {
      const pool = new Map([[4, { x: 50, y: 60, z: 7 }]]);
      const { source } = setup({ markers: () => pool });
      expect(source.read().markers).toHaveLength(1);
      pool.delete(4);
      expect(source.read().markers).toEqual([]);
    });

    it('drops the marker of a player that left the board (disconnected) even if the pool still lists it', () => {
      const { board, source } = setup({ markers: () => new Map([[4, { x: 1, y: 2, z: 3 }]]) });
      expect(source.read().markers).toHaveLength(1);
      board.pop();
      expect(source.read().markers).toEqual([]);
    });

    it('ignores a marker keyed to an id that was never on the board', () => {
      const markers = setup({ markers: () => new Map([[99, { x: 1, y: 2, z: 3 }]]) }).source.read().markers;
      expect(markers).toEqual([]);
    });

    it('does not throw before the welcome burst (no local id yet)', () => {
      const { source } = setup({ localId: null, markers: () => new Map([[4, { x: 5, y: 6, z: 7 }]]) });
      expect(source.read().markers).toHaveLength(1);
    });
  });

  describe('positive cases', () => {
    it('exposes a marker position and the board colour for a known player id with no rendered entity', () => {
      const markers = setup({ markers: () => new Map([[4, { x: 50, y: 60, z: 7 }]]) }).source.read().markers;
      expect(markers).toEqual([
        { color: 0xff0000ff, id: 4, isNpc: false, name: 'NotStreamed', position: { x: 50, y: 60, z: 7 } },
      ]);
    });

    it('draws a streamed player 190 m away on the rim in global mode 1, once, even with a stale packet-208 marker', () => {
      const { source } = setup({
        entityPosition: { x: -279 + 190, y: 2167, z: 112 },
        markers: () => new Map([[3, { x: -279 + 195, y: 2167, z: 112 }]]),
      });
      const input = source.read();
      expect(input.streamedPlayersGlobal).toBe(true);
      expect(input.markers).toEqual([]);
      const blips = radarFrame(input, { flyCamera: false, mapViewer: false }, 0).blips;
      expect(blips).toHaveLength(1);
      expect(blips[0]).toMatchObject({ clamped: true, key: 'player:3', name: 'NativeWalker' });
    });

    it('follows a SetPlayerColor change on the board between reads', () => {
      const pool = new Map([[4, { x: 50, y: 60, z: 7 }]]);
      const { board, source } = setup({ markers: () => pool });
      expect(source.read().markers?.[0].color).toBe(0xff0000ff);
      board[2] = { ...board[2], color: 0x00ff00ff };
      expect(source.read().markers?.[0].color).toBe(0x00ff00ff);
    });

    it('keeps native GTA coordinates and renders a nearby named and coloured blip despite altitude difference', () => {
      const { source } = setup();
      const input = source.read();
      expect(input.players[0].position).toEqual({ x: -280, y: 2167, z: 107 });
      const frame = radarFrame(input, { flyCamera: false, mapViewer: false }, 0);
      expect(frame.blips).toHaveLength(1);
      expect(frame.blips[0]).toMatchObject({
        clamped: false,
        color: '#33aa55',
        elevation: 'below',
        kind: 'player',
        name: 'NativeWalker',
        y: -0,
      });
      expect(frame.blips[0].x).toBeCloseTo(-1 / 180);
    });

    it('reads current renderer movement without retaining an earlier pose', () => {
      const { entity, source } = setup();
      const before = source.read();
      entity.wrapper.position.set(-260, 2180, 108);
      expect(source.read().players[0].position).toEqual({ x: -260, y: 2180, z: 108 });
      expect(before.players[0].position).toEqual({ x: -280, y: 2167, z: 107 });
    });
  });
});

describe('radar source vehicle zoom and heading', () => {
  describe('negative cases', () => {
    it('is on foot (no vehicle) and has no live heading when the host supplies neither', () => {
      const { source } = setup();
      expect(source.read().vehicle).toBeNull();
      expect(typeof source.heading).toBe('undefined');
    });

    it('is on foot when the host reports no vehicle, and the frame keeps the 180 m range', () => {
      const input = setup({ vehicle: () => null }).source.read();
      expect(input.vehicle).toBeNull();
      expect(radarFrame(input, { flyCamera: false, mapViewer: false }, 0).range).toBe(180);
    });
  });

  describe('positive cases', () => {
    it('hands the driven vehicle to the frame, which zooms out with its speed', () => {
      const input = setup({ vehicle: () => ({ altitude: 10, plane: false, speed: 0.6 }) }).source.read();
      expect(input.vehicle).toEqual({ altitude: 10, plane: false, speed: 0.6 });
      expect(radarFrame(input, { flyCamera: false, mapViewer: false }, 0).range).toBeCloseTo(265, 6);
    });

    it('exposes the live heading closure untouched, so the view can read it every frame', () => {
      let heading = 0.5;
      const { source } = setup({ heading: () => heading });
      expect(source.heading?.()).toBe(0.5);
      heading = 1.25;
      expect(source.heading?.()).toBe(1.25);
    });
  });
});
