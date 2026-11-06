// @vitest-environment jsdom
import type { Game } from '@opensa/game';

import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type DebugActions, DebugOverlay } from './debug-overlay';

/** Every action is a spy; value getters return plain numbers/objects so the overlay's initial state computes. */
const spies = new Map<string, unknown>();

function fakeActions(): DebugActions {
  spies.clear();

  return new Proxy({} as DebugActions, {
    get: (_target, name: string) => {
      if (!spies.has(name)) {
        spies.set(
          name,
          vi.fn(() =>
            name === 'city' ? 'ls' : name === 'vehicleModels' ? [] : name === 'playerCoords' ? [0, 0, 0] : 0,
          ),
        );
      }

      return spies.get(name);
    },
  });
}

const fakeGame = { events: { on: () => () => undefined } } as unknown as Game;

function pressF2(): boolean {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'F2' });
  act(() => {
    window.dispatchEvent(event);
  });

  return event.defaultPrevented;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DebugOverlay F2 in the release build (__DEBUGGER_HIDE__ = true)', () => {
  describe('negative cases', () => {
    it('does not open the overlay on F2 (no panel, no DEBUG title, no menu)', () => {
      vi.stubGlobal('__DEBUGGER_HIDE__', true);
      const actions = fakeActions();
      const view = render(createElement(DebugOverlay, { actions, game: fakeGame, teleports: [] }));
      pressF2();
      expect(view.queryByText('DEBUG')).toBeNull();
      expect(view.queryByText(/Vehicles/)).toBeNull();
      expect(view.queryByText(/Position/)).toBeNull();
      expect(view.container.innerHTML).toBe('');
    });

    it('stays closed after repeated F2 presses and never calls spawn/teleport actions', () => {
      vi.stubGlobal('__DEBUGGER_HIDE__', true);
      const actions = fakeActions();
      const view = render(createElement(DebugOverlay, { actions, game: fakeGame, teleports: [] }));
      pressF2();
      pressF2();
      pressF2();
      expect(view.container.innerHTML).toBe('');
      expect(spies.get('spawnVehicle')).toBeUndefined(); // never even read, let alone called
    });

    it('leaves F2 un-prevented so the browser default is untouched', () => {
      vi.stubGlobal('__DEBUGGER_HIDE__', true);
      render(createElement(DebugOverlay, { actions: fakeActions(), game: fakeGame, teleports: [] }));
      expect(pressF2()).toBe(false);
    });
  });
});

describe('DebugOverlay F2 in the dev build (__DEBUGGER_HIDE__ = false) is unchanged', () => {
  describe('positive cases', () => {
    it('opens on F2 with the full menu and closes on a second F2', () => {
      vi.stubGlobal('__DEBUGGER_HIDE__', false);
      const view = render(createElement(DebugOverlay, { actions: fakeActions(), game: fakeGame, teleports: [] }));
      expect(pressF2()).toBe(true);
      expect(view.getByText('DEBUG')).toBeDefined();
      for (const label of [
        'Player',
        'Vehicles',
        'Time',
        'Atmosphere',
        'Camera',
        'Graphics',
        'ProcObj',
        'Weather',
        'Position',
        'Map',
      ]) {
        expect(view.getByText(new RegExp(`^${label}`)), label).toBeDefined();
      }
      pressF2();
      expect(view.queryByText('DEBUG')).toBeNull();
    });
  });
});
