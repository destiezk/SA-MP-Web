import type { ScoreboardRow } from '@opensa/game/plugins/mp/scoreboard';

import { type CSSProperties, type ReactElement } from 'react';

import './scoreboard.css';

/** Placeholder while the first RPC 155 response has not landed yet, or for an unknown ping. */
const NO_DATA = '-';
/**
 * RPC 155 reports 65535 for a player whose ping is not known (the local player before the first pong, per
 * the 2026-10-23 public session). Judgement: show it as NO_DATA rather than a bogus 65535 ms.
 */
const UNKNOWN_PING_FROM = 65535;
/** Judgement: the panel is not scrollable (it is pointer-events: none like the rest of the HUD), so long lists are capped. */
export const SCOREBOARD_MAX_ROWS = 25;
/**
 * Height budget behind {@link scoreboardMaxRowsFor} (estimates from scoreboard.css, unmeasured): one table row,
 * and the title + header + panel padding + "+N more" line + the gap and pinned local row, plus the 12% top offset.
 */
const ROW_PX = 21;
const CHROME_PX = 130;
const TOP_OFFSET_RATIO = 0.12;
const TOP_OFFSET_PX = 12;
const MIN_ROWS = 5;

/** Ping column text: the real value, or NO_DATA for null / 65535 / non-finite. */
export function formatPing(ping: null | number): string {
  return ping === null || !Number.isFinite(ping) || ping < 0 || ping >= UNKNOWN_PING_FROM ? NO_DATA : String(ping);
}

/** How many rows fit under the top offset of a viewport this tall (never more than the cap, never fewer than MIN_ROWS). */
export function scoreboardMaxRowsFor(viewportHeight: number): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return SCOREBOARD_MAX_ROWS;
  const room = viewportHeight * (1 - TOP_OFFSET_RATIO) - TOP_OFFSET_PX - CHROME_PX;

  return Math.min(SCOREBOARD_MAX_ROWS, Math.max(MIN_ROWS, Math.floor(room / ROW_PX)));
}

/**
 * The hold-TAB scoreboard: a dark translucent panel with the server name and player count on top and the
 * ID | Name | Score | Ping columns below, names tinted with each player's colour (SetPlayerColor) and the
 * local player's row highlighted. Rows arrive sorted from `buildScoreboardRows` (score descending, then
 * id — judgement, the SA-MP client's order is not in the repo). Stateless: the parent owns visibility.
 */
export function ScoreboardPanel({
  entries,
  maxRows = SCOREBOARD_MAX_ROWS,
  serverName = '',
}: {
  entries: ScoreboardRow[];
  /** Rows shown before the "+N more" line (the local row is added below them when it was cut). */
  maxRows?: number;
  serverName?: string;
}): null | ReactElement {
  const rows = visibleRows(entries, maxRows);
  const hidden = entries.length - rows.length;
  // The gap marks a skipped stretch of ranks: only when the pinned local row is not simply the next rank.
  const pinnedLocal = rows.length > maxRows && entries.indexOf(rows[rows.length - 1]) > maxRows;

  return (
    <div className="sa-scoreboard" data-testid="scoreboard">
      <div className="sa-scoreboard-title">
        <span className="sa-scoreboard-title-name">{serverName}</span>
        <span className="sa-scoreboard-title-count">{`Players: ${entries.length}`}</span>
      </div>
      <table>
        <thead>
          <tr>
            <th className="sa-scoreboard-id">ID</th>
            <th>Name</th>
            <th className="sa-scoreboard-number">Score</th>
            <th className="sa-scoreboard-number">Ping</th>
          </tr>
        </thead>
        <tbody>
          {rows.flatMap((entry, index) => [
            ...(pinnedLocal && index === maxRows
              ? [
                  <tr className="sa-scoreboard-gap" key="gap">
                    <td colSpan={4}>...</td>
                  </tr>,
                ]
              : []),
            <tr className={entry.isLocal ? 'sa-scoreboard-local' : undefined} key={entry.id}>
              <td className="sa-scoreboard-id">{entry.id}</td>
              <td className="sa-scoreboard-name" style={nameColor(entry.colorCss)}>
                {entry.isNpc ? `${entry.name} [NPC]` : entry.name}
              </td>
              <td className="sa-scoreboard-number">{entry.score ?? NO_DATA}</td>
              <td className="sa-scoreboard-number">{formatPing(entry.ping)}</td>
            </tr>,
          ])}
        </tbody>
      </table>
      {hidden > 0 && <div className="sa-scoreboard-more">{`+${hidden} more players`}</div>}
    </div>
  );
}

/**
 * The first `max` rows in their real order, plus the local player's row appended after them when it was cut
 * (nothing is swapped out or reordered, so a cut local row never displaces rank `max`).
 */
export function visibleRows(rows: ScoreboardRow[], max = SCOREBOARD_MAX_ROWS): ScoreboardRow[] {
  if (rows.length <= max) return rows;
  const shown = rows.slice(0, max);
  const local = rows.find((row) => row.isLocal);
  if (local === undefined || shown.includes(local)) return shown;

  return [...shown, local];
}

function nameColor(color: string): CSSProperties {
  return { color };
}
