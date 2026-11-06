import { type CSSProperties, type ReactElement } from 'react';

/** SA's wanted level range (six star slots). */
export const WANTED_LEVEL_MAX = 6;

/** Earned stars: SA HUD light gray with the black edge. */
const FILLED_COLOR = '#e1e1e1';
/** Unearned slots: the dim outline SA keeps on screen while any star is lit. */
const EMPTY_COLOR = 'rgba(0, 0, 0, 0.45)';

const rowStyle: CSSProperties = {
  letterSpacing: 2,
  lineHeight: 1,
  pointerEvents: 'none',
  textShadow: '1px 1px 0 #000',
  userSelect: 'none',
  whiteSpace: 'nowrap',
};

/**
 * The SA wanted-level stars (RPC 133 SetPlayerWantedLevel): six slots top-right
 * under the money line, earned ones lit, the rest dim. Hidden at level 0 so the
 * offline/single-player HUD is untouched (vanilla keeps the dim row; the web HUD
 * has no permanent money line to anchor it under). PURE VIEW: the parent passes
 * the level plus the placement (`className`, or `position`/`top`/`right` in `style`).
 */
export function WantedStars({
  className,
  level,
  style,
}: {
  className?: string;
  level: number;
  style: CSSProperties;
}): null | ReactElement {
  const lit = Math.min(WANTED_LEVEL_MAX, Math.max(0, Math.floor(level)));
  if (lit === 0) {
    return null;
  }

  return (
    <div
      aria-label={`Wanted level ${lit}`}
      className={className}
      data-level={lit}
      data-testid="wanted-stars"
      style={{ ...rowStyle, ...style }}
    >
      {Array.from({ length: WANTED_LEVEL_MAX }, (_, index) => (
        <span key={index} style={{ color: index < lit ? FILLED_COLOR : EMPTY_COLOR }}>
          ★
        </span>
      ))}
    </div>
  );
}
