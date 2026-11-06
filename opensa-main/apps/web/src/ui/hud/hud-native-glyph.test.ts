// @vitest-environment jsdom
import type { NativeTextGlyphs } from '@opensa/game/textdraws/native-text-render';

import { render } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';

import { formatMoney, HUD_COLOUR_RGB } from './hud-native';
import {
  hudClockRequest,
  hudMoneyRequest,
  HudNativeGlyph,
  hudVehicleRequest,
  hudZoneRequest,
} from './hud-native-glyph';

const VIEWPORT = { height: 800, width: 1280 };

describe('hud native text requests', () => {
  describe('negative cases', () => {
    it('wraps a long area name at the native 180-unit justify wrap but never a short one', () => {
      expect(hudZoneRequest('Ganton', VIEWPORT).lines.length).toBe(1);
      expect(hudZoneRequest('Red County Surface To Air Missile Site', VIEWPORT).lines.length).toBeGreaterThan(1);
    });
  });

  describe('positive cases', () => {
    it('clock: PRICEDOWN 0.55x1.1, non-proportional digits, light gray, right-aligned black edge 2', () => {
      expect(hudClockRequest('12:34', VIEWPORT)).toMatchObject({
        align: 'right',
        alpha: 1,
        colorRgb: HUD_COLOUR_RGB.lightGray,
        dropAlpha: 1,
        dropRgb: 0,
        edge: 2,
        letterX: 0.55,
        letterY: 1.1,
        proportional: false,
        shadow: 0,
        style: 3,
      });
      expect(hudClockRequest('12:34', VIEWPORT).lines.length).toBe(1);
    });

    it('money: the same clock draw with the debt rule colour (red below zero, green otherwise)', () => {
      expect(hudMoneyRequest(formatMoney(-250), VIEWPORT).colorRgb).toBe(HUD_COLOUR_RGB.red);
      expect(
        hudMoneyRequest(formatMoney(-250), VIEWPORT).lines[0]?.runs.map((run) => (run.kind === 'text' ? run.text : '')),
      ).toEqual(['-$0000250']);
      expect(hudMoneyRequest(formatMoney(1000), VIEWPORT).colorRgb).toBe(HUD_COLOUR_RGB.green);
    });

    it('area name: GOTHIC 1.2x1.9 proportional, light blue, wrapped lines carry the native widths', () => {
      const request = hudZoneRequest('Ganton', VIEWPORT);
      expect(request).toMatchObject({
        align: 'right',
        colorRgb: HUD_COLOUR_RGB.lightBlue,
        edge: 2,
        letterX: 1.2,
        letterY: 1.9,
        proportional: true,
        style: 0,
      });
      expect(request.lines[0]?.width).toBeGreaterThan(0);
    });

    it('vehicle name: MENU 1.0x1.5 proportional, green, single unwrapped line', () => {
      const request = hudVehicleRequest('Infernus', VIEWPORT);
      expect(request).toMatchObject({
        align: 'right',
        colorRgb: HUD_COLOUR_RGB.green,
        edge: 2,
        letterX: 1,
        letterY: 1.5,
        proportional: true,
        style: 2,
      });
      expect(request.lines.length).toBe(1);
    });
  });
});

describe('HudNativeGlyph', () => {
  const glyphs: NativeTextGlyphs = {
    height: 10,
    inkBottomPx: 8,
    lineHeightPx: 20,
    originX: 3,
    originY: 2,
    url: 'data:image/png;base64,AAA',
    width: 50,
  };

  it('top-anchored draws put the first line quad top on the anchor, right edge on the text anchor', () => {
    const { container } = renderGlyph(glyphs);
    const img = container.querySelector('img');
    expect(img?.getAttribute('src')).toBe(glyphs.url);
    expect(img?.style.left).toBe('-3px'); // -originX: the bitmap's baked-in right alignment
    expect(img?.style.top).toBe('-2px'); // -originY
  });

  it('ink-bottom anchored draws (PrintStringFromBottom) put the ink bottom on the anchor', () => {
    const { container } = renderGlyph(glyphs, true);
    const img = container.querySelector('img');
    expect(img?.style.left).toBe('-3px');
    expect(img?.style.top).toBe('-2px'); // inkBottomPx - height = 8 - 10
  });
});

function renderGlyph(glyphs: NativeTextGlyphs, bottom = false): { container: HTMLElement } {
  return render(createElement(HudNativeGlyph, { bottom, glyphs }));
}
