import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Native draw order (gta-reversed): CHud::Draw paints the player info (clock, money, health, weapon), the wanted
 * stars, the vehicle name and the radar first (Hud.cpp:337-351) and only then the script text, sprites and
 * rectangles (`DrawScriptText(true)`, Hud.cpp:376); `DrawAfterFade` paints the area name and then
 * `DrawScriptText(false)` (Hud.cpp:400-409). Script text is therefore the closest native analogue of server textdraws:
 * they sit ABOVE the money line, the bars and the radar, so a server textdraw over that region is expected.
 * The three layers are siblings inside one Overlay; DOM order is their paint order (no z-index on any of them).
 *
 * This file is only a SOURCE-TEXT check of the wiring in canvas-host.tsx (the order of the three JSX tags and no z-index written in
 * that block). It cannot see a z-index added in a component or stylesheet; the rendered DOM order (Hud, Radar and TextdrawLayer
 * under the real Overlay, compareDocumentPosition, no inline or stylesheet z-index) is tested in overlay-dom-order.test.ts.
 */
const host = readFileSync(new URL('../canvas-host.tsx', import.meta.url), 'utf8');
const overlay = /<Overlay>([\s\S]*?)<\/Overlay>/.exec(host)?.[1] ?? '';

describe('HUD overlay layer order', () => {
  describe('negative cases', () => {
    it('finds the Overlay block and puts no z-index on the three sibling layers', () => {
      expect(overlay).toMatch(/<Hud\b/);
      expect(overlay).not.toMatch(/zIndex|z-index/);
    });

    it('never draws the HUD or the radar after the textdraw layer', () => {
      expect(overlay.search(/<TextdrawLayer\b/)).toBeGreaterThan(overlay.search(/<Radar\b/));
      expect(overlay.search(/<TextdrawLayer\b/)).toBeGreaterThan(overlay.search(/<Hud\b/));
    });
  });

  describe('positive cases', () => {
    it('paints Hud (money, bars, names) first, then the Radar, then the server textdraws (Hud.cpp:337-376)', () => {
      const order = [/<Hud\b/, /<Radar\b/, /<TextdrawLayer\b/].map((tag) => overlay.search(tag));
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(order.every((index) => index >= 0)).toBe(true);
    });
  });
});
