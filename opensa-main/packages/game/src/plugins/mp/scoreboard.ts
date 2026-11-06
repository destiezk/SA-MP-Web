import type { BoardEntry } from '@samp-web/client/samp-session.js';

/** Fallback tint when the player colour is unknown (never streamed / no RPC 72 for self). */
export const SCOREBOARD_DEFAULT_COLOR = '#ffffff';

/** One scoreboard display row — everything the panel renders, precomputed. */
export interface ScoreboardRow {
  /** CSS `#rrggbb` from the player colour (0xRRGGBBAA); default when unknown. */
  colorCss: string;
  id: number;
  /** Whether the row is the local player (drives the highlight). */
  isLocal: boolean;
  isNpc: boolean;
  name: string;
  /** Last-known ping in ms (RPC 155); null until the first response. */
  ping: null | number;
  /** Last-known score (RPC 155); null until the first response. */
  score: null | number;
}

/**
 * Build the scoreboard display rows: sorted GTA-style (score descending, player
 * id ascending as the tiebreak — no score yet counts as 0), names tinted with
 * each player's colour, the local player's row flagged for highlighting.
 */
export function buildScoreboardRows(entries: readonly BoardEntry[], localId: null | number): ScoreboardRow[] {
  return [...entries]
    .map(
      (entry): ScoreboardRow => ({
        colorCss: cssColor(entry.color),
        id: entry.id,
        isLocal: entry.id === localId,
        isNpc: entry.isNpc,
        name: entry.name,
        ping: entry.ping ?? null,
        score: entry.score ?? null,
      }),
    )
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.id - b.id);
}

/** 0xRRGGBBAA → `#rrggbb` (the alpha byte is dropped — GTA names render opaque). */
export function cssColor(color: number | undefined): string {
  if (color === undefined) {
    return SCOREBOARD_DEFAULT_COLOR;
  }
  const r = (color >>> 24) & 0xff;
  const g = (color >>> 16) & 0xff;
  const b = (color >>> 8) & 0xff;

  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}
