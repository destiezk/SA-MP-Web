import type { SendGameText } from '@samp-web/netcode/index.js';

import { describe, expect, it } from 'vitest';

import { NAMED_TEXT_COLORS } from '../../textdraws/textdraw-model';
import { GAME_TEXT_GRID, GAME_TEXT_STYLE_COUNT, gameTextPlacement, GameTextStore } from './game-text';

function event(partial: Partial<SendGameText> = {}): SendGameText {
  return { Style: 3, Text: 'hello', Time: 3000, ...partial };
}

describe('gameTextPlacement', () => {
  describe('negative cases', () => {
    it('returns null outside the seven SA big-message slots', () => {
      expect(gameTextPlacement(-1)).toBeNull();
      expect(gameTextPlacement(GAME_TEXT_STYLE_COUNT)).toBeNull();
      expect(gameTextPlacement(1.5)).toBeNull();
      expect(gameTextPlacement(Number.NaN)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('covers every style 0-6', () => {
      for (let style = 0; style < GAME_TEXT_STYLE_COUNT; style++) {
        expect(gameTextPlacement(style)).not.toBeNull();
      }
    });

    it('style 1 is the gold Pricedown mission title, right-aligned near the bottom right', () => {
      const placement = gameTextPlacement(1)!;
      expect(placement.align).toBe('right');
      expect(placement.font).toBe('pricedown');
      expect(placement.yAnchor).toBe('bottom');
      expect(placement.x).toBe(GAME_TEXT_GRID.width - 20);
      expect(placement.y).toBe(GAME_TEXT_GRID.height - 115);
      expect(placement.color).toBe(0x906210);
    });

    it('style 2 is the big gothic WASTED look, centred and faded in', () => {
      const placement = gameTextPlacement(2)!;
      expect(placement.align).toBe('center');
      expect(placement.font).toBe('gothic');
      expect(placement.scale).toBe(2.1);
      expect(placement.entrance).toBe('fade');
      expect(placement.color).toBe(0xe1e1e1);
    });

    it('style 4 sits higher than style 3 and wraps narrower', () => {
      const lower = gameTextPlacement(3)!;
      const higher = gameTextPlacement(4)!;
      expect(higher.y).toBeLessThan(lower.y);
      expect(higher.wrapWidth).toBe(350);
      expect(lower.wrapWidth).toBe(500);
      expect(lower.font).toBe('menu');
    });

    it('style 5 slides in from the right and style 6 is the light-blue top banner', () => {
      expect(gameTextPlacement(5)!.entrance).toBe('slide');
      const top = gameTextPlacement(6)!;
      expect(top.yAnchor).toBe('top');
      expect(top.y).toBe(60);
      expect(top.color).toBe(0xaccbf1);
      expect(top.font).toBe('pricedown');
    });
  });
});

describe('GameTextStore', () => {
  describe('negative cases', () => {
    it('drops styles outside 0-6', () => {
      const store = new GameTextStore({ now: null });
      expect(store.show(event({ Style: 7 }), 0)).toBe(false);
      expect(store.show(event({ Style: -1 }), 0)).toBe(false);
      expect(store.visible(0)).toStrictEqual([]);
    });

    it('an empty text or a non-positive time clears the slot instead of showing', () => {
      const store = new GameTextStore({ now: null });
      store.show(event({ Style: 3 }), 0);
      expect(store.show(event({ Style: 3, Text: '' }), 10)).toBe(true);
      expect(store.visible(10)).toStrictEqual([]);

      store.show(event({ Style: 3 }), 20);
      store.show(event({ Style: 3, Time: 0 }), 30);
      expect(store.visible(30)).toStrictEqual([]);
    });

    it('expires an entry once its time elapsed (inclusive at the deadline)', () => {
      const store = new GameTextStore({ now: null });
      store.show(event({ Time: 500 }), 1000);
      expect(store.visible(1499)).toHaveLength(1);
      expect(store.visible(1500)).toStrictEqual([]);
      expect(store.msUntilNextExpiry(1500)).toBeNull();
    });

    it('clear drops every slot', () => {
      const store = new GameTextStore({ now: null });
      store.show(event({ Style: 0 }), 0);
      store.show(event({ Style: 6 }), 0);
      store.clear();
      expect(store.visible(0)).toStrictEqual([]);
    });
  });

  describe('positive cases', () => {
    it('keeps one entry per style — a new text in the same style replaces it', () => {
      const store = new GameTextStore({ now: null });
      store.show(event({ Style: 3, Text: 'first', Time: 5000 }), 0);
      store.show(event({ Style: 3, Text: 'second', Time: 100 }), 50);
      const live = store.visible(50);
      expect(live).toHaveLength(1);
      expect(live[0].text).toBe('second');
      expect(live[0].expiresAt).toBe(150); // the replacement's own timer, not the first one's
    });

    it('lets different styles coexist, ordered by style', () => {
      const store = new GameTextStore({ now: null });
      store.show(event({ Style: 6, Text: 'top' }), 0);
      store.show(event({ Style: 1, Text: 'title' }), 0);
      store.show(event({ Style: 3, Text: 'mid' }), 0);
      expect(store.visible(0).map((entry) => entry.style)).toStrictEqual([1, 3, 6]);
    });

    it('parses colour runs with the slot colour as the base', () => {
      const store = new GameTextStore({ now: null });
      store.show(event({ Style: 3, Text: 'plain ~r~red' }), 0);
      const [entry] = store.visible(0);
      expect(entry.runs).toStrictEqual([
        { color: 0x906210, kind: 'text', text: 'plain ' },
        { color: NAMED_TEXT_COLORS.r, kind: 'text', text: 'red' },
      ]);
      expect(entry.placement).toBe(gameTextPlacement(3));
      expect(entry.shownAt).toBe(0);
    });

    it('reports the delay until the soonest expiry for the HUD redraw timer', () => {
      const store = new GameTextStore({ now: null });
      store.show(event({ Style: 0, Time: 4000 }), 0);
      store.show(event({ Style: 5, Time: 1000 }), 0);
      expect(store.msUntilNextExpiry(0)).toBe(1000);
      expect(store.msUntilNextExpiry(1000)).toBe(3000);
      expect(store.msUntilNextExpiry(2500)).toBe(1500);
    });

    it('uses the injected clock when no timestamp is passed', () => {
      let now = 100;
      const store = new GameTextStore({ now: (): number => now });
      store.show(event({ Time: 50 }));
      expect(store.visible()).toHaveLength(1);
      now = 150;
      expect(store.visible()).toStrictEqual([]);
    });
  });
});
