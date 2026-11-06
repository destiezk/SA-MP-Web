import { describe, expect, it } from 'vitest';

import { radarFrame, type RadarInput } from './radar-state';

const modes = { flyCamera: false, mapViewer: false };
function input(): RadarInput {
  return {
    checkpoint: { position: { x: 10, y: 20, z: 0 }, size: 4 },
    connection: 'online',
    gangZones: new Map([
      [
        1,
        {
          Col: { a: 128, b: 0, g: 0, r: 255 },
          FlashColor: { a: 128, b: 255, g: 0, r: 0 },
          ID: 1,
          Max: { x: 20, y: 20 },
          Min: { x: -20, y: -20 },
        },
      ],
    ]),
    headingRadians: 0,
    interior: 0,
    mapIcons: new Map(),
    origin: { x: 0, y: 0, z: 0 },
    players: [{ color: 0x00ff00ff, id: 3, isNpc: false, name: 'Walker', position: { x: 90, y: 90, z: 3 } }],
    raceCheckpoint: { nextPosition: { x: 100, y: 100, z: 0 }, position: { x: -20, y: 0, z: 0 }, size: 3, type: 0 },
    selecting: false,
  };
}

describe('radarFrame', () => {
  describe('negative cases', () => {
    it('drops every multiplayer marker when disconnected even before tracked pools clear', () => {
      const state = input();
      expect(radarFrame(state, modes, 0).blips).toHaveLength(3);
      const offline = radarFrame({ ...state, connection: 'closed' }, modes, 0);
      expect(offline).toMatchObject({ blips: [], gangZones: [], reason: 'offline', visible: false });
    });

    it.each([
      [{ flyCamera: true, mapViewer: false }, false, 'fly-camera'],
      [{ flyCamera: false, mapViewer: true }, false, 'map-viewer'],
      [modes, true, 'class-selection'],
    ] as const)('hides for camera modes and class selection', (visibility, selecting, reason) => {
      expect(radarFrame({ ...input(), selecting }, visibility, 0)).toMatchObject({ blips: [], reason, visible: false });
    });

    it('rejects non-finite and out-of-range player poses', () => {
      const state = input();
      state.players = state.players.map((player) => ({ ...player, position: { x: 181, y: 0, z: 0 } }));
      expect(radarFrame(state, modes, 0).blips.some((blip) => blip.kind === 'player')).toBe(false);
      state.players = state.players.map((player) => ({ ...player, position: { x: NaN, y: 0, z: 0 } }));
      expect(radarFrame(state, modes, 0).blips.some((blip) => blip.kind === 'player')).toBe(false);
    });

    it('culls a streamed player in the 180 m band when streamed players are not global (mode 2 / default)', () => {
      const state = input();
      state.players = state.players.map((player) => ({ ...player, position: { x: 190, y: 0, z: 0 } }));
      expect(radarFrame(state, modes, 0).blips.some((blip) => blip.kind === 'player')).toBe(false);
      expect(
        radarFrame({ ...state, streamedPlayersGlobal: false }, modes, 0).blips.some((blip) => blip.kind === 'player'),
      ).toBe(false);
    });

    it('still drops a non-finite streamed player when streamed players are global', () => {
      const state = { ...input(), streamedPlayersGlobal: true };
      state.players = state.players.map((player) => ({ ...player, position: { x: NaN, y: 0, z: 0 } }));
      expect(radarFrame(state, modes, 0).blips.some((blip) => blip.kind === 'player')).toBe(false);
    });

    it('hides a streamed player and a packet-208 marker whose colour alpha is 0 (SetPlayerColor 0xRRGGBB00)', () => {
      const state = {
        ...input(),
        markers: [{ color: 0x0000ff00, id: 7, isNpc: false, name: 'Ghost', position: { x: 50, y: 0, z: 0 } }],
        streamedPlayersGlobal: true,
      };
      state.players = state.players.map((player) => ({ ...player, color: 0x00ff0000 }));
      expect(radarFrame(state, modes, 0).blips.some((blip) => blip.kind === 'player')).toBe(false);
      state.players = state.players.map((player) => ({ ...player, position: { x: 190, y: 0, z: 0 } }));
      expect(radarFrame(state, modes, 0).blips.some((blip) => blip.kind === 'player')).toBe(false);
    });

    it('keeps interiors free of outdoor territory overlays', () => {
      expect(radarFrame({ ...input(), interior: 5 }, modes, 0)).toMatchObject({
        gangZones: [],
        interior: 5,
        visible: true,
      });
    });

    it('draws nothing for a packet-208 marker with a non-finite position', () => {
      const state = {
        ...input(),
        markers: [{ color: 0x0000ffff, id: 7, isNpc: false, name: 'Far', position: { x: NaN, y: 0, z: 0 } }],
      };
      expect(radarFrame(state, modes, 0).blips.find((blip) => blip.key === 'player:7')).toBeUndefined();
    });

    it('omits marker blips when `markers` is absent, same as before packet 208 was wired', () => {
      expect(radarFrame(input(), modes, 0).blips.filter((blip) => blip.kind === 'player')).toHaveLength(1);
    });

    it('draws nothing for a packet-208 marker far outside the map (bogus or scripted position)', () => {
      const state = {
        ...input(),
        markers: [{ color: 0x0000ffff, id: 7, isNpc: false, name: 'Void', position: { x: 0, y: -20000, z: 0 } }],
      };
      expect(radarFrame(state, modes, 0).blips.find((blip) => blip.key === 'player:7')).toBeUndefined();
      state.markers[0].position = { x: Infinity, y: 0, z: 0 };
      expect(radarFrame(state, modes, 0).blips.find((blip) => blip.key === 'player:7')).toBeUndefined();
    });

    it('falls back to a north-up radar for a non-finite camera heading', () => {
      const frame = radarFrame({ ...input(), cameraHeadingRadians: NaN }, modes, 0);
      expect(frame.cameraHeadingRadians).toBe(0);
      expect(frame.blips.find((blip) => blip.kind === 'player')).toMatchObject({ x: 0.5, y: -0.5 });
    });
  });

  describe('positive cases', () => {
    it('puts a named green north-east walker above and right of the local player regardless of heading', () => {
      const state = input();
      const frame = radarFrame({ ...state, headingRadians: Math.PI }, modes, 0);
      expect(frame.blips.find((blip) => blip.kind === 'player')).toMatchObject({
        color: '#00ff00',
        name: 'Walker',
        x: 0.5,
        y: -0.5,
      });
    });

    it('clamps global map icons and culls local icons, then reflects RPC removal without retained blips', () => {
      const state = input();
      const icon = {
        Col: { a: 255, b: 255, g: 0, r: 255 },
        IconID: 2,
        Pos: { x: 1000, y: 0, z: 0 },
        Style: 0,
        Type: 30,
      };
      state.mapIcons = new Map([
        [2, icon],
        [3, { ...icon, IconID: 3, Style: 1 }],
      ]);
      const icons = radarFrame(state, modes, 0).blips.filter((blip) => blip.kind === 'icon');
      expect(icons).toHaveLength(1);
      expect(icons[0]).toMatchObject({ clamped: true, key: 'icon:3', sprite: 30, y: -0 });
      expect(icons[0].x).toBeCloseTo(1);
      state.mapIcons = new Map();
      state.checkpoint = null;
      state.raceCheckpoint = null;
      state.players = [];
      expect(radarFrame(state, modes, 0).blips).toEqual([]);
    });

    it('distinguishes both checkpoint kinds and flashes gang zone colours on the shared half-second cadence', () => {
      const state = input();
      expect(radarFrame(state, modes, 0).blips.map((blip) => blip.kind)).toEqual(['player', 'checkpoint', 'race']);
      expect(radarFrame(state, modes, 0).gangZones[0].color).toBe('rgba(255,0,0,0.5019607843137255)');
      expect(radarFrame(state, modes, 500).gangZones[0].color).toBe('rgba(0,0,255,0.5019607843137255)');
    });

    it('keeps a packet-208 marker visible and clamped to the radar edge far beyond the streamed range', () => {
      const state = {
        ...input(),
        markers: [{ color: 0x0000ffff, id: 7, isNpc: false, name: 'FarAway', position: { x: 5000, y: 0, z: 0 } }],
      };
      const blip = radarFrame(state, modes, 0).blips.find((b) => b.key === 'player:7');
      expect(blip).toMatchObject({ clamped: true, color: '#0000ff', kind: 'player', name: 'FarAway' });
    });

    it('keeps a streamed player in the 180 m band to the stream radius on the rim when streamed players are global (mode 1)', () => {
      const state = { ...input(), streamedPlayersGlobal: true };
      state.players = state.players.map((player) => ({ ...player, position: { x: 190, y: 0, z: 0 } }));
      const blips = radarFrame(state, modes, 0).blips.filter((blip) => blip.kind === 'player');
      expect(blips).toHaveLength(1);
      expect(blips[0]).toMatchObject({ clamped: true, key: 'player:3', name: 'Walker' });
      expect(blips[0].x).toBeCloseTo(1);
    });

    it('draws a global-mode streamed player inside the range unclamped, at its own position', () => {
      const state = { ...input(), streamedPlayersGlobal: true };
      expect(radarFrame(state, modes, 0).blips.find((blip) => blip.kind === 'player')).toMatchObject({
        clamped: false,
        x: 0.5,
        y: -0.5,
      });
    });

    it('draws a player whose colour alpha is the faintest non-zero value and one with an unknown colour', () => {
      const state = input();
      state.players = [
        { ...state.players[0], color: 0x00ff0001 },
        { ...state.players[0], color: undefined, id: 4 },
      ];
      expect(radarFrame(state, modes, 0).blips.filter((blip) => blip.kind === 'player')).toHaveLength(2);
    });

    it('shows both a streamed player and a distinct marker player side by side', () => {
      const state = {
        ...input(),
        markers: [{ color: 0x0000ffff, id: 7, isNpc: false, name: 'FarAway', position: { x: 10, y: 10, z: 0 } }],
      };
      const playerKeys = radarFrame(state, modes, 0)
        .blips.filter((blip) => blip.kind === 'player')
        .map((blip) => blip.key);
      expect(playerKeys).toEqual(['player:3', 'player:7']);
    });

    it.each([
      [3, 'above'],
      [2, 'level'],
      [0, 'level'],
      [-4, 'level'],
      [-4.5, 'below'],
    ] as const)('classes a blip %d m from the local player as %s (Radar.cpp height rule)', (z, elevation) => {
      const state = { ...input(), players: [{ ...input().players[0], position: { x: 10, y: 10, z } }] };
      expect(radarFrame(state, modes, 0).blips.find((blip) => blip.kind === 'player')?.elevation).toBe(elevation);
    });

    it('rotates the radar so the camera forward is up: facing east puts a north blip on the left and the N marker on the left rim', () => {
      const state = {
        ...input(),
        cameraHeadingRadians: -Math.PI / 2,
        players: [{ ...input().players[0], position: { x: 0, y: 90, z: 0 } }],
      };
      const frame = radarFrame(state, modes, 0);
      const walker = frame.blips.find((blip) => blip.kind === 'player');
      expect(walker?.x).toBeCloseTo(-0.5);
      expect(walker?.y).toBeCloseTo(0);
      expect(frame.north.x).toBeCloseTo(-1);
      expect(frame.north.y).toBeCloseTo(0);
      expect(frame.cameraHeadingRadians).toBe(-Math.PI / 2);
    });

    it('puts the N marker on the top rim for a north-up radar', () => {
      const frame = radarFrame(input(), modes, 0);
      expect(frame.north.x).toBeCloseTo(0);
      expect(frame.north.y).toBeCloseTo(-1);
    });
  });
});

describe('radarFrame vehicle speed zoom', () => {
  const walker = (x: number): RadarInput['players'] => [
    { color: 0x00ff00ff, id: 3, isNpc: false, name: 'Walker', position: { x, y: 0, z: 0 } },
  ];

  describe('negative cases', () => {
    it('keeps 180 m on foot and for a parked or slow vehicle', () => {
      expect(radarFrame(input(), modes, 0).range).toBe(180);
      expect(radarFrame({ ...input(), vehicle: null }, modes, 0).range).toBe(180);
      expect(radarFrame({ ...input(), vehicle: { altitude: 5, plane: false, speed: 0.1 } }, modes, 0).range).toBe(180);
    });

    it('still culls a streamed player beyond the current range when streamed players are not global', () => {
      const state = { ...input(), players: walker(200), vehicle: { altitude: 5, plane: false, speed: 0.3 } };
      expect(radarFrame(state, modes, 0).blips.some((blip) => blip.kind === 'player')).toBe(false);
    });

    it('does not project anything with a non-finite speed (falls back to 180 m)', () => {
      const frame = radarFrame({ ...input(), vehicle: { altitude: 5, plane: false, speed: NaN } }, modes, 0);
      expect(frame.range).toBe(180);
      expect(frame.blips.find((blip) => blip.kind === 'player')).toMatchObject({ x: 0.5, y: -0.5 });
    });
  });

  describe('positive cases', () => {
    it('zooms to 265 m at speed 0.6 and 350 m at 0.9 and above, and reports it on the frame', () => {
      const at = (speed: number): number =>
        radarFrame({ ...input(), vehicle: { altitude: 5, plane: false, speed } }, modes, 0).range;
      expect(at(0.6)).toBeCloseTo(265, 6);
      expect(at(0.9)).toBe(350);
      expect(at(3)).toBe(350);
    });

    it('draws a 200 m streamed player inside a zoomed-out radar at its scaled position, unclamped', () => {
      const state = { ...input(), players: walker(200), vehicle: { altitude: 5, plane: false, speed: 0.9 } };
      const blip = radarFrame(state, modes, 0).blips.find((b) => b.kind === 'player');
      expect(blip).toMatchObject({ clamped: false, x: 200 / 350 });
    });

    it('scales gang zones with the same range and keeps the north marker on the rim', () => {
      const zoomed = radarFrame(
        { ...input(), cameraHeadingRadians: Math.PI / 2, vehicle: { altitude: 5, plane: false, speed: 0.9 } },
        modes,
        0,
      );
      const foot = radarFrame(input(), modes, 0);
      expect(zoomed.gangZones[0].maxX).toBeCloseTo((foot.gangZones[0].maxX * 180) / 350, 9);
      expect(Math.hypot(zoomed.north.x, zoomed.north.y)).toBeCloseTo(1, 9);
      expect(zoomed.north.x).toBeCloseTo(1, 9); // the camera looks west, so north is on the right rim
    });

    it('uses the plane height branch for a plane (340 m low, 350 m above 180 m)', () => {
      const at = (altitude: number): number =>
        radarFrame({ ...input(), vehicle: { altitude, plane: true, speed: 0 } }, modes, 0).range;
      expect(at(10)).toBe(340);
      expect(at(500)).toBe(350);
    });
  });
});

describe('radarFrame marker world limit', () => {
  describe('negative cases', () => {
    it('drops a packet-208 marker just beyond +-6000 on either axis', () => {
      for (const position of [
        { x: 6000.01, y: 0, z: 0 },
        { x: 0, y: -6000.01, z: 0 },
      ]) {
        const state = { ...input(), markers: [{ color: 0x0000ffff, id: 7, isNpc: false, name: 'Edge', position }] };
        expect(radarFrame(state, modes, 0).blips.find((blip) => blip.key === 'player:7')).toBeUndefined();
      }
    });
  });

  describe('positive cases', () => {
    it('keeps a packet-208 marker exactly on the +-6000 limit', () => {
      for (const position of [
        { x: 6000, y: 0, z: 0 },
        { x: 0, y: -6000, z: 0 },
      ]) {
        const state = { ...input(), markers: [{ color: 0x0000ffff, id: 7, isNpc: false, name: 'Edge', position }] };
        expect(radarFrame(state, modes, 0).blips.find((blip) => blip.key === 'player:7')).toMatchObject({
          clamped: true,
        });
      }
    });
  });
});
