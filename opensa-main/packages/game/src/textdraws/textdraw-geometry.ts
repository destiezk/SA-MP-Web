import type { TextdrawRun } from './textdraw-model';
import type { TextdrawCreate, TextdrawVec2 } from './types';

import { breakIntoLines, type TextLine, wrapWidthOf } from './text-lines';
import { TEXTDRAW_ALIGNMENT, TEXTDRAW_FONT } from './types';

/**
 * SA's virtual screen: every textdraw coordinate (`Position`, `TextSize`,
 * `Shadow`/`Outline` sizes) lives on a 640×448 grid that SA stretches onto the
 * physical screen — non-uniformly (a design-space square is NOT square on a
 * 16:9 display; boxes included).
 *
 * 448, not 480: gta-reversed `common.h:26-27` `DEFAULT_SCREEN_HEIGHT = 448`, and
 * `CHud::DrawScriptText` (Hud.cpp:1184-1237), the native script-text path whose
 * field set the SA-MP textdraw RPC mirrors one-to-one, places text at
 * `SCREEN_SCALE_FROM_BOTTOM(448 - pos.y)` and scales letters with
 * `SCREEN_SCALE_Y`. That SA-MP's own (closed-source) draw code uses the same
 * grid is recollection, backed by the identical defaults (0.48 × 1.12 letters,
 * shadow 2, colour 225, style 1). Change {@link DESIGN_HEIGHT} to 480 to revert.
 */
export const DESIGN_WIDTH = 640;
export const DESIGN_HEIGHT = 448;

/**
 * Glyph cell height per `LetterSize.y` unit, in design px. `CHud::DrawScriptText`
 * calls `CFont::SetScale(x, y / 2)` and a glyph cell is ~20 `m_Scale.y` tall
 * (`CFont::PrintChar`, Font.cpp:182-325 — that body is dead code behind a
 * `plugin::Call`, so the 20 is UNVERIFIED; the 16 of the other texture branch
 * would give 8). Drives the web font size only. Tunable.
 */
export const LETTER_HEIGHT_PX_PER_UNIT = 10;

/**
 * Line pitch per `LetterSize.y` unit, in design px: `CFont::GetHeight()` =
 * `y*32/2 + 2y` with `y = LetterSize.y / 2` → 9 (Font.cpp:754-758; Android-
 * derived body, not hook-verified). Sets the line advance and the box height.
 */
export const LINE_PITCH_PX_PER_UNIT = 9;

/**
 * `CFont::GetTextRect` (Font.cpp:675-691) pads the background rect by a literal
 * 4.0 SCREEN pixels (not design units — resolution independent): top and left
 * edges 4 px outside the text anchor, bottom `GetHeight() * lines + 4`, right
 * `wrapx + 4` (centre: `centre/2 + 4` each side). NATIVE-ANALOGUE, UNVERIFIED:
 * that is the native script-text rule; that the SA-MP client draws its textdraw
 * box with it is an inference (closed source) pending a stock-client capture.
 * It REPLACES the earlier `BOX_ORIGIN_OFFSET {-5, -10}` design-unit "SA quirk",
 * which nothing in the tree states (textdraw-fidelity-2026-10-23 (historical report, removed)).
 *
 * DPR: the overlay lays out in CSS px (the canvas client size) like everything
 * else here, so the pad is 4 CSS px, i.e. the same fraction of the viewport as
 * 4 px is of a stock screen of that logical size. At devicePixelRatio 2 that is
 * 8 backing px; this is consistent with the per-axis grid scale (which is also
 * CSS px) and only differs from a stock capture taken at the full backing size.
 */
export const BOX_PADDING_PX = 4;

/** One textdraw's resolved geometry, all in viewport pixels. */
export interface TextdrawLayout {
  /** Pins the anchor edge: left = none, center = -50%, right = -100%. */
  anchorTransform: 'none' | 'translateX(-50%)' | 'translateX(-100%)';
  /** The UseBox rect (`CFont::GetTextRect`, {@link BOX_PADDING_PX} applied); null when UseBox is off. */
  box: null | { height: number; left: number; top: number; width: number };
  fontSize: number;
  /** Sprite (style 4) / model-preview (style 5) frame size (TextSize as w/h offsets); else null. */
  frame: null | { height: number; width: number };
  /** Anchor point ({@link TextdrawCreate}`.Position` scaled): alignment picks the pinned edge. */
  left: number;
  /** Line advance = `CFont::GetHeight` ({@link LINE_PITCH_PX_PER_UNIT}); also the box's per-line height. */
  lineHeight: number;
  /** The visual lines after `~n~` and native-width wrapping ({@link breakIntoLines}); empty for frame styles. */
  lines: readonly TextLine[];
  /** Outline width (paints in `BackgroundColour`); null when `Outline` is 0. */
  outline: null | { width: number };
  /**
   * Shadow offset (paints in `BackgroundColour`); null when `Shadow` is 0 OR an
   * outline is set — `CHud::DrawScriptText` applies `SetEdge` instead of
   * `SetDropShadowPosition` when the edge is non-zero (Hud.cpp:1209-1213).
   * That is the native SCRIPT-text path; that SA-MP does the same is unproven.
   */
  shadow: null | { dx: number; dy: number };
  /** Line alignment inside the draw (SA centers every line on CENTER). */
  textAlign: 'center' | 'left' | 'right';
  /** Width of the longest line in px from the native FONTS.DAT advances ({@link nativeTextWidth}); 0 for frame styles. */
  textWidth: number;
  top: number;
  /**
   * Whether the estimated rect reaches the viewport at all. No coordinate
   * clamping happens (SA does not clamp either — the browser clips): partially
   * off-screen draws render and clip, fully off-screen ones are skipped so the
   * overlay never mounts dead DOM.
   */
  visible: boolean;
}

/** The physical surface the design grid is stretched onto. */
export interface TextdrawViewport {
  height: number;
  width: number;
}

interface CachedLayout {
  draw: TextdrawCreate;
  height: number;
  layout: TextdrawLayout;
  width: number;
}

/**
 * Resolve one textdraw's geometry onto a viewport. Pure: same inputs, same
 * layout — the overlay renders it, the tests pin it, the demo prints it.
 *
 * `TextSize` semantics follow `CFont::GetTextRect` (Font.cpp:675-691), the
 * native background-box rule (CENTER takes TextSize.y as its width, see below; NATIVE-ANALOGUE, UNVERIFIED for SA-MP: the setters
 * exist and GetTextRect uses them, but `DrawScriptText` never calls
 * `SetRightJustifyWrap`, so the RIGHT meaning is recollection-backed): LEFT → `TextSize.x` is the absolute right edge
 * (`SetWrapx`); CENTER → the overall width (`SetCentreSize`), read from
 * `TextSize.y` (docs: "switch the two"; the real payloads confirm it); RIGHT →
 * the absolute LEFT edge (`SetRightJustifyWrap`). For styles 4/5 it stops being
 * a corner at all and becomes the frame's width/height. In LEFT/RIGHT boxes
 * `TextSize.y` plays no part: the height is `GetHeight() × lines`.
 */
export function computeTextdrawLayout(
  draw: TextdrawCreate,
  runs: readonly TextdrawRun[],
  viewport: TextdrawViewport,
): TextdrawLayout {
  const scaleX = viewport.width / DESIGN_WIDTH;
  const scaleY = viewport.height / DESIGN_HEIGHT;
  const position = finiteVec2(draw.Position);
  const letter = finiteVec2(draw.LetterSize);
  const textSize = finiteVec2(draw.TextSize);

  // Letter height: y units → design px, guarded against junk (y<=0 floors at
  // 1 px, absurd heights cap at the design height).
  const fontDesignPx = Math.min(Math.max(letter.y * LETTER_HEIGHT_PX_PER_UNIT, 1), DESIGN_HEIGHT);
  const fontSize = fontDesignPx * scaleY;
  const lineHeight = fontDesignPx * (LINE_PITCH_PX_PER_UNIT / LETTER_HEIGHT_PX_PER_UNIT) * scaleY;

  const alignment = alignmentOf(draw.Alignment);
  const anchorTransform =
    alignment === TEXTDRAW_ALIGNMENT.CENTER
      ? 'translateX(-50%)'
      : alignment === TEXTDRAW_ALIGNMENT.RIGHT
        ? 'translateX(-100%)'
        : 'none';
  const textAlign =
    alignment === TEXTDRAW_ALIGNMENT.CENTER ? 'center' : alignment === TEXTDRAW_ALIGNMENT.RIGHT ? 'right' : 'left';
  const left = position.x * scaleX;
  const top = position.y * scaleY;

  const isFrameStyle = draw.Style === TEXTDRAW_FONT.SPRITE || draw.Style === TEXTDRAW_FONT.MODEL_PREVIEW;
  const frame = isFrameStyle
    ? { height: Math.max(textSize.y, 1) * scaleY, width: Math.max(textSize.x, 1) * scaleX }
    : null;

  // CENTER reads its width from TextSize.y, not x: every real centred payload sets
  // (0, 138) / (16, 50) (a width of 0 or 16 cannot be intended), the docs say "switch
  // the two" for alignment 2, and y = 138 puts the box flush with the screen edge.
  const centreSpan = textAlign === 'center';
  const textSizeSpan = centreSpan ? textSize.y : textSize.x;

  const lines = isFrameStyle
    ? []
    : breakIntoLines(runs, {
        letterX: letter.x,
        outline: draw.Outline,
        proportional: draw.Proportional,
        style: draw.Style,
        wrapWidth: wrapWidthOf(textAlign, position.x, textSizeSpan),
      });
  const lineCount = Math.max(lines.length, 1);
  const box =
    draw.UseBox && !isFrameStyle
      ? textBoxOf({
          alignment,
          left,
          lineCount,
          linePitch: letter.y * LINE_PITCH_PX_PER_UNIT * scaleY,
          sizeX: textSizeSpan * scaleX,
          top,
        })
      : null;

  const textWidth = lines.reduce((widest, line) => Math.max(widest, line.width), 0) * scaleX;

  // Culling bounds: the estimated drawn rects. Frame styles use the frame; text
  // uses its native width, and a box (which may be drawn with an invisible,
  // zero-width glyph) counts on its own.
  const textHeightPx = lineCount * lineHeight;
  const textLeft =
    alignment === TEXTDRAW_ALIGNMENT.CENTER
      ? left - textWidth / 2
      : alignment === TEXTDRAW_ALIGNMENT.RIGHT
        ? left - textWidth
        : left;
  const reaches = (rect: { height: number; left: number; top: number; width: number }): boolean =>
    rect.left + rect.width >= 0 &&
    rect.left <= viewport.width &&
    rect.top + rect.height >= 0 &&
    rect.top <= viewport.height;
  const visible =
    frame !== null
      ? reaches({ height: frame.height, left: textLeft, top, width: frame.width })
      : reaches({ height: textHeightPx, left: textLeft, top, width: textWidth }) || (box !== null && reaches(box));

  return {
    anchorTransform,
    box,
    fontSize,
    frame,
    left,
    lineHeight,
    lines,
    outline: draw.Outline > 0 ? { width: draw.Outline * ((scaleX + scaleY) / 2) } : null,
    shadow: draw.Shadow > 0 && draw.Outline <= 0 ? { dx: draw.Shadow * scaleX, dy: draw.Shadow * scaleY } : null,
    textAlign,
    textWidth,
    top,
    visible,
  };
}

/** One entry per parsed-runs array (a view's identity: every `buildView` makes a new one), validated against draw and viewport size. */
const layoutCache = new WeakMap<readonly TextdrawRun[], CachedLayout>();
const hitLayoutCache = new WeakMap<readonly TextdrawRun[], CachedLayout>();

/**
 * The layout the selection hit areas use: the same draw with `UseBox: true` (the clickable area is the box whether or not it is
 * drawn), remembered like {@link layoutOf}.
 */
export function hitLayoutOf(
  draw: TextdrawCreate,
  runs: readonly TextdrawRun[],
  viewport: TextdrawViewport,
): TextdrawLayout {
  return cachedLayout(hitLayoutCache, draw, runs, viewport, true);
}

/**
 * {@link computeTextdrawLayout} remembered per view: the overlay lays out every shown textdraw on every render, and a render is
 * one relayed RPC (a ticking text, a hover) - so 54 unchanged draws were re-broken into lines (an object per character) each time.
 * The layout is a pure function of the draw's fields, its runs and the viewport size; the store replaces the draw and runs
 * objects whenever either changes, so the same `draw` + `runs` objects at the same size give the same layout. The result is
 * shared between renders: treat it as read-only (the overlay does).
 */
export function layoutOf(
  draw: TextdrawCreate,
  runs: readonly TextdrawRun[],
  viewport: TextdrawViewport,
): TextdrawLayout {
  return cachedLayout(layoutCache, draw, runs, viewport, false);
}

/** Default/left/unknown codes render left (SA clamps junk flags the same way); only CENTER and RIGHT are honoured. */
function alignmentOf(code: number): number {
  if (code === TEXTDRAW_ALIGNMENT.CENTER || code === TEXTDRAW_ALIGNMENT.RIGHT) {
    return code;
  }

  return TEXTDRAW_ALIGNMENT.LEFT;
}

function cachedLayout(
  cache: WeakMap<readonly TextdrawRun[], CachedLayout>,
  draw: TextdrawCreate,
  runs: readonly TextdrawRun[],
  viewport: TextdrawViewport,
  forceBox: boolean,
): TextdrawLayout {
  const hit = cache.get(runs);
  if (hit !== undefined && hit.draw === draw && hit.width === viewport.width && hit.height === viewport.height) {
    return hit.layout;
  }
  const layout = computeTextdrawLayout(forceBox ? { ...draw, UseBox: true } : draw, runs, viewport);
  cache.set(runs, { draw, height: viewport.height, layout, width: viewport.width });

  return layout;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function finiteVec2(v: TextdrawVec2): TextdrawVec2 {
  return { x: finiteOr(v.x, 0), y: finiteOr(v.y, 0) };
}

/**
 * The UseBox rect per alignment (`CFont::GetTextRect`, Font.cpp:675-691), px.
 * NATIVE-ANALOGUE, UNVERIFIED against the SA-MP client (see {@link BOX_PADDING_PX}):
 * LEFT — anchor to the absolute right edge; CENTER — `sizeX` IS the width,
 * centred on the anchor; RIGHT — from the absolute left edge back to the anchor.
 * The pads are literal screen pixels ({@link BOX_PADDING_PX}).
 */
function textBoxOf(input: {
  alignment: number;
  left: number;
  lineCount: number;
  linePitch: number;
  sizeX: number;
  top: number;
}): NonNullable<TextdrawLayout['box']> {
  const { alignment, left, lineCount, linePitch, sizeX, top } = input;
  const pad = BOX_PADDING_PX;
  let edgeA = left - (sizeX / 2 + pad);
  let edgeB = left + sizeX / 2 + pad;
  if (alignment === TEXTDRAW_ALIGNMENT.LEFT) {
    edgeA = left - pad;
    edgeB = sizeX + pad;
  } else if (alignment === TEXTDRAW_ALIGNMENT.RIGHT) {
    edgeA = sizeX - pad;
    edgeB = left;
  }
  // GetTextRect's vertical edges: `top = y - 4`, `bottom = y + 4 + GetHeight * lines`
  // with a SIGNED GetHeight (a negative LetterSize.y pulls the bottom up).
  const edgeTop = top - pad;
  const edgeBottom = top + pad + lineCount * linePitch;

  // CSprite2d::DrawRect (Sprite2d.cpp:333-339) feeds the corners to the quad as
  // given, with no sign check, so swapped edges draw the same region mirrored:
  // normalise instead of collapsing.
  return {
    height: Math.abs(edgeBottom - edgeTop),
    left: Math.min(edgeA, edgeB),
    top: Math.min(edgeTop, edgeBottom),
    width: Math.abs(edgeB - edgeA),
  };
}
