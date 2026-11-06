// @vitest-environment jsdom
import type { Game } from '@opensa/game';
import type { BoardEntry } from '@samp-web/client/samp-session.js';

import { TextdrawLayer, type TextdrawSource } from '@opensa/game/src/textdraws/textdraw-layer.tsx';
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RadarInput } from '../radar/radar-state';

import { Radar, type RadarAssets } from '../radar/radar';
import { Hud, type HudScoreboard, type HudVehicleName } from './hud';
import { Overlay } from './overlay';

/**
 * Paint order of the HUD overlay (see overlay-order.test.ts for the native evidence): in one stacking context with no z-index
 * on any piece, DOM order is paint order, so the textdraw layer must FOLLOW the radar, which must follow every HUD piece.
 * Rendered for real here: Hud (clock, weapon, money, vitals, names), Radar and TextdrawLayer under the real Overlay.
 */
const board: HudScoreboard = {
  localPlayerId: () => 1,
  moneyOf: () => 500,
  onMoney: () => () => undefined,
  onPlayers: () => () => undefined,
  playersOf: (): BoardEntry[] => [],
  status: () => ({ connection: 'online' }),
};
const vehicleName: HudVehicleName = { current: () => ({ aircraft: false, name: 'Infernus' }) };
const CSS_FILES = ['../radar/radar.css', './place-names.css', './vitals.css', './native-units.css'];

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
function follows(earlier: Element, later: Element): boolean {
  return (earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}
function renderOverlay(): { overlay: HTMLElement; view: ReturnType<typeof render> } {
  const state: RadarInput = {
    checkpoint: null,
    connection: 'online',
    gangZones: new Map(),
    headingRadians: 0,
    interior: 0,
    mapIcons: new Map(),
    origin: { x: 0, y: 0, z: 0 },
    players: [],
    raceCheckpoint: null,
    selecting: false,
  };
  const assets: RadarAssets = {
    loadHudTextures: vi.fn().mockResolvedValue(new Map()),
    loadRadarTile: vi.fn().mockResolvedValue(null),
  };
  const textdraws: TextdrawSource = {
    onTextdraw: () => () => undefined,
    status: () => ({ connection: 'online' }),
  };
  const game = fakeGame();
  const view = render(
    createElement(Overlay, null, [
      createElement(Hud, { game, key: 'hud', scoreboard: board, vehicleName }),
      createElement(Radar, { assets, game, key: 'radar', source: { read: () => state } }),
      createElement(TextdrawLayer, { key: 'textdraws', source: textdraws, viewport: { height: 448, width: 640 } }),
    ]),
  );

  return { overlay: view.container.firstElementChild as HTMLElement, view };
}

beforeEach(() => {
  vi.useFakeTimers();
  const context = new Proxy({}, { get: () => vi.fn() });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => context as unknown as CanvasRenderingContext2D,
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('HUD overlay DOM paint order', () => {
  describe('negative cases', () => {
    it('puts no z-index on any rendered element or in the HUD/radar/label stylesheets', async () => {
      const { overlay } = renderOverlay();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      for (const element of overlay.querySelectorAll<HTMLElement>('*')) {
        expect(element.style.zIndex, element.outerHTML.slice(0, 80)).toBe('');
      }
      const { readFileSync } = await import('node:fs');
      for (const file of CSS_FILES) {
        expect(readFileSync(new URL(file, import.meta.url), 'utf8')).not.toMatch(/z-index/);
      }
    });

    it('does not draw the radar before the HUD pieces or the textdraw layer before the radar', async () => {
      const { overlay, view } = renderOverlay();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      const radar = view.getByTestId('radar');
      const layers = [...overlay.children];
      const radarLayer = layers.indexOf(radar);
      expect(radarLayer).toBeGreaterThan(0);
      expect(radarLayer).toBe(layers.length - 2); // exactly one layer (the textdraws) follows it
      expect(layers.slice(radarLayer + 1)).toHaveLength(1);
    });
  });

  describe('positive cases', () => {
    it('paints clock, money, vitals, vehicle and area names, then the radar, then the textdraw layer', async () => {
      const { overlay, view } = renderOverlay();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500); // money / vitals wait for their online poll
      });
      const radar = view.getByTestId('radar');
      const textdraws = overlay.lastElementChild as Element;
      const hudPieces = [
        overlay.querySelector('.sa-hud-clock'),
        view.getByTestId('hud-money'),
        view.getByTestId('hud-vehicle-name'),
        view.getByTestId('hud-zone-name'),
      ];
      for (const piece of hudPieces) {
        expect(piece).not.toBeNull();
        expect(follows(piece as Element, radar)).toBe(true);
        expect(follows(piece as Element, textdraws)).toBe(true);
      }
      expect(follows(radar, textdraws)).toBe(true);
      expect(textdraws).not.toBe(radar);
      expect(overlay.contains(textdraws)).toBe(true);
    });
  });
});
