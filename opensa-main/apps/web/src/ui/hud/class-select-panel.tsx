import type { ClassInfo } from '@samp-web/client/samp-session.js';
import type { ReactElement } from 'react';

/**
 * Full-height click shield — the world behind is the game's own; the panel
 * itself sits at the bottom like SA's class-select strip. Not focusable: keys
 * are routed by the canvas-host wrapper (see its onKeyDown).
 */
const backdropStyle = {
  alignItems: 'flex-end',
  display: 'flex',
  inset: 0,
  justifyContent: 'center',
  paddingBottom: '9vh',
  pointerEvents: 'none',
  position: 'absolute',
  zIndex: 30, // scoreboard level — a dialog (40) still wins
} as const;

// Shared with the connect panel (ui/mp/multiplayer-panel.tsx BG/BORDER/ACCENT) so the
// class-select overlay and the connect panel read as the same dark HUD theme — a judgement
// call for visual consistency, not a native-client pixel/hex value.
const BG = 'rgba(8, 8, 8, 0.9)';
const BORDER = 'rgba(255, 255, 255, 0.16)';
const ACCENT = '#fd8709';

const panelStyle = {
  backgroundColor: BG,
  border: `1px solid ${BORDER}`,
  borderRadius: 4,
  fontFamily: '"Courier New", monospace',
  minWidth: 360,
  pointerEvents: 'auto', // the arrows are clickable; the shield is not
  textAlign: 'center',
  userSelect: 'none',
  width: '34%',
} as const;

const titleBarStyle = {
  backgroundColor: 'rgba(255, 255, 255, 0.10)',
  borderBottom: '1px solid rgba(255, 255, 255, 0.25)',
  color: '#ffffff',
  flexShrink: 0,
  fontSize: 14,
  fontWeight: 'bold',
  letterSpacing: 1,
  padding: '6px 14px',
} as const;

const rowStyle = {
  alignItems: 'center',
  color: '#e8e8e8',
  display: 'flex',
  fontSize: 16,
  gap: 18,
  justifyContent: 'center',
  padding: '14px 10px 6px',
} as const;

const arrowStyle = {
  backgroundColor: 'rgba(255, 255, 255, 0.12)',
  border: '1px solid rgba(255, 255, 255, 0.4)',
  borderRadius: 3,
  color: '#ffffff',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 16,
  lineHeight: '32px',
  padding: '0 14px',
} as const;

/**
 * SPAWN is the panel's primary action (parallel to Connect in the connect panel): filled
 * accent instead of the arrows' neutral outline, so it reads as the one default action.
 */
const spawnButtonStyle = {
  backgroundColor: ACCENT,
  border: `1px solid ${ACCENT}`,
  borderRadius: 3,
  color: '#1a1200',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 16,
  fontWeight: 'bold',
  letterSpacing: 1,
  lineHeight: '32px',
  margin: '4px 14px 8px',
  padding: '0 28px',
} as const;

const disabledSpawnButtonStyle = {
  ...spawnButtonStyle,
  backgroundColor: 'rgba(255, 255, 255, 0.08)',
  border: '1px solid rgba(255, 255, 255, 0.25)',
  color: 'rgba(255, 255, 255, 0.4)',
  cursor: 'not-allowed',
} as const;

const skinNameStyle = {
  color: '#8fd07a', // SA's HUD green
  fontSize: 18,
  fontWeight: 'bold',
  minWidth: 200,
  textShadow: '1px 1px 0 rgba(0,0,0,0.9)',
  whiteSpace: 'pre-wrap',
} as const;

const metaRowStyle = {
  alignItems: 'center',
  color: 'rgba(255, 255, 255, 0.65)',
  display: 'flex',
  flexWrap: 'wrap', // SKIN + TEAM + the long denied chip must wrap inside the 360px panel, not overflow it
  fontSize: 12,
  gap: 8,
  justifyContent: 'center',
  padding: '2px 10px 4px',
} as const;

/** A small boxed "SKIN n" / "TEAM n" label, echoing the connect panel's boxed field look. */
const chipStyle = {
  backgroundColor: 'rgba(255, 255, 255, 0.08)',
  border: '1px solid rgba(255, 255, 255, 0.18)',
  borderRadius: 3,
  padding: '1px 8px',
} as const;

const deniedChipStyle = {
  ...chipStyle,
  borderColor: 'rgba(196, 63, 46, 0.6)', // same danger red family as the connect panel's Disconnect button
  color: '#ffb3ab',
} as const;

const hintStyle = {
  borderTop: '1px solid rgba(255, 255, 255, 0.15)',
  color: 'rgba(255, 255, 255, 0.75)',
  flexShrink: 0,
  fontSize: 12,
  letterSpacing: 0.5,
  padding: '7px 14px 9px',
} as const;

/** SA-MP's "no team" id (open.mp TEAM_NONE) — hidden while the class has none. */
const TEAM_NONE = 255;

/**
 * The class-selection overlay (manual mode): the class the last RPC 128
 * described — skin name + id, team when the server set one — with ◀ ▶ arrows
 * and the SHIFT/ENTER spawn hint, GTA-style at the bottom of the screen.
 *
 * PURE VIEW like {@link DialogPanel}: no network, no key listeners. The
 * canvas-host wrapper owns the keyboard (ArrowLeft/ArrowRight cycle, Enter or
 * Shift spawns) and is expected to stop every event at itself so the game's
 * window-level sources never see them. `onCycle(±1)` wraps at the host's
 * class-count bound; `onSpawn()` sends RPC 129.
 */
export function ClassSelectPanel({
  classCount,
  info,
  onCycle,
  onSpawn,
  skinName,
}: {
  /** The cycle bound (server class count; the host falls back to 320 when 0). */
  classCount: number;
  /** The last class-selection reply (RPC 128 verbatim + the requested class id). */
  info: ClassInfo;
  /** Cycle by ±1 class (the host wraps and sends the request). */
  onCycle: (delta: number) => void;
  /** Spawn on the selected class (RPC 129). */
  onSpawn: () => void;
  /** Resolves a skin ModelID to its peds.ide model name ('' when unknown). */
  skinName: (modelId: number) => string;
}): ReactElement {
  const name = skinName(info.ModelID) || `Skin ${info.ModelID}`;

  return (
    <div style={backdropStyle}>
      <div style={panelStyle}>
        <div style={titleBarStyle}>
          SELECT YOUR CLASS — {info.classId + 1}
          {classCount > 0 ? ` / ${classCount}` : ''}
        </div>
        <div style={rowStyle}>
          <button onClick={() => onCycle(-1)} style={arrowStyle} type="button">
            ◀
          </button>
          <span style={skinNameStyle}>{name}</span>
          <button onClick={() => onCycle(1)} style={arrowStyle} type="button">
            ▶
          </button>
        </div>
        <div style={metaRowStyle}>
          <span style={chipStyle}>SKIN {info.ModelID}</span>
          {info.TeamID !== TEAM_NONE ? <span style={chipStyle}>TEAM {info.TeamID}</span> : null}
          {info.Selectable === 0 ? (
            <span style={deniedChipStyle}>NOT SELECTABLE (server denied this class)</span>
          ) : null}
        </div>
        <button
          disabled={info.Selectable === 0}
          onClick={onSpawn}
          style={info.Selectable === 0 ? disabledSpawnButtonStyle : spawnButtonStyle}
          type="button"
        >
          SPAWN
        </button>
        <div style={hintStyle}>
          {info.Selectable === 0 ? '◀ ▶ CHANGE CLASS' : '◀ ▶ CHANGE CLASS\u00a0\u00a0\u00a0\u00a0SHIFT / ENTER — SPAWN'}
        </div>
      </div>
    </div>
  );
}
