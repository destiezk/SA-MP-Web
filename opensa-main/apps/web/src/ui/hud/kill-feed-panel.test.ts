import { DEATH_REASON, KillFeedStore } from '@opensa/game/plugins/mp/kill-feed';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { KillFeedPanel } from './kill-feed-panel';

const RED = { color: '#ff0000', name: 'Red_Killer' };
const BLUE = { color: '#0000ff', name: 'Blue_Victim' };

function render(store: KillFeedStore, nowMs = 0): string {
  return renderToStaticMarkup(createElement(KillFeedPanel, { lines: store.visible(nowMs) }));
}

describe('KillFeedPanel', () => {
  describe('negative cases', () => {
    it('renders nothing while the feed is empty', () => {
      expect(render(new KillFeedStore({ now: null }))).toBe('');
    });

    it('renders nothing once every line aged out', () => {
      const store = new KillFeedStore({ now: null });
      store.push({ killer: RED, reason: 24, victim: BLUE }, 0);
      expect(render(store, 60_000)).toBe('');
    });

    it('no longer starts at 30 % of the screen height, where the wanted-star row (142 units) is drawn', () => {
      const store = new KillFeedStore({ now: null });
      store.push({ killer: null, reason: 22, victim: { color: '#ff0000', name: 'ProSalman' } }, 0);
      expect(render(store)).not.toContain('top:30%');
    });

    it('caps a very long line to the screen width instead of letting it run off the left edge', () => {
      const store = new KillFeedStore({ now: null });
      store.push(
        { killer: { color: '#fff', name: 'A'.repeat(24) }, reason: 4, victim: { color: '#fff', name: 'B'.repeat(24) } },
        0,
      );
      const markup = render(store);
      expect(markup).toContain('max-width:calc(100vw - 32px)');
      expect(markup).toContain('text-overflow:ellipsis');
    });
  });

  describe('positive cases', () => {
    it('starts below the star row: 176 native units from the top', () => {
      const store = new KillFeedStore({ now: null });
      store.push({ killer: null, reason: 22, victim: { color: '#ff0000', name: 'ProSalman' } }, 0);
      expect(render(store)).toContain('top:calc(176 * var(--sa-uy))');
    });

    it('renders killer, weapon and victim with their colours', () => {
      const store = new KillFeedStore({ now: null });
      store.push({ killer: RED, reason: 24, victim: BLUE }, 0);
      const markup = render(store);
      expect(markup).toContain('Red_Killer');
      expect(markup).toContain('color:#ff0000');
      expect(markup).toContain('Desert Eagle');
      expect(markup).toContain('Blue_Victim');
      expect(markup).toContain('color:#0000ff');
    });

    it('renders a killer-less line as reason then victim', () => {
      const store = new KillFeedStore({ now: null });
      store.push({ killer: null, reason: DEATH_REASON.DROWNED, victim: BLUE }, 0);
      const markup = render(store);
      expect(markup).toContain('Drowned');
      expect(markup).toContain('Blue_Victim');
      expect(markup.indexOf('Drowned')).toBeLessThan(markup.indexOf('Blue_Victim'));
      expect(markup).not.toContain('Red_Killer');
    });

    it('lists lines oldest first (newest at the bottom)', () => {
      const store = new KillFeedStore({ now: null });
      store.push({ killer: RED, reason: 0, victim: { color: '#111111', name: 'First' } }, 0);
      store.push({ killer: RED, reason: 0, victim: { color: '#222222', name: 'Second' } }, 1);
      const markup = render(store, 1);
      expect(markup.indexOf('First')).toBeLessThan(markup.indexOf('Second'));
    });
  });
});
