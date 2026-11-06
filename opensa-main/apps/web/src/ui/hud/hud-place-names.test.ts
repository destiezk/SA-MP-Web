// @vitest-environment jsdom
import type { Game } from '@opensa/game';
import type { NativeTextRenderFn, NativeTextRequest } from '@opensa/game/textdraws/native-text-render';
import type { SendGameText } from '@samp-web/netcode/index.js';

import { GameTextStore } from '@opensa/game/plugins/mp/game-text';
import { WidescreenState } from '@opensa/game/plugins/mp/widescreen';
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Hud, type HudGameText, type HudVehicleName } from './hud';

type Listener = (event: { name: string }) => void;

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
function fakeGame(initialZone: string): { game: Game; setZone: (name: string) => void } {
  const listeners = new Map<string, Listener>();
  const config = {
    fonts: { hud: { clock: 'x', zone: 'y' } },
    hud: {
      clock: { borderColor: '#000', borderWidth: 1, fontSize: 40 },
      zone: { borderColor: '#000', borderWidth: 1, color: '#fff', fontSize: 30 },
    },
  };
  const game = {
    events: {
      on: (type: string, callback: Listener): (() => void) => {
        listeners.set(type, callback);

        return () => listeners.delete(type);
      },
    },
    getConfig: () => config,
    getTime: () => 600,
    getZone: () => initialZone,
  } as unknown as Game;

  return { game, setZone: (name) => listeners.get('zone')?.({ name }) };
}
function fakeGameText(): { push: (event: SendGameText) => void; surface: HudGameText } {
  const callbacks = new Set<(event: SendGameText) => void>();
  const store = new GameTextStore({ now: null });

  return {
    push: (event) => callbacks.forEach((callback) => callback(event)),
    surface: {
      onGameText: (callback) => {
        callbacks.add(callback);

        return () => callbacks.delete(callback);
      },
      store,
    },
  };
}
function opacityOf(view: ReturnType<typeof render>, testId: string): number {
  return Number(view.getByTestId(testId).style.opacity || 0);
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Hud area and vehicle names', () => {
  describe('negative cases', () => {
    it('shows no area name and no vehicle name for a player in no zone and on foot', async () => {
      const view = render(createElement(Hud, { game: fakeGame('').game }));
      await advance(2000);
      expect(opacityOf(view, 'hud-zone-name')).toBe(0);
      expect(opacityOf(view, 'hud-vehicle-name')).toBe(0);
    });

    it('drops the vehicle name as soon as the surface reports no vehicle, and shows it again on re-entry', async () => {
      let current: ReturnType<HudVehicleName['current']> = { aircraft: false, name: 'Infernus' };
      const vehicleName: HudVehicleName = { current: () => current };
      const view = render(createElement(Hud, { game: fakeGame('').game, vehicleName }));
      await advance(1500);
      expect(opacityOf(view, 'hud-vehicle-name')).toBe(1);
      current = null;
      await advance(150); // the poll reads null; React commits at the end of the act
      await advance(50); // the label's next animation frame
      expect(opacityOf(view, 'hud-vehicle-name')).toBe(0);
      current = { aircraft: false, name: 'Infernus' };
      await advance(150);
      await advance(500);
      expect(opacityOf(view, 'hud-vehicle-name')).toBeGreaterThan(0.3);
    });

    it('draws neither label while script widescreen is on, even with a zone and a vehicle', async () => {
      const state = new WidescreenState();
      state.set(true);
      const vehicleName: HudVehicleName = { current: () => ({ aircraft: false, name: 'Infernus' }) };
      const view = render(createElement(Hud, { game: fakeGame('Los Santos').game, vehicleName, widescreen: state }));
      await advance(2000);
      expect(opacityOf(view, 'hud-zone-name')).toBe(0);
      expect(opacityOf(view, 'hud-vehicle-name')).toBe(0);
    });

    it('hides a label that is up when widescreen starts and resumes the frozen fade when it ends', async () => {
      const state = new WidescreenState();
      const view = render(createElement(Hud, { game: fakeGame('Los Santos').game, widescreen: state }));
      await advance(1500);
      expect(opacityOf(view, 'hud-zone-name')).toBe(1);
      act(() => state.set(true));
      await advance(5000); // longer than the whole label: a frozen machine must not have run out
      expect(opacityOf(view, 'hud-zone-name')).toBe(0);
      act(() => state.set(false));
      await advance(100);
      expect(opacityOf(view, 'hud-zone-name')).toBe(1);
    });

    it('still hides the area name in an aircraft whose name text is missing, and draws no vehicle name', async () => {
      const vehicleName: HudVehicleName = { current: () => ({ aircraft: true, name: null }) };
      const view = render(createElement(Hud, { game: fakeGame('Los Santos').game, vehicleName }));
      await advance(1500);
      expect(opacityOf(view, 'hud-zone-name')).toBe(0);
      expect(opacityOf(view, 'hud-vehicle-name')).toBe(0);
      expect(view.getByTestId('hud-vehicle-name').textContent).toBe('');
    });

    it('hides the area name in an aircraft while the vehicle name shows', async () => {
      const vehicleName: HudVehicleName = { current: () => ({ aircraft: true, name: 'Shamal' }) };
      const view = render(createElement(Hud, { game: fakeGame('Los Santos').game, vehicleName }));
      await advance(1500);
      expect(opacityOf(view, 'hud-zone-name')).toBe(0);
      expect(opacityOf(view, 'hud-vehicle-name')).toBe(1);
    });

    it('does not show the area name while a bottom-right game text is up, but does for a middle one', async () => {
      const text = fakeGameText();
      const view = render(createElement(Hud, { game: fakeGame('Los Santos').game, gameText: text.surface }));
      act(() => text.push({ Style: 1, Text: 'Mission', Time: 6000 }));
      await advance(2000);
      expect(opacityOf(view, 'hud-zone-name')).toBe(0);
      cleanup();
      const other = fakeGameText();
      const second = render(createElement(Hud, { game: fakeGame('Los Santos').game, gameText: other.surface }));
      act(() => other.push({ Style: 0, Text: 'Passed', Time: 6000 }));
      await advance(1500);
      expect(opacityOf(second, 'hud-zone-name')).toBe(1);
    });
  });

  describe('positive cases', () => {
    it('shows the zone the player is in on mount and the next zone after the first label ended', async () => {
      const { game, setZone } = fakeGame('Ganton');
      const view = render(createElement(Hud, { game }));
      await advance(1500);
      expect(view.getByTestId('hud-zone-name').textContent).toBe('Ganton');
      expect(opacityOf(view, 'hud-zone-name')).toBe(1);
      act(() => setZone('Idlewood'));
      await advance(3000);
      expect(view.getByTestId('hud-zone-name').textContent).toBe('Idlewood');
      expect(opacityOf(view, 'hud-zone-name')).toBeGreaterThan(0);
    });

    it('draws both labels in the configured zone font followed by the Cyrillic-capable PRICEDOWN stack', async () => {
      const view = render(createElement(Hud, { game: fakeGame('Los Santos').game }));
      await advance(100);
      for (const testId of ['hud-zone-name', 'hud-vehicle-name']) {
        const family = view.getByTestId(testId).style.fontFamily;
        expect(family).toMatch(/^['"]?y['"]?,/);
        expect(family).toContain('Impact');
        expect(family).toContain('Noto Sans');
      }
    });

    it('shows the vehicle name once a vehicle surface reports a vehicle', async () => {
      const vehicleName: HudVehicleName = { current: () => ({ aircraft: false, name: 'Infernus' }) };
      const view = render(createElement(Hud, { game: fakeGame('').game, vehicleName }));
      await advance(1500);
      expect(view.getByTestId('hud-vehicle-name').textContent).toBe('Infernus');
      expect(opacityOf(view, 'hud-vehicle-name')).toBe(1);
    });
  });
});

describe('Hud area and vehicle name native atlas glyphs', () => {
  const GLYPHS = {
    height: 10,
    inkBottomPx: 8,
    lineHeightPx: 20,
    originX: 3,
    originY: 2,
    url: '',
    width: 50,
  };
  /** Answers one bitmap per request whose url carries the requested text (so switches are observable). */
  function fakeRenderer(answer: (request: NativeTextRequest) => boolean = () => true): NativeTextRenderFn {
    return (request) => {
      if (request.letterY === 0 || !answer(request)) return null; // the warm-up never draws
      const text = request.lines
        .map((line) => line.runs.map((run) => (run.kind === 'text' ? run.text : '')).join(''))
        .join('|');

      return { ...GLYPHS, url: `data:image/png;base64,${text}` };
    };
  }

  describe('negative cases', () => {
    it('a renderer that answers null keeps the web-font area name (no bitmap)', async () => {
      const view = render(
        createElement(Hud, { game: fakeGame('Ganton').game, nativeTextRenderer: fakeRenderer(() => false) }),
      );
      await advance(1500);
      expect(view.getByTestId('hud-zone-name').textContent).toBe('Ganton');
      expect(view.getByTestId('hud-zone-name').querySelector('img')).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('replaces the area name with the atlas bitmap of the machine’s PRINTED name', async () => {
      const view = render(createElement(Hud, { game: fakeGame('Ganton').game, nativeTextRenderer: fakeRenderer() }));
      await advance(1500);
      const img = view.getByTestId('hud-zone-name').querySelector('img');
      expect(img).not.toBeNull();
      expect(img?.getAttribute('src')).toBe('data:image/png;base64,Ganton');
      expect(view.getByTestId('hud-zone-name').textContent).toBe('');
    });

    it('switches the bitmap only when the fade machine switches: the old name fades out first', async () => {
      const { game, setZone } = fakeGame('Ganton');
      const view = render(createElement(Hud, { game, nativeTextRenderer: fakeRenderer() }));
      await advance(1500);
      act(() => setZone('Idlewood'));
      await advance(400); // inside the old label's switch fade-out: still the printed Ganton bitmap
      expect(view.getByTestId('hud-zone-name').querySelector('img')?.getAttribute('src')).toBe(
        'data:image/png;base64,Ganton',
      );
      await advance(3000); // switch completes, the new label fades in
      expect(view.getByTestId('hud-zone-name').querySelector('img')?.getAttribute('src')).toBe(
        'data:image/png;base64,Idlewood',
      );
    });

    it('anchors the area bitmap by its ink bottom (PrintStringFromBottom grows upward)', async () => {
      const view = render(createElement(Hud, { game: fakeGame('Ganton').game, nativeTextRenderer: fakeRenderer() }));
      await advance(1500);
      const img = view.getByTestId('hud-zone-name').querySelector('img');
      expect(img?.style.top).toBe('-2px'); // inkBottomPx(8) - height(10)
      expect(img?.style.left).toBe('-3px');
    });
  });
});
