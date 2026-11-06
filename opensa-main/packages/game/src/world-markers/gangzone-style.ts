import type { ServerGangZone } from './types';

/** Flash alternation period (ms) — one full normal/flash cycle. */
export const ZONE_FLASH_PERIOD_MS = 1000;
/** Ground-quad lift above the player's feet (vanilla draws zones on the radar; this is the world stand-in). */
export const ZONE_HEIGHT_ABOVE_PLAYER = 0.6;
/** Planar distance (m) at which a zone's quad is still drawn. */
export const ZONE_VISIBLE_RANGE = 200;
/** Stand-in alpha for the zone tint (vanilla radar zones are ~35% opaque). */
export const ZONE_ALPHA = 0.35;

/** Axis-aligned quad metrics of a zone (GTA planar coordinates). */
export interface ZoneQuad {
  centerX: number;
  centerY: number;
  depth: number;
  width: number;
}

/**
 * The colour a zone shows at time `nowMs`: flashing zones alternate their base
 * and flash colours at a ~500 ms cadence (the server only starts/stops the
 * flash — the alternation is client-side, like vanilla).
 */
export function zoneColorAt(zone: ServerGangZone, nowMs: number): number {
  if (zone.FlashColor !== null && Math.floor(nowMs / (ZONE_FLASH_PERIOD_MS / 2)) % 2 === 1) {
    return zoneColorOf(zone.FlashColor);
  }

  return zoneColorOf(zone.Col);
}

/** 0xRRGGBB of a zone Colour. */
export function zoneColorOf(color: { b: number; g: number; r: number }): number {
  return (color.r << 16) | (color.g << 8) | color.b;
}

/** The ground quad covering [Min, Max] (planar centre + extents). */
export function zoneQuadOf(zone: ServerGangZone): ZoneQuad {
  return {
    centerX: (zone.Min.x + zone.Max.x) / 2,
    centerY: (zone.Min.y + zone.Max.y) / 2,
    depth: Math.abs(zone.Max.y - zone.Min.y),
    width: Math.abs(zone.Max.x - zone.Min.x),
  };
}

/** Whether the quad is worth drawing: the viewer is (planar) near or inside the box. */
export function zoneVisible(zone: ServerGangZone, viewer: { x: number; y: number }): boolean {
  const dx = Math.max(zone.Min.x - viewer.x, 0, viewer.x - zone.Max.x);
  const dy = Math.max(zone.Min.y - viewer.y, 0, viewer.y - zone.Max.y);

  return Math.hypot(dx, dy) <= ZONE_VISIBLE_RANGE;
}
