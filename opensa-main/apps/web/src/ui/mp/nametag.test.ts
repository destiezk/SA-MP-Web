import { afterEach, describe, expect, it, vi } from 'vitest';

import { BAR_BORDER_LEFT, barFillWidth, barRows, createNametag, nametagText } from './nametag';

interface Rect {
  fill: string;
  h: number;
  w: number;
  x: number;
  y: number;
}

/** A recording 2D context: the nametag's canvas draws are observed, never rasterised. */
function stubCanvas(): { rects: Rect[]; texts: { fill: string; text: string }[] } {
  const rects: Rect[] = [];
  const texts: { fill: string; text: string }[] = [];
  const ctx = {
    clearRect: (): void => {
      rects.length = 0;
      texts.length = 0;
    },
    fillRect: (x: number, y: number, w: number, h: number): void =>
      void rects.push({ fill: ctx.fillStyle, h, w, x, y }),
    fillStyle: '',
    fillText: (text: string): void => void texts.push({ fill: ctx.fillStyle, text }),
    measureText: (text: string) => ({ width: text.length * 7 }),
    scale: (): void => undefined,
  } as unknown as CanvasRenderingContext2D & { fillStyle: string };
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx, height: 0, width: 0 }) });

  return { rects, texts };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('nametag native rules (samp-web/docs/NATIVE_EVIDENCE.md#nametag-native-2026-10-29 R5-R7)', () => {
  describe('negative cases', () => {
    it('never draws a negative or over-full fill: clamps to 0..100 before the 1/2.6 scale', () => {
      expect(barFillWidth(-20)).toBe(0);
      expect(barFillWidth(0)).toBe(0);
      expect(barFillWidth(100)).toBeCloseTo(100 / 2.6, 6);
      expect(barFillWidth(300)).toBeCloseTo(100 / 2.6, 6);
    });

    it('does not shift the health bar or add an armour bar while armour is 0', () => {
      expect(barRows(0)).toEqual({ armourTop: null, healthTop: 18 });
      expect(barRows(-1)).toEqual({ armourTop: null, healthTop: 18 });
    });

    it('draws no armour rect at armour 0', () => {
      const { rects } = stubCanvas();
      createNametag('Ann', 0xff0000ff, 4).setVitals(60, 0);
      expect(rects.filter((r) => r.fill === 'rgb(200, 200, 200)' || r.fill === 'rgb(40, 40, 40)')).toEqual([]);
    });
  });

  describe('positive cases', () => {
    it('fills 0 / 50 / 100 health as value / 2.6 px', () => {
      expect(barFillWidth(50)).toBeCloseTo(19.2308, 3);
      expect(barFillWidth(100)).toBeCloseTo(38.4615, 3);
    });

    it('stacks armour (top) over health shifted down 8 px only when armour > 0', () => {
      expect(barRows(40)).toEqual({ armourTop: 18, healthTop: 26 });
    });

    it('labels the tag "name (id)"', () => {
      expect(nametagText('Ann', 4)).toBe('Ann (4)');
    });

    it('draws the native 41x6 border, 38x4 tray and left-anchored fill at y+18 (always, even at full health)', () => {
      const { rects, texts } = stubCanvas();
      createNametag('Ann', 0xff0000ff, 4);
      const [border, tray, fill] = rects;
      const cx = border.x - BAR_BORDER_LEFT;

      expect(border).toMatchObject({ fill: '#000', h: 6, w: 41, y: 18 });
      expect(tray).toMatchObject({ fill: 'rgb(75, 11, 20)', h: 4, w: 38, x: cx - 19, y: 19 });
      expect(fill).toMatchObject({ fill: 'rgb(185, 34, 40)', h: 4, x: cx - 19, y: 19 });
      expect(fill.w).toBeCloseTo(100 / 2.6, 6);
      // Four black 1 px outline draws, then the player-colour text on top.
      expect(texts.map((t) => t.text)).toEqual(Array(5).fill('Ann (4)'));
      expect(texts.slice(0, 4).every((t) => t.fill === '#000')).toBe(true);
      expect(texts[4].fill).toBe('#ff0000');
    });

    it('redraws only on a vitals change and then shows the armour bar above the shifted health bar', () => {
      const { rects } = stubCanvas();
      const tag = createNametag('Ann', null, 4);
      const before = rects.length;
      tag.setVitals(100, 0);
      expect(rects.length).toBe(before);
      tag.setVitals(30, 80);
      const armour = rects.filter((r) => r.fill === 'rgb(200, 200, 200)');
      const health = rects.filter((r) => r.fill === 'rgb(185, 34, 40)');
      expect(armour[0]).toMatchObject({ y: 19 });
      expect(armour[0].w).toBeCloseTo(80 / 2.6, 6);
      expect(health[0]).toMatchObject({ y: 27 });
      expect(health[0].w).toBeCloseTo(30 / 2.6, 6);
    });

    it('holds a constant screen size: world height scales linearly with camera distance', () => {
      stubCanvas();
      const tag = createNametag('Ann', null, 4);
      tag.applyCameraDistance(10);
      const near = (tag as unknown as { scale: { y: number } }).scale.y;
      tag.applyCameraDistance(40);
      const far = (tag as unknown as { scale: { y: number } }).scale.y;
      expect(far / near).toBeCloseTo(4, 6);
    });
  });
});
