import type { ChatBubbleEvent } from '@samp-web/client/samp-session.js';

import { describe, expect, it } from 'vitest';

import { bubbleColorOf, ChatBubbleStore, withinDrawDistance } from './chat-bubble';

/** An RPC 59 SetPlayerChatBubble payload (colour 0x112233ff when packed). */
function eventOf(
  playerId: number,
  text: string,
  expireMs: number,
  overrides: Partial<ChatBubbleEvent> = {},
): ChatBubbleEvent {
  return {
    Col: { a: 0xff, b: 0x33, g: 0x22, r: 0x11 },
    DrawDistance: 50,
    ExpireTime: expireMs,
    PlayerID: playerId,
    Text: text,
    ...overrides,
  };
}

describe('ChatBubbleStore', () => {
  describe('negative cases', () => {
    it('get returns null for a player without a bubble', () => {
      const store = new ChatBubbleStore();

      expect(store.get(3, 1000)).toBeNull();
      expect(store.visible(1000).size).toBe(0);
    });

    it('an expired bubble reads null and is dropped on the way out', () => {
      const store = new ChatBubbleStore();
      store.set(eventOf(3, 'hello', 3000), 1000);

      expect(store.get(3, 3999)).not.toBeNull();
      expect(store.get(3, 4000)).toBeNull();
      expect(store.visible(1000).size).toBe(0); // dropped, even for an earlier clock
    });

    it('ExpireTime 0 is never visible', () => {
      const store = new ChatBubbleStore();
      store.set(eventOf(3, 'blink', 0), 1000);

      expect(store.get(3, 1000)).toBeNull();
    });

    it('withinDrawDistance is false beyond the distance', () => {
      expect(withinDrawDistance({ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 0 }, 4.99)).toBe(false);
      expect(withinDrawDistance({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 10 }, 0)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('stores the text, packed colour, draw distance and expiry', () => {
      const store = new ChatBubbleStore();
      const bubble = store.set(eventOf(3, 'hello', 3000, { DrawDistance: 12.5 }), 1000);

      expect(bubble).toEqual({ color: 0x112233ff, drawDistance: 12.5, expireAtMs: 4000, text: 'hello' });
      expect(store.get(3, 2000)).toBe(bubble);
    });

    it('a new bubble replaces the player’s current one at once', () => {
      const store = new ChatBubbleStore();
      store.set(eventOf(3, 'first', 5000), 1000);
      store.set(eventOf(3, 'second', 500), 1100);

      expect(store.get(3, 1100)!.text).toBe('second');
      expect(store.get(3, 1600)).toBeNull(); // the replacement's (shorter) expiry rules
    });

    it('visible prunes expired bubbles and returns the live ones by player id', () => {
      const store = new ChatBubbleStore();
      store.set(eventOf(3, 'short', 1000), 1000);
      store.set(eventOf(4, 'long', 5000), 1000);

      const live = store.visible(2500);
      expect([...live.keys()]).toEqual([4]);
      expect(live.get(4)!.text).toBe('long');
      expect(store.get(3, 2500)).toBeNull();
    });

    it('remove and clear forget bubbles', () => {
      const store = new ChatBubbleStore();
      store.set(eventOf(3, 'a', 5000), 1000);
      store.set(eventOf(4, 'b', 5000), 1000);
      store.remove(3);
      expect(store.get(3, 1000)).toBeNull();
      expect(store.get(4, 1000)).not.toBeNull();

      store.clear();
      expect(store.visible(1000).size).toBe(0);
    });

    it('bubbleColorOf packs 0xRRGGBBAA as an unsigned value', () => {
      expect(bubbleColorOf({ a: 0xff, b: 0x80, g: 0x00, r: 0xff })).toBe(0xff0080ff);
      expect(bubbleColorOf({ a: 0x00, b: 0x00, g: 0x00, r: 0x00 })).toBe(0);
    });

    it('withinDrawDistance is inclusive at the boundary and symmetric', () => {
      expect(withinDrawDistance({ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 0 }, 5)).toBe(true);
      expect(withinDrawDistance({ x: 3, y: 4, z: 0 }, { x: 0, y: 0, z: 0 }, 5)).toBe(true);
      expect(withinDrawDistance({ x: 1, y: 2, z: 3 }, { x: 1, y: 2, z: 3 }, 0)).toBe(true);
    });
  });
});
