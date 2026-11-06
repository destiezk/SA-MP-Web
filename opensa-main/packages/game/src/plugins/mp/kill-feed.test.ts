import { describe, expect, it } from 'vitest';

import {
  DEATH_REASON,
  KILL_FEED_LINE_MS,
  KILL_FEED_MAX_LINES,
  type KillFeedPush,
  KillFeedStore,
  weaponNameOf,
} from './kill-feed';

const RED = { color: '#ff0000', name: 'red' };
const BLUE = { color: '#0000ff', name: 'blue' };

function kill(partial: Partial<KillFeedPush> = {}): KillFeedPush {
  return { killer: RED, reason: 24, victim: BLUE, ...partial };
}

describe('weaponNameOf', () => {
  describe('negative cases', () => {
    it('reads unknown ids as Unknown', () => {
      expect(weaponNameOf(47)).toBe('Unknown');
      expect(weaponNameOf(-1)).toBe('Unknown');
      expect(weaponNameOf(1000)).toBe('Unknown');
    });
  });

  describe('positive cases', () => {
    it('names every SA-MP weapon id 0-46', () => {
      for (let id = 0; id <= 46; id++) {
        expect(weaponNameOf(id)).not.toBe('Unknown');
      }
      expect(weaponNameOf(0)).toBe('Fist');
      expect(weaponNameOf(24)).toBe('Desert Eagle');
      expect(weaponNameOf(34)).toBe('Sniper Rifle');
      expect(weaponNameOf(46)).toBe('Parachute');
    });

    it('names the special death reasons', () => {
      expect(weaponNameOf(DEATH_REASON.VEHICLE)).toBe('Vehicle');
      expect(weaponNameOf(DEATH_REASON.HELICOPTER_BLADES)).toBe('Helicopter Blades');
      expect(weaponNameOf(DEATH_REASON.EXPLOSION)).toBe('Explosion');
      expect(weaponNameOf(DEATH_REASON.DROWNED)).toBe('Drowned');
      expect(weaponNameOf(DEATH_REASON.COLLISION)).toBe('Collision');
      expect(weaponNameOf(DEATH_REASON.UNKNOWN)).toBe('Suicide');
    });
  });
});

describe('KillFeedStore', () => {
  describe('negative cases', () => {
    it('starts empty and reports no expiry', () => {
      const store = new KillFeedStore({ now: null });
      expect(store.visible(0)).toStrictEqual([]);
      expect(store.msUntilNextExpiry(0)).toBeNull();
    });

    it('ages a line out after its lifetime (inclusive at the deadline)', () => {
      const store = new KillFeedStore({ now: null });
      store.push(kill(), 1000);
      expect(store.visible(1000 + KILL_FEED_LINE_MS - 1)).toHaveLength(1);
      expect(store.visible(1000 + KILL_FEED_LINE_MS)).toStrictEqual([]);
    });

    it('clear drops every line', () => {
      const store = new KillFeedStore({ now: null });
      store.push(kill(), 0);
      store.push(kill(), 0);
      store.clear();
      expect(store.visible(0)).toStrictEqual([]);
    });
  });

  describe('positive cases', () => {
    it('keeps only the last five lines, oldest first', () => {
      const store = new KillFeedStore({ now: null });
      for (let i = 0; i < KILL_FEED_MAX_LINES + 2; i++) {
        store.push(kill({ reason: i }), i);
      }
      const live = store.visible(10);
      expect(live).toHaveLength(KILL_FEED_MAX_LINES);
      expect(live.map((line) => line.reason)).toStrictEqual([2, 3, 4, 5, 6]);
      expect(live.map((line) => line.id)).toStrictEqual([3, 4, 5, 6, 7]); // monotonic keys
    });

    it('precomputes the weapon name and the timing per line', () => {
      const store = new KillFeedStore({ now: null });
      const line = store.push(kill({ reason: DEATH_REASON.EXPLOSION }), 500);
      expect(line).toStrictEqual({
        expiresAt: 500 + KILL_FEED_LINE_MS,
        id: 1,
        killer: RED,
        reason: DEATH_REASON.EXPLOSION,
        shownAt: 500,
        victim: BLUE,
        weapon: 'Explosion',
      });
      expect(store.msUntilNextExpiry(500)).toBe(KILL_FEED_LINE_MS);
      expect(store.msUntilNextExpiry(2500)).toBe(KILL_FEED_LINE_MS - 2000);
    });

    it('carries a null killer for suicides / world deaths', () => {
      const store = new KillFeedStore({ now: null });
      const line = store.push(kill({ killer: null, reason: DEATH_REASON.UNKNOWN }), 0);
      expect(line.killer).toBeNull();
      expect(line.weapon).toBe('Suicide');
    });

    it('uses the injected clock when no timestamp is passed', () => {
      let now = 0;
      const store = new KillFeedStore({ now: (): number => now });
      store.push(kill());
      now = KILL_FEED_LINE_MS;
      expect(store.visible()).toStrictEqual([]);
    });
  });
});
