import type { NativeTextGlyphs, NativeTextRequest } from '@opensa/game/textdraws/native-text-render';

import { breakIntoLines } from '@opensa/game/textdraws/text-lines';
import { parseTextdrawRuns } from '@opensa/game/textdraws/textdraw-model';
import { type ReactElement } from 'react';

import { HUD_COLOUR_RGB } from './hud-native';

/**
 * The four vanilla HUD text lines (clock, money, area name, vehicle name) as fonts.txd atlas
 * bitmaps, sharing the textdraw layer's lazy renderer. Every scale/edge/colour/anchor below is
 * gta-reversed `Hud.cpp`; all four draws are right-aligned with a black `SetEdge(2)` and
 * `SetDropColor(black)`, so one request builder carries the shared shape and the per-line wrapper
 * elements (.sa-hud-clock / .sa-hud-money / .sa-hud-zone / .sa-hud-vehicle in vitals.css /
 * place-names.css) already sit at the native anchors (right 32 units, top 22 / 77 / 344, area
 * ink bottom 28 units above the screen bottom).
 */

/** The shared vanilla look of the four HUD lines: `CFont::SetEdge(2)` + `SetDropColor(black)`. */
const HUD_EDGE = 2;

interface HudTextScale {
  letterX: number;
  letterY: number;
  proportional: boolean;
  /** The `eFontStyle` (0 GOTHIC, 2 MENU, 3 PRICEDOWN — the textdraw font ids). */
  style: number;
  /** `SetRightJustifyWrap` in design units; null = never wraps. */
  wrapWidth: null | number;
}

/**
 * The clock line (`DrawClock`, Hud.cpp:1462-1479): PRICEDOWN at `SetScale(0.55, 1.1)`,
 * `SetProportional(false)`, light gray.
 */
export function hudClockRequest(text: string, viewport: { height: number; width: number }): NativeTextRequest {
  return hudTextRequest(
    text,
    HUD_COLOUR_RGB.lightGray,
    { letterX: 0.55, letterY: 1.1, proportional: false, style: 3, wrapWidth: null },
    viewport,
  );
}

/**
 * The money line (`DrawMoney`, Hud.cpp:1483-1517): the same PRICEDOWN 0.55 x 1.1 non-proportional
 * draw as the clock, green — or red for the debt string (`formatMoney`'s `rgb`).
 */
export function hudMoneyRequest(
  money: { rgb: number; text: string },
  viewport: { height: number; width: number },
): NativeTextRequest {
  return hudTextRequest(
    money.text,
    money.rgb,
    { letterX: 0.55, letterY: 1.1, proportional: false, style: 3, wrapWidth: null },
    viewport,
  );
}

/**
 * One rendered HUD line at its vanilla anchor. The anchor point is the wrapper element's top-left
 * corner: the wrappers carry no width (only an absolutely-positioned child) and their right edge IS
 * the text's right edge (640 - 32 design units), so `left: -originX` lands the bitmap's baked-in
 * right alignment exactly on it. Top-anchored draws (clock, money, vehicle) put the first line's
 * quad top on the wrapper's top edge (`PrintString`); the area name is ink-bottom anchored
 * (`PrintStringFromBottom`, so multi-line wraps grow upward): its ink bottom lands on the wrapper's
 * top edge, which its CSS `bottom` places 28 design units above the screen bottom.
 */
export function HudNativeGlyph({
  bottom = false,
  glyphs,
}: {
  bottom?: boolean;
  glyphs: NativeTextGlyphs;
}): ReactElement {
  return (
    <img
      alt=""
      draggable={false}
      src={glyphs.url}
      style={{
        left: -glyphs.originX,
        position: 'absolute',
        top: bottom ? glyphs.inkBottomPx - glyphs.height : -glyphs.originY,
        userSelect: 'none',
      }}
    />
  );
}

/**
 * The vehicle name (`DrawVehicleName`, Hud.cpp:1326-1341): MENU at
 * `SetScaleForCurrentLanguage(1.0, 1.5)`, proportional, green, no wrap.
 */
export function hudVehicleRequest(text: string, viewport: { height: number; width: number }): NativeTextRequest {
  return hudTextRequest(
    text,
    HUD_COLOUR_RGB.green,
    { letterX: 1, letterY: 1.5, proportional: true, style: 2, wrapWidth: null },
    viewport,
  );
}

/**
 * The area name (`DrawAreaName`, Hud.cpp:524-546): GOTHIC at `SetScaleForCurrentLanguage(1.2, 1.9)`,
 * proportional, light blue, `SetRightJustifyWrap(180)` — long names wrap exactly like the native one.
 */
export function hudZoneRequest(text: string, viewport: { height: number; width: number }): NativeTextRequest {
  return hudTextRequest(
    text,
    HUD_COLOUR_RGB.lightBlue,
    { letterX: 1.2, letterY: 1.9, proportional: true, style: 0, wrapWidth: 180 },
    viewport,
  );
}

function hudTextRequest(
  text: string,
  colorRgb: number,
  scale: HudTextScale,
  viewport: { height: number; width: number },
): NativeTextRequest {
  const runs = parseTextdrawRuns(text, colorRgb);
  const lines =
    scale.wrapWidth === null
      ? [{ runs, width: 0 }]
      : breakIntoLines(runs, {
          letterX: scale.letterX,
          outline: HUD_EDGE,
          proportional: scale.proportional,
          style: scale.style,
          wrapWidth: scale.wrapWidth,
        });

  return {
    align: 'right',
    alpha: 1,
    colorRgb,
    dropAlpha: 1,
    dropRgb: 0,
    edge: HUD_EDGE,
    letterX: scale.letterX,
    letterY: scale.letterY,
    lines,
    proportional: scale.proportional,
    shadow: 0,
    style: scale.style,
    viewport,
  };
}
