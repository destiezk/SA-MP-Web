import { RADAR_GRID_SIZE, RADAR_TILE_COUNT, RADAR_TILE_SIZE, RADAR_WORLD_LIMIT } from '@opensa/game/radar/projection';

import type { RadarBlip, RadarFrame } from './radar-state';

/**
 * Native radar geometry in gta-reversed "stretch" units (a 640x448 reference screen): the map
 * ellipse is 94 x 76 (CRadar::TransformRadarPointToScreenSpace, Radar.cpp:409-433), the black
 * ring sprite spans 102 x 84 around it (CHud::DrawRadar, Hud.cpp:1163-1180) and a blip sprite
 * is 16 x 16 (CRadar::DrawRadarSprite, Radar.cpp:1421-1431).
 */
const MAP_HALF_WIDTH = 47;
const MAP_HALF_HEIGHT = 38;
const RING_QUADRANT_WIDTH = 51;
const RING_QUADRANT_HEIGHT = 42;
const SPRITE_HALF_SIZE = 8;
/** CRadar::ShowRadarTraceWithHeight: fill extends `size`, the black outline `size + 1` (squares) / `size + 3` (triangles). */
const BLIP_SIZE = 2;
const PLAYER_ARROW_HALF_SIZE = 7;

/** Tiles are drawn 0.4 % oversized (a hair of overlap hides seams between rotated tiles). */
const TILE_SEAM_SCALE = 1.004;

/** The drawable canvas is the native ring plus room for a rim blip, so nothing clips at the edge. */
export const RADAR_CANVAS_UNITS = { height: 100, width: 118 } as const;
/** Canvas pixels per native unit (the CSS box scales it to the viewport). */
export const RADAR_PX_PER_UNIT = 2;
export const RADAR_CANVAS_SIZE = {
  height: RADAR_CANVAS_UNITS.height * RADAR_PX_PER_UNIT,
  width: RADAR_CANVAS_UNITS.width * RADAR_PX_PER_UNIT,
} as const;

/** Upper bound on the backing store (6 x 118 = 708 px wide) so a huge CSS box or DPR cannot allocate a giant canvas. */
const MAX_PX_PER_UNIT = 6;

export interface RadarImages {
  /** HUD sprites from hud.txd: the player blip, the (N) blip and the black radar ring quadrant. */
  hud?: { centre?: CanvasImageSource; north?: CanvasImageSource; ring?: CanvasImageSource };
  sprites: ReadonlyMap<number, CanvasImageSource>;
  tiles: ReadonlyMap<number, CanvasImageSource>;
}

/**
 * The headings to draw with when they are fresher than `frame` (the 60 Hz view over the 10 Hz data poll):
 * the map, blips and N marker turn by the camera heading, the local arrow by player minus camera. A caller may
 * reuse one object across frames; without a view the frame's own headings are used.
 */
export interface RadarView {
  cameraHeadingRadians: number;
  playerHeadingRadians: number;
}

/**
 * Per-draw layout, reused by every call so a repaint allocates nothing in this module (drawRadar is
 * synchronous and never re-entered). `cos`/`sin` turn a polled blip by the heading change since the poll.
 */
const layout = { centreX: 0, centreY: 0, cos: 1, radiusX: 0, radiusY: 0, sin: 0, unit: 1 };
/** Output of {@link place}. */
const point = { x: 0, y: 0 };
/** What {@link drawTile} needs; Map.forEach takes a plain function, so these ride in module state. */
const tilePass: { context: CanvasRenderingContext2D | null; frame: null | RadarFrame; size: number } = {
  context: null,
  frame: null,
  size: 0,
};

/**
 * All drawing uses the same normalized radar space as the diagnostic blips: the unit circle
 * stretched to the native ellipse; map tiles and gang zones rotate with the camera heading.
 */
export function drawRadar(
  context: CanvasRenderingContext2D,
  frame: RadarFrame,
  images: RadarImages,
  width: number,
  height: number,
  view?: RadarView,
): void {
  context.clearRect(0, 0, width, height);
  if (!frame.visible) return;
  const cameraHeading = view?.cameraHeadingRadians ?? frame.cameraHeadingRadians;
  const playerHeading = view?.playerHeadingRadians ?? frame.headingRadians;
  const unit = width / RADAR_CANVAS_UNITS.width;
  const turn = cameraHeading - frame.cameraHeadingRadians;
  layout.centreX = width / 2;
  layout.centreY = height / 2;
  layout.cos = Math.cos(turn);
  layout.sin = Math.sin(turn);
  layout.radiusX = MAP_HALF_WIDTH * unit;
  layout.radiusY = MAP_HALF_HEIGHT * unit;
  layout.unit = unit;
  drawMap(context, frame, images, cameraHeading);
  drawRing(context, images.hud?.ring);
  place(frame.north.x, frame.north.y);
  drawNorth(context, images.hud?.north);
  // Native order (CRadar::DrawBlips): plain coordinate blips first, then sprite blips on top.
  for (const blip of frame.blips) {
    if (spriteOf(blip, images) === undefined) {
      place(blip.x, blip.y);
      drawShape(context, blip);
    }
  }
  for (const blip of frame.blips) {
    const sprite = spriteOf(blip, images);
    if (sprite !== undefined) {
      place(blip.x, blip.y);
      drawSprite(context, sprite, SPRITE_HALF_SIZE);
    }
  }
  drawLocalPlayer(context, images.hud?.centre, cameraHeading - playerHeading);
}

/**
 * Backing-store pixels per native unit for a canvas shown `cssWidth` CSS px wide on a display with
 * `devicePixelRatio`: enough for one backing pixel per device pixel, never below the default,
 * never above MAX_PX_PER_UNIT. A hidden canvas (width 0) or garbage input keeps the default.
 */
export function radarPixelsPerUnit(cssWidth: number, devicePixelRatio: number): number {
  const ratio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const wanted = (cssWidth * ratio) / RADAR_CANVAS_UNITS.width;
  if (!Number.isFinite(wanted) || wanted <= RADAR_PX_PER_UNIT) return RADAR_PX_PER_UNIT;

  return Math.min(MAX_PX_PER_UNIT, Math.ceil(wanted));
}

function drawLocalPlayer(
  context: CanvasRenderingContext2D,
  sprite: CanvasImageSource | undefined,
  angleRadians: number,
): void {
  const { unit } = layout;
  context.save();
  context.translate(layout.centreX, layout.centreY);
  context.rotate(angleRadians);
  if (sprite !== undefined) {
    point.x = 0;
    point.y = 0;
    drawSprite(context, sprite, PLAYER_ARROW_HALF_SIZE);
  } else {
    context.beginPath();
    context.moveTo(0, -6 * unit);
    context.lineTo(4.5 * unit, 5 * unit);
    context.lineTo(0, 2.5 * unit);
    context.lineTo(-4.5 * unit, 5 * unit);
    context.closePath();
    context.lineWidth = 2 * unit;
    context.strokeStyle = '#000';
    context.stroke();
    context.fillStyle = '#fff';
    context.fill();
  }
  context.restore();
}

function drawMap(
  context: CanvasRenderingContext2D,
  frame: RadarFrame,
  images: RadarImages,
  cameraHeading: number,
): void {
  const { centreX, centreY, radiusX, radiusY } = layout;
  context.save();
  context.beginPath();
  context.ellipse(centreX, centreY, radiusX, radiusY, 0, 0, Math.PI * 2);
  context.clip();
  context.fillStyle = frame.interior === 0 ? '#78a5a3' : '#343638';
  context.fillRect(centreX - radiusX, centreY - radiusY, radiusX * 2, radiusY * 2);
  // World-down unit space: tiles and zones are drawn unrotated, then the camera heading turns the whole map.
  context.translate(centreX, centreY);
  context.scale(radiusX, radiusY);
  context.rotate(cameraHeading);
  if (frame.interior === 0) {
    tilePass.context = context;
    tilePass.frame = frame;
    tilePass.size = (RADAR_TILE_SIZE / frame.range) * TILE_SEAM_SCALE;
    images.tiles.forEach(drawTile);
    tilePass.context = null;
    tilePass.frame = null;
  }
  for (const zone of frame.gangZones) {
    context.fillStyle = zone.color;
    context.fillRect(zone.minX, zone.minY, zone.maxX - zone.minX, zone.maxY - zone.minY);
  }
  context.restore();
}

function drawNorth(context: CanvasRenderingContext2D, sprite: CanvasImageSource | undefined): void {
  if (sprite !== undefined) {
    drawSprite(context, sprite, SPRITE_HALF_SIZE);

    return;
  }
  context.font = `bold ${14 * layout.unit}px sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.lineWidth = 3;
  context.strokeStyle = '#000';
  context.strokeText('N', point.x, point.y);
  context.fillStyle = '#fff';
  context.fillText('N', point.x, point.y);
}

/** Black ring: the hud.txd `radardisc` quarter, mirrored into four quadrants like CHud::DrawRadar. */
function drawRing(context: CanvasRenderingContext2D, ring: CanvasImageSource | undefined): void {
  const { centreX, centreY, unit } = layout;
  if (ring === undefined) {
    context.beginPath();
    context.ellipse(centreX, centreY, MAP_HALF_WIDTH * unit, MAP_HALF_HEIGHT * unit, 0, 0, Math.PI * 2);
    context.lineWidth = 5 * unit;
    context.strokeStyle = '#000';
    context.stroke();

    return;
  }
  for (let quadrant = 0; quadrant < 4; quadrant++) {
    context.save();
    context.translate(centreX, centreY);
    context.scale(quadrant < 2 ? 1 : -1, quadrant % 2 === 0 ? 1 : -1);
    context.drawImage(
      ring,
      -RING_QUADRANT_WIDTH * unit,
      -RING_QUADRANT_HEIGHT * unit,
      RING_QUADRANT_WIDTH * unit,
      RING_QUADRANT_HEIGHT * unit,
    );
    context.restore();
  }
}

/** CRadar::ShowRadarTraceWithHeight: a black-outlined square (level) or up/down triangle (above/below) at `point`. */
function drawShape(context: CanvasRenderingContext2D, blip: RadarBlip): void {
  const { unit } = layout;
  const fill = BLIP_SIZE * unit;
  const edge = (BLIP_SIZE + 1) * unit;
  const outline = (BLIP_SIZE + 3) * unit;
  const lip = (BLIP_SIZE + 2) * unit;
  if (blip.elevation === 'level') {
    context.fillStyle = '#000';
    context.fillRect(point.x - edge, point.y - edge, edge * 2, edge * 2);
    context.fillStyle = blip.color;
    context.fillRect(point.x - fill, point.y - fill, fill * 2, fill * 2);

    return;
  }
  const tip = blip.elevation === 'above' ? -1 : 1; // the apex points up when the blip is above the player
  triangle(context, tip, outline, lip, '#000');
  triangle(context, tip, edge, edge, blip.color);
}

/** A square sprite of `halfSize` native units centred on `point`. */
function drawSprite(context: CanvasRenderingContext2D, sprite: CanvasImageSource, halfSize: number): void {
  const { unit } = layout;
  context.drawImage(
    sprite,
    point.x - halfSize * unit,
    point.y - halfSize * unit,
    halfSize * 2 * unit,
    halfSize * 2 * unit,
  );
}

/** One radar tile in world-down unit space; the tile's bounds are computed inline (radarTileBounds allocates). */
function drawTile(image: CanvasImageSource, index: number): void {
  const { context, frame, size } = tilePass;
  if (context === null || frame === null) return;
  if (!Number.isInteger(index) || index < 0 || index >= RADAR_TILE_COUNT) return;
  const minX = (index % RADAR_GRID_SIZE) * RADAR_TILE_SIZE - RADAR_WORLD_LIMIT;
  const maxY = RADAR_WORLD_LIMIT - Math.floor(index / RADAR_GRID_SIZE) * RADAR_TILE_SIZE;
  // Tiles stay loaded after the player leaves them (up to 144): skip those wholly outside the clipped circle. Exact: the test
  // uses the tile as drawn (oversized by the seam scale, growing east and south) and the nearest point of that square to the origin.
  const drawn = RADAR_TILE_SIZE * TILE_SEAM_SCALE;
  const gapX = Math.max(minX - frame.origin.x, frame.origin.x - (minX + drawn), 0);
  const gapY = Math.max(maxY - drawn - frame.origin.y, frame.origin.y - maxY, 0);
  if (gapX * gapX + gapY * gapY >= frame.range * frame.range) return;
  context.drawImage(image, (minX - frame.origin.x) / frame.range, -(maxY - frame.origin.y) / frame.range, size, size);
}

/** Radar-space blip position (a unit-circle point in canvas orientation) turned by `layout` into `point`. */
function place(x: number, y: number): void {
  point.x = layout.centreX + (layout.cos * x - layout.sin * y) * layout.radiusX;
  point.y = layout.centreY + (layout.sin * x + layout.cos * y) * layout.radiusY;
}

function spriteOf(blip: RadarBlip, images: RadarImages): CanvasImageSource | undefined {
  return blip.sprite === null ? undefined : images.sprites.get(blip.sprite);
}

function triangle(context: CanvasRenderingContext2D, tip: -1 | 1, apex: number, base: number, color: string): void {
  const half = apex; // the native base half-width equals the apex reach
  context.beginPath();
  context.moveTo(point.x, point.y + tip * apex);
  context.lineTo(point.x + half, point.y - tip * base);
  context.lineTo(point.x - half, point.y - tip * base);
  context.closePath();
  context.fillStyle = color;
  context.fill();
}
