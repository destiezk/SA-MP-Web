import type { KillFeedLine } from '@opensa/game/plugins/mp/kill-feed';

import { type CSSProperties, type ReactElement } from 'react';

/**
 * Judgement (the SA-MP death list is client code, not in the repo): the feed starts below the HUD's right-hand rows -
 * money 77, bars 110-119, stars from 142 and about 20 units tall (vitals.css, native units) - so a wanted level never
 * collides with it (it used to start at 30 % = 134 units and overlapped the star row), and it can never be wider than
 * the screen less the margins.
 */
const panelStyle: CSSProperties = {
  alignItems: 'flex-end',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  maxWidth: 'calc(100vw - 32px)',
  pointerEvents: 'none',
  position: 'absolute',
  right: 16,
  textAlign: 'right',
  top: 'calc(176 * var(--sa-uy))',
  userSelect: 'none',
};

const lineStyle: CSSProperties = {
  fontFamily: '"Arial Narrow", Arial, sans-serif',
  fontSize: 15,
  fontWeight: 'bold',
  lineHeight: 1.2,
  maxWidth: '100%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  textShadow: '1px 1px 0 rgba(0,0,0,0.9)',
  whiteSpace: 'nowrap',
};

/** The weapon name sits where vanilla draws the weapon icon: small, white, spaced. */
const weaponStyle: CSSProperties = {
  color: 'rgba(255, 255, 255, 0.85)',
  fontSize: 11,
  fontWeight: 'normal',
  letterSpacing: 0.5,
  margin: '0 8px',
  textTransform: 'uppercase',
};

/**
 * The SA-MP kill feed ("death window"): the last few `SendDeathMessage` lines
 * at the right of the screen, newest at the bottom — killer name in the
 * killer's colour, the weapon name where vanilla draws the weapon icon, the
 * victim in theirs. A line with no killer (suicide / world death) shows the
 * reason then the victim. PURE VIEW: the parent owns the store and the ageing
 * timer and hands over `store.visible()`.
 */
export function KillFeedPanel({ lines }: { lines: readonly KillFeedLine[] }): null | ReactElement {
  if (lines.length === 0) {
    return null;
  }

  return (
    <div style={panelStyle}>
      {lines.map((line) => (
        <div key={line.id} style={lineStyle}>
          {line.killer !== null && <span style={{ color: line.killer.color }}>{line.killer.name}</span>}
          <span style={weaponStyle}>{line.weapon}</span>
          <span style={{ color: line.victim.color }}>{line.victim.name}</span>
        </div>
      ))}
    </div>
  );
}
