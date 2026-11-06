import type { GameTextEntry } from '@opensa/game/plugins/mp/game-text';
import type { TextdrawRun } from '@opensa/game/textdraws/textdraw-model';

import { GAME_TEXT_GRID } from '@opensa/game/plugins/mp/game-text';
import { breakIntoLines } from '@opensa/game/textdraws/text-lines';
import { fitScaleOf, type TextMeasurer } from '@opensa/game/textdraws/text-measure';

/**
 * Native line widths for the GameText slots. The web faces are about twice as wide as SA's condensed ones, so the
 * overlay sets every line in a slot of its NATIVE width (FONTS.DAT advances x the slot's letter-size X, the same
 * metrics the textdraw layer uses) and stretches the web text to it, wrapping at the native wrap width instead of
 * at a width the wide web face fills twice as fast.
 *
 * Per style, from gta-reversed `Hud.cpp` (eFontStyle: GOTHIC 0, SUBTITLES 1, MENU 2, PRICEDOWN 3):
 * - 0 / 2 `DrawBustedWastedMessage` (:547-585): GOTHIC, scale x 2.1, edge 3 (style 0 is assumed to look like 2).
 * - 1 `DrawMissionTitle` (:944-992): PRICEDOWN, scale x 1.0, edge 2, `SetRightJustifyWrap(0)` = no wrap.
 * - 3 `DrawOddJobMessage` (:996-): MENU, scale x 0.6, edge 2, `SetCentreSize(500)`.
 * - 4 same, `SetCentreSize(350)`.
 * - 5 same, `SetCentreSize(500)`.
 * - 6 PRICEDOWN, scale x 1.0, edge 2, `SetCentreSize(500)`.
 */
const NATIVE_STYLES: readonly { fontStyle: number; letterX: number }[] = [
  { fontStyle: 0, letterX: 2.1 },
  { fontStyle: 3, letterX: 1 },
  { fontStyle: 0, letterX: 2.1 },
  { fontStyle: 2, letterX: 0.6 },
  { fontStyle: 2, letterX: 0.6 },
  { fontStyle: 2, letterX: 0.6 },
  { fontStyle: 3, letterX: 1 },
];

/** The CFont face + X scale of a GameText slot (the Y scale is the placement's `scale`): the native renderer's metrics. */
export function gameTextFontMetrics(style: number): { fontStyle: number; letterX: number } {
  return NATIVE_STYLES[style] ?? NATIVE_STYLES[1];
}

/** Design px kept free of the screen edge on the side a slot grows towards (judgement: SA itself would clip). */
const EDGE_MARGIN = 8;

/** One visual line of a slot, ready to render. */
export interface GameTextLine {
  /** The line's NATIVE width in CSS px (FONTS.DAT advances x letter-size X x screen stretch), before the room cap. */
  nativePx: number;
  runs: TextdrawRun[];
  /** Horizontal stretch of the web text to fill the slot (1 = natural). */
  scale: number;
  /** Slot width in CSS px: the native width, but never more than the room on screen. */
  slotPx: number;
}

export interface GameTextViewport {
  height: number;
  width: number;
}

/**
 * Break an entry into native-width lines and size each slot for a viewport. `measure` + `font` (a CSS font shorthand
 * of the rendered size) give the web text width to stretch from; without a measurer the lines carry scale 1.
 * Unknown style numbers fall back to the PRICEDOWN / 1.0 metrics.
 */
export function layoutGameText(
  entry: GameTextEntry,
  viewport: GameTextViewport,
  measure: null | TextMeasurer,
  font: string,
): GameTextLine[] {
  const metrics = gameTextFontMetrics(entry.style);
  const lines = breakIntoLines(entry.runs, {
    letterX: metrics.letterX,
    outline: entry.placement.edge,
    proportional: true,
    style: metrics.fontStyle,
    wrapWidth: entry.placement.wrapWidth,
  });
  const pxPerDesign = viewport.width / GAME_TEXT_GRID.width;
  const roomPx = roomOf(entry) * pxPerDesign;

  return lines.map((line) => {
    const nativePx = line.width * pxPerDesign;
    const slotPx = Math.min(nativePx, roomPx);

    return {
      nativePx,
      runs: line.runs,
      scale: measure === null || slotPx <= 0 ? 1 : fitScaleOf(slotPx, measure(plainTextOf(line.runs), font)),
      slotPx,
    };
  });
}

/** The plain text of a line (keys as their `[NAME]` placeholder): what the measurer sets. */
export function plainTextOf(runs: readonly TextdrawRun[]): string {
  return runs.map((run) => (run.kind === 'key' ? `[${run.name}]` : run.kind === 'text' ? run.text : '')).join('');
}

/**
 * Design px a line of this slot may fill: a centred slot grows both ways from its anchor, a right-aligned one to the
 * left, so each is capped by the nearer screen edge less {@link EDGE_MARGIN}.
 */
export function roomOf(entry: GameTextEntry): number {
  const { align, x } = entry.placement;
  const room = align === 'center' ? 2 * Math.min(x, GAME_TEXT_GRID.width - x) : x;

  return Math.max(room - EDGE_MARGIN, 0);
}
