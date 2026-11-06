import type { FontsConfig } from '@opensa/game/interfaces/config.interface';
import type { GameTextEntry, GameTextPlacement } from '@opensa/game/plugins/mp/game-text';
import type { NativeTextRenderFn } from '@opensa/game/textdraws/native-text-render';
import type { TextMeasurer } from '@opensa/game/textdraws/text-measure';
import type { TextdrawRun } from '@opensa/game/textdraws/textdraw-model';

import { GAME_TEXT_GRID } from '@opensa/game/plugins/mp/game-text';
import { GOTHIC_STACK, MENU_STACK, pricedownHudStack } from '@opensa/game/textdraws/font-stacks';
import { type CSSProperties, type ReactElement, type ReactNode } from 'react';

import { gameTextFontMetrics, type GameTextLine, type GameTextViewport, layoutGameText } from './game-text-layout';

/**
 * One SA font-scale unit ≈ this many design px of line height on the 448-high
 * grid (approximation of `CFont`'s glyph height — the placements carry SA's
 * own per-slot scales, so sizes stay proportional to vanilla).
 */
const LINE_DESIGN_PX = 16;

/**
 * The SA-MP GameText layer (RPC 73 relayed through `GameTextStore`): every
 * live slot drawn at its vanilla placement — style 1 the gold mission title
 * bottom-right, style 2 the big gothic WASTED look mid-screen, styles 3/4 the
 * gold odd-job lines above the middle, style 5 the light-gray odd-job line
 * at the middle, style 6 the light-blue banner at the top (see
 * `gameTextPlacement`). Positions are percentages of the HUD overlay (SA's
 * 640×448 grid stretched over it), sizes in `vh`. PURE VIEW: the parent owns
 * the store and the expiry timer and hands over `store.visible()`.
 *
 * v1 simplifications: the entrance animations (slot 2's alpha ramp, slot 5's
 * slide-in) are not reproduced — entries pop in; `~k~` tokens render as
 * opaque `[KEY]` placeholders like the textdraw overlay.
 */
export function GameTextOverlay({
  entries,
  fonts,
  measure = null,
  nativeTextRenderer = null,
  viewport = null,
}: {
  /** A store snapshot (`GameTextStore.visible()`). */
  entries: readonly GameTextEntry[];
  /** The HUD font families (`game.getConfig().fonts.hud`). */
  fonts: FontsConfig['hud'];
  /** Browser text measurer for the native-width stretch (null = natural web-face widths). */
  measure?: null | TextMeasurer;
  /** The fonts.txd atlas renderer (the textdraw layer's lazy one): styles it can draw render as one bitmap per entry. */
  nativeTextRenderer?: NativeTextRenderFn | null;
  /**
   * The screen in CSS px. With it every line is set in a slot of its native FONTS.DAT width (capped to the room on
   * screen, see game-text-layout.ts) and wrapped at the native centre-size; without it the web face sets the width.
   */
  viewport?: GameTextViewport | null;
}): null | ReactElement {
  if (entries.length === 0) {
    return null;
  }

  return (
    <>
      {entries.map((entry) => {
        const css = placementCss(entry.placement, fonts);
        if (viewport === null) {
          return (
            <div key={entry.style} style={css}>
              {runsToChildren(entry.runs)}
            </div>
          );
        }
        if (nativeTextRenderer !== null) {
          const native = nativeAnchor(entry, nativeTextRenderer, viewport);
          if (native !== null) {
            return native;
          }
        }
        const font = `${css.fontWeight ?? 'normal'} ${(viewport.height * entry.placement.scale * LINE_DESIGN_PX) / GAME_TEXT_GRID.height}px ${css.fontFamily}`;
        const lines = layoutGameText(entry, viewport, measure, font);

        // Native-width slots: lines are broken explicitly, so the web wrap width must not interfere.
        return (
          <div key={entry.style} style={{ ...css, maxWidth: undefined, whiteSpace: 'pre', width: 'max-content' }}>
            {slotsToChildren(lines, measure !== null)}
          </div>
        );
      })}
    </>
  );
}

/** `#rrggbb` of a 0xRRGGBB run colour. */
function cssHex(rgb: number): string {
  return `#${(rgb >>> 0).toString(16).padStart(6, '0')}`;
}

/**
 * Web font stacks per SA font role: PRICEDOWN (the tall GTA display face) is
 * the bundled HUD zone font; GOTHIC (the blackletter WASTED face) and MENU
 * (the condensed caps face) are system stopgaps, like the textdraw overlay's.
 */
function fontFamilyOf(font: GameTextPlacement['font'], fonts: FontsConfig['hud']): string {
  switch (font) {
    case 'gothic':
      return GOTHIC_STACK;
    case 'menu':
      return MENU_STACK;
    case 'pricedown':
      return pricedownHudStack(fonts.zone);
  }
}

/**
 * One entry as a single atlas bitmap at its vanilla anchor, or null when the renderer cannot draw it (the caller
 * keeps the web-font slots). Anchor math from the native calls: `PrintStringFromBottom` puts the passed Y at the
 * block's ink bottom (Font.cpp:721-727), X is the centre / right text edge per `SetOrientation`, and the bitmap's
 * origin fields carry the alignment and outline reach (Hud.cpp:547-585, 944-992, 996-1012: `SetScale(X, Y)` maps to
 * the layout's `letterX` and the placement's `scale`, `SetEdge`+`SetDropColor` to `edge` with a black drop colour).
 */
function nativeAnchor(
  entry: GameTextEntry,
  render: NativeTextRenderFn,
  viewport: GameTextViewport,
): null | ReactElement {
  const metrics = gameTextFontMetrics(entry.style);
  const glyphs = render({
    align: entry.placement.align,
    alpha: 1,
    colorRgb: entry.placement.color,
    dropAlpha: 1,
    dropRgb: 0,
    edge: entry.placement.edge,
    letterX: metrics.letterX,
    letterY: entry.placement.scale,
    lines: layoutGameText(entry, viewport, null, '').map((line) => ({ runs: line.runs, width: line.nativePx })),
    proportional: true,
    shadow: 0,
    style: metrics.fontStyle,
    viewport,
  });
  if (glyphs === null) {
    return null;
  }
  const css: CSSProperties = { pointerEvents: 'none', position: 'absolute' };
  if (entry.placement.align === 'center') {
    css.left = pct(entry.placement.x / GAME_TEXT_GRID.width);
  } else {
    css.right = pct((GAME_TEXT_GRID.width - entry.placement.x) / GAME_TEXT_GRID.width);
  }
  let top: number;
  if (entry.placement.yAnchor === 'top') {
    css.top = pct(entry.placement.y / GAME_TEXT_GRID.height);
    top = -glyphs.originY;
  } else {
    css.bottom = pct((GAME_TEXT_GRID.height - entry.placement.y) / GAME_TEXT_GRID.height);
    top = glyphs.inkBottomPx - glyphs.height;
  }

  return (
    <div key={entry.style} style={css}>
      <img
        alt=""
        draggable={false}
        src={glyphs.url}
        style={{ left: -glyphs.originX, position: 'absolute', top, userSelect: 'none' }}
      />
    </div>
  );
}

/** A design-grid fraction as a tidy CSS percentage. */
function pct(fraction: number): string {
  return `${(fraction * 100).toFixed(3)}%`;
}

/** The CSS of one slot: anchor edges from the design grid, size in `vh` so it scales with the viewport. */
function placementCss(placement: GameTextPlacement, fonts: FontsConfig['hud']): CSSProperties {
  const css: CSSProperties = {
    color: cssHex(placement.color),
    fontFamily: fontFamilyOf(placement.font, fonts),
    fontSize: `${((placement.scale * LINE_DESIGN_PX) / GAME_TEXT_GRID.height) * 100}vh`,
    fontWeight: 'bold',
    lineHeight: 1.1,
    pointerEvents: 'none',
    position: 'absolute',
    textAlign: placement.align,
    textShadow: `${placement.edge}px ${placement.edge}px 0 #000`,
    userSelect: 'none',
  };
  if (placement.align === 'center') {
    css.left = pct(placement.x / GAME_TEXT_GRID.width);
    css.transform = 'translateX(-50%)';
  } else {
    css.right = pct((GAME_TEXT_GRID.width - placement.x) / GAME_TEXT_GRID.width);
  }
  if (placement.yAnchor === 'top') {
    css.top = pct(placement.y / GAME_TEXT_GRID.height);
  } else {
    css.bottom = pct((GAME_TEXT_GRID.height - placement.y) / GAME_TEXT_GRID.height);
  }
  if (placement.wrapWidth === null) {
    css.whiteSpace = 'pre';
    css.width = 'max-content';
  } else {
    css.maxWidth = pct(placement.wrapWidth / GAME_TEXT_GRID.width);
    css.whiteSpace = 'pre-wrap';
    css.width = 'max-content';
  }

  return css;
}

/** The parsed runs as React children: coloured spans, `<br>`s, opaque key tokens. */
function runsToChildren(runs: readonly TextdrawRun[]): ReactNode[] {
  return runs.map((run, index): ReactNode => {
    if (run.kind === 'newline') {
      return <br key={index} />;
    }
    if (run.kind === 'key') {
      return <span key={index} style={{ fontStyle: 'italic', opacity: 0.75 }}>{`[${run.name}]`}</span>;
    }

    return (
      <span key={index} style={run.color === null ? undefined : { color: cssHex(run.color) }}>
        {run.text}
      </span>
    );
  });
}

/** Each line as a native-width slot holding the web text, stretched to the slot (the textdraw layer's approach). */
function slotsToChildren(lines: readonly GameTextLine[], fit: boolean): ReactNode[] {
  return lines.flatMap((line, index): ReactNode[] => {
    const slot = (
      <span
        key={`line${index}`}
        style={{
          display: 'inline-block',
          textAlign: 'left', // never centre the inner box: a web text narrower than its slot would be offset BEFORE the stretch
          verticalAlign: 'top',
          whiteSpace: 'pre',
          width: line.slotPx,
        }}
      >
        <span
          style={{
            display: 'inline-block',
            transform: fit && line.scale !== 1 ? `scaleX(${line.scale})` : undefined,
            transformOrigin: 'left center',
          }}
        >
          {runsToChildren(line.runs)}
        </span>
      </span>
    );

    return index === lines.length - 1 ? [slot] : [slot, <br key={`br${index}`} />];
  });
}
