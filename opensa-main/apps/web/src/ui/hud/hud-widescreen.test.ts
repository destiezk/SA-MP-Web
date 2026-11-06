// @vitest-environment jsdom
import type { Game, WeaponHudState } from '@opensa/game';

import {
  WIDESCREEN_BOTTOM_BAR_FRACTION,
  WIDESCREEN_TOP_BAR_FRACTION,
  WidescreenState,
} from '@opensa/game/plugins/mp/widescreen';
import { act, cleanup, render } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HiddenWhileWidescreen } from './hidden-while-widescreen';
import { Hud, type HudScoreboard, type HudVitals, type HudWanted } from './hud';

const CLOCK_CLASS = '.sa-hud-clock';

function fakeGame(): Game {
  const config = {
    fonts: { hud: { clock: 'x', zone: 'y' } },
    hud: {
      clock: { borderColor: '#000', borderWidth: 1, fontSize: 40 },
      zone: { borderColor: '#000', borderWidth: 1, color: '#fff', fontSize: 30 },
    },
  };

  return {
    events: { on: (): (() => void) => () => undefined },
    getConfig: () => config,
    getTime: () => 600,
    getZone: () => 'Idlewood',
  } as unknown as Game;
}
const board: HudScoreboard = {
  localPlayerId: () => 1,
  moneyOf: () => 500,
  onMoney: () => () => undefined,
  onPlayers: () => () => undefined,
  playersOf: () => [],
  status: () => ({ connection: 'online' }),
};
const wanted: HudWanted = { onWantedLevel: () => () => undefined, wantedLevelOf: () => 3 };
const vitals: HudVitals = { health: () => 80, isDead: () => false };
const AIMING_COLT: WeaponHudState = { aiming: true, clip: 7, name: 'COLT45', reloading: false, reserve: 21 };
const weapons = { hudState: (): WeaponHudState => AIMING_COLT };

function advanceStatusPoll(): void {
  act(() => {
    vi.advanceTimersByTime(300); // the money and vitals readouts wait for their online poll
  });
}
function mount(widescreen: null | WidescreenState): ReturnType<typeof render> {
  return render(createElement(Hud, { game: fakeGame(), scoreboard: board, vitals, wanted, weapons, widescreen }));
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('Hud script widescreen', () => {
  describe('negative cases', () => {
    it('shows no bars and the full HUD while widescreen is off or unsupplied', () => {
      for (const state of [null, new WidescreenState()]) {
        const view = mount(state);
        expect(view.queryByTestId('widescreen-top')).toBeNull();
        expect(view.queryByTestId('widescreen-bottom')).toBeNull();
        expect(view.container.querySelector(CLOCK_CLASS)).not.toBeNull();
        view.unmount();
      }
    });

    it('ignores repeated on toggles: one pair of bars, HUD stays hidden', () => {
      const state = new WidescreenState();
      const view = mount(state);
      act(() => {
        state.set(true);
        state.set(true);
      });
      expect(view.queryAllByTestId('widescreen-top')).toHaveLength(1);
      expect(view.queryAllByTestId('widescreen-bottom')).toHaveLength(1);
      expect(view.container.querySelector(CLOCK_CLASS)).toBeNull();
    });

    it('brings the HUD back and removes the bars on off and on reset (disconnect)', () => {
      const state = new WidescreenState();
      const view = mount(state);
      act(() => state.set(true));
      act(() => state.set(false));
      expect(view.queryByTestId('widescreen-top')).toBeNull();
      expect(view.container.querySelector(CLOCK_CLASS)).not.toBeNull();
      act(() => state.set(true));
      act(() => state.reset());
      expect(view.queryByTestId('widescreen-bottom')).toBeNull();
      expect(view.container.querySelector(CLOCK_CLASS)).not.toBeNull();
    });
  });

  describe('positive cases', () => {
    it('draws the native-sized bars and hides clock, money and stars while on', () => {
      const state = new WidescreenState();
      const view = mount(state);
      act(() => {
        vi.advanceTimersByTime(300); // the money readout waits for its online poll
      });
      expect(view.queryByTestId('hud-money')).not.toBeNull();
      expect(view.container.querySelector('.sa-hud-stars')).not.toBeNull();
      act(() => state.set(true));
      expect(view.getByTestId('widescreen-top').style.height).toBe(`${WIDESCREEN_TOP_BAR_FRACTION * 100}%`);
      expect(view.getByTestId('widescreen-bottom').style.height).toBe(`${WIDESCREEN_BOTTOM_BAR_FRACTION * 100}%`);
      expect(view.container.querySelector(CLOCK_CLASS)).toBeNull();
      expect(view.queryByTestId('hud-money')).toBeNull();
      expect(view.container.querySelector('.sa-hud-stars')).toBeNull();
    });

    it('starts with bars when widescreen is already on at mount', () => {
      const state = new WidescreenState();
      state.set(true);
      const view = mount(state);
      expect(view.queryByTestId('widescreen-top')).not.toBeNull();
    });
  });
});

describe('Hud widescreen HUD gating (each native-hidden element)', () => {
  const hidden: [string, (view: ReturnType<typeof render>) => Element | null][] = [
    ['clock', (view) => view.container.querySelector('.sa-hud-clock')],
    ['weapon icon and ammo', (view) => view.container.querySelector('.sa-hud-weapon')],
    ['health and armour bars', (view) => view.container.querySelector('.sa-hud-vitals')],
    ['money', (view) => view.queryByTestId('hud-money')],
    ['wanted stars', (view) => view.container.querySelector('.sa-hud-stars')],
    ['aiming crosshair', (view) => view.queryByTestId('hud-crosshair')],
  ];

  describe('negative cases', () => {
    it.each(hidden)('removes the %s while widescreen is on', (_name, find) => {
      const state = new WidescreenState();
      const view = mount(state);
      advanceStatusPoll();
      expect(find(view)).not.toBeNull();
      act(() => state.set(true));
      expect(find(view)).toBeNull();
    });

    it('keeps the bars and the place-name nodes mounted (label fade frozen at 0)', () => {
      const state = new WidescreenState();
      const view = mount(state);
      act(() => state.set(true));
      expect(view.queryByTestId('widescreen-top')).not.toBeNull();
      expect(view.queryByTestId('hud-zone-name')).not.toBeNull(); // label nodes stay mounted (their fade is frozen at 0)
    });
  });

  describe('positive cases', () => {
    it.each(hidden)('brings the %s back when widescreen ends', (_name, find) => {
      const state = new WidescreenState();
      const view = mount(state);
      advanceStatusPoll();
      act(() => state.set(true));
      act(() => state.set(false));
      expect(find(view)).not.toBeNull();
    });
  });
});

describe('WidescreenBars paint rules', () => {
  describe('negative cases', () => {
    it('never captures the pointer (clicks reach the canvas and the panels above)', () => {
      const state = new WidescreenState();
      state.set(true);
      const view = mount(state);
      expect(view.getByTestId('widescreen-top').style.pointerEvents).toBe('none');
      expect(view.getByTestId('widescreen-bottom').style.pointerEvents).toBe('none');
    });

    it('paints opaque black, edge to edge', () => {
      const state = new WidescreenState();
      state.set(true);
      const view = mount(state);
      for (const id of ['widescreen-top', 'widescreen-bottom']) {
        const bar = view.getByTestId(id);
        expect(bar.style.background).toBe('rgb(0, 0, 0)');
        expect([bar.style.left, bar.style.right]).toEqual(['0px', '0px']);
      }
    });
  });

  describe('positive cases', () => {
    it('are the first thing the HUD paints: GameText, labels and the rest draw over them (native order)', () => {
      const state = new WidescreenState();
      state.set(true);
      const view = mount(state);
      const top = view.getByTestId('widescreen-top');
      const bottom = view.getByTestId('widescreen-bottom');
      expect(view.container.firstElementChild).toBe(top);
      const later = view.getByTestId('hud-zone-name');
      expect(top.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(bottom.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });
});

describe('HiddenWhileWidescreen (radar gate)', () => {
  const radar = (): ReactElement => createElement('div', { 'data-testid': 'radar' });
  const gated = (state: null | WidescreenState): ReturnType<typeof render> =>
    render(createElement(HiddenWhileWidescreen, { children: radar(), widescreen: state }));

  describe('negative cases', () => {
    it('unmounts the radar while widescreen is on, including when it is already on at mount', () => {
      const state = new WidescreenState();
      state.set(true);
      expect(gated(state).queryByTestId('radar')).toBeNull();
    });

    it('unmounts a mounted radar when widescreen starts', () => {
      const state = new WidescreenState();
      const view = gated(state);
      act(() => state.set(true));
      expect(view.queryByTestId('radar')).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('shows the radar offline (no surface), off, and again after widescreen ends', () => {
      expect(gated(null).queryByTestId('radar')).not.toBeNull();
      cleanup();
      const state = new WidescreenState();
      const view = gated(state);
      expect(view.queryByTestId('radar')).not.toBeNull();
      act(() => state.set(true));
      act(() => state.set(false));
      expect(view.queryByTestId('radar')).not.toBeNull();
    });
  });
});
