import type { TextdrawView } from './textdraw-model';
import type { TextdrawColour } from './types';

import { hitLayoutOf, type TextdrawViewport } from './textdraw-geometry';
import { buildView } from './textdraw-model';

/** Event fields the cancel key check reads (a structural subset of KeyboardEvent). */
export interface CancelKeyEvent {
  key: string;
  target: unknown;
}

/** A click target in viewport pixels (top-left origin, after alignment). */
export interface HitRect {
  height: number;
  left: number;
  top: number;
  width: number;
}

/** One clickable textdraw with its hit rectangle. */
export interface SelectableHit {
  rect: HitRect;
  view: TextdrawView;
}

/** What the session needs to click a textdraw (the `TextdrawClick` shape). */
export interface TextdrawClickTarget {
  playerTextDraw: boolean;
  textDrawId: number;
}

/** Targets that mean "the game has the keyboard" (not a dialog host, chat input or other widget). */
const GAMEPLAY_TARGET_TAGS: ReadonlySet<string> = new Set(['BODY', 'CANVAS', 'HTML']);

/** The click payload of a view (pool + slot, as the RPC 134/135 payloads name it). */
export function clickTargetOf(view: TextdrawView): TextdrawClickTarget {
  return { playerTextDraw: view.playerTextDraw, textDrawId: view.textDrawId };
}

/**
 * The hit rectangle of a selectable view, from the SAME rules the overlay draws
 * with: style 4/5 use their frame (anchored by alignment); text uses the box
 * rect (`TextSize` per alignment, `CFont::GetTextRect` padding) whether or not
 * the box is visible. Null when the view is not selectable or lies fully off
 * the viewport.
 *
 * UNPROVEN against the stock client: that the clickable area of a selectable
 * text is the GetTextRect box (recollection of the SA-MP wiki: "TextSize defines
 * the clickable area"), that it ignores TextSize.y, and that sprite/model
 * frames honour alignment. See textdraw-fidelity-2026-10-23 (historical report, removed)
 */
export function hitRectOf(view: TextdrawView, viewport: TextdrawViewport): HitRect | null {
  if (!view.draw.Selectable) {
    return null;
  }
  const layout = hitLayoutOf(view.draw, view.runs, viewport);
  if (!layout.visible) {
    return null;
  }
  if (layout.frame !== null) {
    const anchorShift =
      layout.anchorTransform === 'translateX(-50%)' ? 0.5 : layout.anchorTransform === 'translateX(-100%)' ? 1 : 0;

    return {
      height: layout.frame.height,
      left: layout.left - layout.frame.width * anchorShift,
      top: layout.top,
      width: layout.frame.width,
    };
  }

  return layout.box;
}

/**
 * The view as drawn while hovered: the hover colour replaces the letter colour
 * (text, and the tint of a flat sprite). Colour codes embedded in the text keep
 * their own colour.
 */
export function hoverView(view: TextdrawView, hover: TextdrawColour): TextdrawView {
  return buildView({ ...view.draw, LetterColour: hover });
}

/**
 * ESC leaves selection mode only when the game owns the keyboard: a focused
 * input (chat) or the focus-hosted dialog keeps its own Escape.
 */
export function isCancelKey(event: CancelKeyEvent): boolean {
  if (event.key !== 'Escape') {
    return false;
  }
  const tag = (event.target as null | { tagName?: unknown })?.tagName;

  return tag === undefined || (typeof tag === 'string' && GAMEPLAY_TARGET_TAGS.has(tag.toUpperCase()));
}

/** Every selectable textdraw's hit rect, in draw order (later entries sit on top). */
export function selectableHits(draws: readonly TextdrawView[], viewport: TextdrawViewport): SelectableHit[] {
  return draws.flatMap((view) => {
    const rect = hitRectOf(view, viewport);

    return rect === null ? [] : [{ rect, view }];
  });
}
