import type { BoardEntry, TrackedGangZone } from '@samp-web/client/samp-session.js';
import type { SetCheckpoint, SetPlayerMapIcon, SetRaceCheckpoint } from '@samp-web/netcode/index.js';

import { cssColor } from '@opensa/game/plugins/mp/scoreboard';
import { RADAR_WORLD_LIMIT } from '@opensa/game/radar/projection';

import { RADAR_MIN_RANGE, radarRangeOf, type RadarVehicle } from './radar-range';

/**
 * SA's walking radar covers 180 metres from its centre (CRadar::RADAR_MIN_RANGE, gta-reversed
 * Radar.cpp:92). In a vehicle the range zooms out up to 350 (see radar-range.ts); every frame
 * carries the range it was built with.
 */
export const RADAR_RANGE = RADAR_MIN_RANGE;

/**
 * CRadar::DrawCoordBlip height rule (Radar.cpp:1697-1708): a blip more than 2 m above the
 * local player draws as an up triangle, within -4..2 m as a square, lower as a down triangle.
 */
/**
 * Judgement: packet 208 carries i16 world coordinates, so a position far outside the 6000 m
 * square map (twice RADAR_WORLD_LIMIT) is a bogus/scripted value, not a player — draw nothing.
 */
export const MARKER_WORLD_LIMIT = RADAR_WORLD_LIMIT * 2;

export interface RadarBlip {
  clamped: boolean;
  color: string;
  elevation: RadarElevation;
  key: string;
  kind: 'checkpoint' | 'icon' | 'player' | 'race';
  name: string;
  sprite: null | number;
  x: number;
  y: number;
}

export type RadarElevation = 'above' | 'below' | 'level';
export interface RadarFrame {
  blips: RadarBlip[];
  /** Camera heading (radians CCW from north) the radar is rotated by; 0 = north-up. */
  cameraHeadingRadians: number;
  gangZones: { color: string; id: number; maxX: number; maxY: number; minX: number; minY: number }[];
  headingRadians: number;
  interior: number;
  /** Where the north (N) marker sits on the radar rim (radar space, Y down, unit circle). */
  north: { x: number; y: number };
  origin: RadarPosition;
  /** Metres from the centre to the rim for this frame (180 on foot, up to 350 in a vehicle). */
  range: number;
  reason: 'class-selection' | 'fly-camera' | 'map-viewer' | 'offline' | null;
  visible: boolean;
}
export interface RadarInput {
  /**
   * The game camera's heading (radians CCW from north). The native radar rotates so that
   * the camera's forward direction is up (CRadar::CalculateCachedSinCos); absent = north-up.
   */
  cameraHeadingRadians?: number;
  checkpoint: null | SetCheckpoint;
  connection: string;
  gangZones: ReadonlyMap<number, TrackedGangZone>;
  headingRadians: number;
  interior: number;
  mapIcons: ReadonlyMap<number, SetPlayerMapIcon>;
  /**
   * Packet 208 global player markers for players `players` could not resolve to a
   * streamed entity. Optional — absent (or omitted by a source) draws none, same as
   * before this existed. See `radarFrame`'s `global: true` marker loop.
   */
  markers?: readonly (BoardEntry & { position: RadarPosition })[];
  origin: RadarPosition;
  players: readonly (BoardEntry & { position: RadarPosition })[];
  raceCheckpoint: null | SetRaceCheckpoint;
  selecting: boolean;
  /**
   * Global marker mode (1): a streamed player beyond the 180 m radar range is still drawn,
   * clamped to the rim, like its packet-208 marker would be. Absent/false (mode 2) culls it.
   */
  streamedPlayersGlobal?: boolean;
  /** The local player's vehicle (null/absent = on foot): drives the native speed zoom (radar-range.ts). */
  vehicle?: null | RadarVehicle;
}
export interface RadarPosition {
  x: number;
  y: number;
  z: number;
}

/** Poll the live renderer pose and connection pools; no retained RPC state can survive a reconnect. */
export interface RadarSource {
  /**
   * The local player's heading (radians CCW from north) right now. Cheap and allocation-free, so the radar can
   * read it every animation frame while `read()` stays at the data poll rate; absent = the heading of the last read.
   */
  heading?(): number;
  read(): RadarInput;
}

export function radarFrame(
  input: RadarInput,
  modes: { flyCamera: boolean; mapViewer: boolean },
  now: number,
): RadarFrame {
  const reason = hiddenReason(input, modes);
  const cameraHeading = Number.isFinite(input.cameraHeadingRadians) ? (input.cameraHeadingRadians ?? 0) : 0;
  const range = radarRangeOf(input.vehicle);
  const { origin } = input;
  projectInto(projected, origin.x, origin.y + range * Math.SQRT2, origin, cameraHeading, range, true);
  const frame: RadarFrame = {
    blips: [],
    cameraHeadingRadians: cameraHeading,
    gangZones: [],
    headingRadians: input.headingRadians,
    interior: input.interior,
    north: { x: projected.x, y: -projected.y },
    origin: { ...origin },
    range,
    reason,
    visible: reason === null,
  };
  if (!frame.visible) return frame;
  const { blips } = frame;
  for (const player of input.players) {
    if (invisibleOnRadar(player.color)) continue;
    addBlip(
      blips,
      input,
      cameraHeading,
      range,
      player.position,
      specOf(
        cssColorOf(player.color),
        playerKeyOf(player.id),
        'player',
        player.name,
        null,
        input.streamedPlayersGlobal === true,
      ),
    );
  }
  // Packet 208 global markers (disjoint ids from `input.players` — see radar-source.ts):
  // `global: true` keeps them visible, clamped to the radar edge, beyond the 180 m
  // streamed-player cutoff above, matching the server's own reason for sending them
  // (player_pool.hpp:2137 only emits packet 208 while the marker mode is Global).
  for (const marker of input.markers ?? []) {
    if (Math.abs(marker.position.x) > MARKER_WORLD_LIMIT || Math.abs(marker.position.y) > MARKER_WORLD_LIMIT) continue;
    if (invisibleOnRadar(marker.color)) continue;
    addBlip(
      blips,
      input,
      cameraHeading,
      range,
      marker.position,
      specOf(cssColorOf(marker.color), playerKeyOf(marker.id), 'player', marker.name, null, true),
    );
  }
  // Style 0/2 are local; 1/3 remain visible on the radar edge (SA-MP MAPICON_* styles).
  for (const [id, icon] of input.mapIcons) {
    if (icon.Style > 3) continue;
    addBlip(
      blips,
      input,
      cameraHeading,
      range,
      icon.Pos,
      specOf(rgba(icon.Col), iconKeyOf(id), 'icon', iconNameOf(id), icon.Type, icon.Style === 1 || icon.Style === 3),
    );
  }
  if (input.checkpoint)
    addBlip(
      blips,
      input,
      cameraHeading,
      range,
      input.checkpoint.position,
      specOf('#ff3333', 'checkpoint', 'checkpoint', 'Checkpoint', null, true),
    );
  if (input.raceCheckpoint)
    addBlip(
      blips,
      input,
      cameraHeading,
      range,
      input.raceCheckpoint.position,
      specOf('#ff3333', 'race', 'race', 'Race checkpoint', null, true),
    );
  // Interiors use a neutral radar, never misleading outdoor tiles or territory overlays.
  if (input.interior !== 0) return frame;
  // Zones are projected unrotated (heading 0): drawRadar rotates them with the map tiles.
  for (const [id, zone] of input.gangZones) {
    const color = zone.FlashColor !== null && Math.floor(now / 500) % 2 === 1 ? zone.FlashColor : zone.Col;
    projectInto(projected, zone.Min.x, zone.Min.y, origin, 0, range, false);
    const minX = projected.x;
    const minY = projected.y;
    projectInto(projected, zone.Max.x, zone.Max.y, origin, 0, range, false);
    frame.gangZones.push({ color: rgba(color), id, maxX: projected.x, maxY: -minY, minX, minY: -projected.y });
  }

  return frame;
}

/**
 * Projects `(x, y)` like `projectRadarPoint` (same arithmetic, so the same bits) into the caller's scratch point instead of a
 * fresh object plus a six-element array per call; `radar-state-alloc.test.ts` pins the equality.
 */
export function projectInto(
  out: ProjectedPoint,
  x: number,
  y: number,
  origin: RadarPosition,
  headingRadians: number,
  range: number,
  clamp: boolean,
): void {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(origin.x) ||
    !Number.isFinite(origin.y) ||
    !Number.isFinite(headingRadians) ||
    !Number.isFinite(range) ||
    range <= 0
  ) {
    out.clamped = false;
    out.distance = 0;
    out.x = 0;
    out.y = 0;

    return;
  }
  const dx = (x - origin.x) / range;
  const dy = (y - origin.y) / range;
  const distance = Math.hypot(dx, dy);
  const scale = clamp && distance > 1 ? 1 / distance : 1;
  const cos = Math.cos(headingRadians);
  const sin = Math.sin(headingRadians);
  out.clamped = clamp && distance > 1;
  out.distance = distance;
  out.x = (cos * dx + sin * dy) * scale;
  out.y = (-sin * dx + cos * dy) * scale;
}

/** The scratch result of {@link projectInto}; `radarFrame` is synchronous and never re-entered. */
export interface ProjectedPoint {
  clamped: boolean;
  distance: number;
  x: number;
  y: number;
}
const projected: ProjectedPoint = { clamped: false, distance: 0, x: 0, y: 0 };

/** One blip's identity (everything but where it is) as `addBlip` takes it; `streamed` false = culled beyond the radar range. */
interface BlipSpec {
  color: string;
  key: string;
  kind: RadarBlip['kind'];
  name: string;
  sprite: null | number;
  streamed: boolean;
}
const spec: BlipSpec = { color: '', key: '', kind: 'player', name: '', sprite: null, streamed: true };

/** Fills the shared scratch spec (read at once by `addBlip`, never kept). */
function specOf(
  color: string,
  key: string,
  kind: RadarBlip['kind'],
  name: string,
  sprite: null | number,
  streamed: boolean,
): BlipSpec {
  spec.color = color;
  spec.key = key;
  spec.kind = kind;
  spec.name = name;
  spec.sprite = sprite;
  spec.streamed = streamed;

  return spec;
}

function addBlip(
  blips: RadarBlip[],
  input: RadarInput,
  cameraHeading: number,
  range: number,
  position: RadarPosition,
  spec: BlipSpec,
): void {
  if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) return;
  projectInto(projected, position.x, position.y, input.origin, cameraHeading, range, true);
  if (!spec.streamed && projected.distance > 1) return;
  blips.push({
    color: spec.color,
    key: spec.key,
    kind: spec.kind,
    name: spec.name,
    sprite: spec.sprite,
    clamped: projected.clamped,
    elevation: elevationOf(position.z - input.origin.z),
    x: projected.x,
    y: -projected.y,
  });
}

function elevationOf(zDifference: number): RadarElevation {
  if (zDifference > 2) return 'above';

  return zDifference >= -4 ? 'level' : 'below';
}

function hiddenReason(input: RadarInput, modes: { flyCamera: boolean; mapViewer: boolean }): RadarFrame['reason'] {
  if (modes.mapViewer) return 'map-viewer';
  if (modes.flyCamera) return 'fly-camera';
  if (input.connection !== 'online') return 'offline';

  return input.selecting ? 'class-selection' : null;
}

/**
 * SetPlayerColor with alpha 0 (0xRRGGBB00) is the SA-MP "invisible on the radar" idiom: the server
 * only streams a packet-208 marker while `colour.a > 0` (open.mp core.hpp:1893). Verified for the
 * server side only; applying it to streamed blips is an inference (no client source in the repo).
 * An unknown colour (undefined) stays visible.
 */
function invisibleOnRadar(color: number | undefined): boolean {
  return color !== undefined && (color & 0xff) === 0;
}

/** The caches below turn per-poll string building into a map lookup; they are bounded (cleared when full). */
const CACHE_LIMIT = 512;
const cssColours = new Map<number | undefined, string>();
const rgbaColours = new Map<number, string>();
const playerKeys = new Map<number, string>();
const iconKeys = new Map<number, string>();
const iconNames = new Map<number, string>();

function cached<Key>(cache: Map<Key, string>, key: Key, make: (key: Key) => string): string {
  let text = cache.get(key);
  if (text === undefined) {
    if (cache.size >= CACHE_LIMIT) cache.clear();
    text = make(key);
    cache.set(key, text);
  }

  return text;
}

function cssColorOf(color: number | undefined): string {
  return cached(cssColours, color, cssColor);
}

function iconKeyOf(id: number): string {
  return cached(iconKeys, id, (value) => `icon:${value}`);
}

function iconNameOf(id: number): string {
  return cached(iconNames, id, (value) => `Map icon ${value}`);
}

function isByte(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 255;
}

function playerKeyOf(id: number): string {
  return cached(playerKeys, id, (value) => `player:${value}`);
}

function rgba(color: { a: number; b: number; g: number; r: number }): string {
  const { a, b, g, r } = color;
  if (!isByte(a) || !isByte(b) || !isByte(g) || !isByte(r)) return `rgba(${r},${g},${b},${a / 255})`;

  return cached(rgbaColours, ((a << 24) | (r << 16) | (g << 8) | b) >>> 0, () => `rgba(${r},${g},${b},${a / 255})`);
}
