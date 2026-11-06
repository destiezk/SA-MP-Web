// @vitest-environment jsdom
import type { Game } from '@opensa/game';
import type { NativeTextRenderFn, NativeTextRequest } from '@opensa/game/textdraws/native-text-render';
import type { BoardEntry } from '@samp-web/client/samp-session.js';

import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Hud, type HudScoreboard } from './hud';

const BOARD: BoardEntry[] = [
  { color: 0xff0000ff, id: 1, isNpc: false, name: 'Me', ping: 40, score: 3 },
  { color: 0x00ff00ff, id: 2, isNpc: false, name: 'Other', ping: 60, score: 1 },
];

function fakeBoard(connection: 'closed' | 'connecting' | 'online' = 'online'): HudScoreboard & {
  playersOf: ReturnType<typeof vi.fn<() => BoardEntry[]>>;
} {
  return {
    localPlayerId: () => 1,
    moneyOf: () => 0,
    onMoney: () => () => undefined,
    onPlayers: () => () => undefined,
    playersOf: vi.fn<() => BoardEntry[]>(() => BOARD),
    serverName: () => 'Test Server',
    status: () => ({ connection }),
  };
}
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
    getZone: () => '',
  } as unknown as Game;
}
function mount(scoreboard: HudScoreboard | null, extra: Record<string, unknown> = {}): ReturnType<typeof render> {
  return render(createElement(Hud, { game: fakeGame(), scoreboard, ...extra }));
}
function press(type: 'keydown' | 'keyup', init: KeyboardEventInit = {}, target: EventTarget = window): KeyboardEvent {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, key: 'Tab', ...init });
  act(() => {
    target.dispatchEvent(event);
  });

  return event;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Hud hold-Tab scoreboard', () => {
  describe('negative cases', () => {
    it('leaves Tab alone and shows no board while offline', () => {
      const view = mount(fakeBoard('closed'));
      const event = press('keydown');
      expect(event.defaultPrevented).toBe(false);
      expect(view.queryByTestId('scoreboard')).toBeNull();
    });

    it('leaves Tab alone when there is no multiplayer surface at all', () => {
      const view = mount(null);
      expect(press('keydown').defaultPrevented).toBe(false);
      expect(view.queryByTestId('scoreboard')).toBeNull();
    });

    it('does not trap Tab or cover the pause menu while paused (focus must reach "Continue")', () => {
      document.body.insertAdjacentHTML('beforeend', '<div class="sa-overlay"><button>Continue</button></div>');
      const view = mount(fakeBoard());
      const event = press('keydown');
      expect(event.defaultPrevented).toBe(false);
      expect(view.queryByTestId('scoreboard')).toBeNull();
    });

    it('does not trap Tab while the Click-to-play prompt is up and the pointer is not locked', () => {
      document.body.insertAdjacentHTML('beforeend', '<button class="sa-capture">Click to play</button>');
      mount(fakeBoard());
      expect(press('keydown').defaultPrevented).toBe(false);
    });

    it('ignores other keys', () => {
      const view = mount(fakeBoard());
      press('keydown', { code: 'KeyT', key: 't' });
      expect(view.queryByTestId('scoreboard')).toBeNull();
    });

    it('does not rebuild or re-read the board on key auto-repeat', () => {
      const board = fakeBoard();
      mount(board);
      press('keydown');
      press('keydown', { repeat: true });
      press('keydown', { repeat: true });
      expect(board.playersOf).toHaveBeenCalledTimes(1);
    });

    it('does not stay open when the Tab keyup is swallowed by a focused input (chat, dialog)', () => {
      const view = mount(fakeBoard());
      const input = document.createElement('input');
      input.addEventListener('keyup', (event) => event.stopPropagation());
      document.body.append(input);
      press('keydown');
      expect(view.queryByTestId('scoreboard')).not.toBeNull();
      press('keyup', {}, input);
      expect(view.queryByTestId('scoreboard')).toBeNull();
    });

    it('does not stay open when the window loses focus while Tab is held', () => {
      const view = mount(fakeBoard());
      press('keydown');
      expect(view.queryByTestId('scoreboard')).not.toBeNull();
      act(() => {
        window.dispatchEvent(new Event('blur'));
      });
      expect(view.queryByTestId('scoreboard')).toBeNull();
    });

    it('does not stay open when the page becomes hidden while Tab is held', () => {
      const view = mount(fakeBoard());
      press('keydown');
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(view.queryByTestId('scoreboard')).toBeNull();
    });

    it('drops the focus Tab left on the Click-to-play button after a scoreboard HOLD (next T / Space must not hit the button)', () => {
      document.body.insertAdjacentHTML('beforeend', '<button class="sa-capture">Click to play</button>');
      mount(fakeBoard());
      const button = document.querySelector<HTMLButtonElement>('.sa-capture');
      press('keydown');
      button?.focus();
      vi.advanceTimersByTime(400);
      press('keyup');
      expect(document.activeElement).toBe(document.body);
    });

    it('keeps the focus after a quick Tab TAP at the Click-to-play prompt (keyboard users must reach the button)', () => {
      document.body.insertAdjacentHTML('beforeend', '<button class="sa-capture">Click to play</button>');
      mount(fakeBoard());
      const button = document.querySelector<HTMLButtonElement>('.sa-capture');
      press('keydown');
      button?.focus();
      vi.advanceTimersByTime(50);
      press('keyup');
      expect(document.activeElement).toBe(button);
    });

    it('does not touch focus after a Tab hold during normal play', () => {
      mount(fakeBoard());
      const input = document.createElement('input');
      document.body.append(input);
      press('keydown');
      input.focus();
      vi.advanceTimersByTime(400);
      press('keyup');
      expect(document.activeElement).toBe(input);
    });

    it('removes its blur and visibilitychange listeners on unmount', () => {
      const add = vi.spyOn(document, 'addEventListener');
      const remove = vi.spyOn(document, 'removeEventListener');
      const view = mount(fakeBoard());
      const handler = add.mock.calls.find((call) => call[0] === 'visibilitychange')?.[1];
      expect(handler).toBeDefined();
      view.unmount();
      expect(remove.mock.calls.some((call) => call[0] === 'visibilitychange' && call[1] === handler)).toBe(true);
    });

    it('keeps the board open on a visibilitychange that does not hide the page', () => {
      const view = mount(fakeBoard());
      press('keydown');
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(view.queryByTestId('scoreboard')).not.toBeNull();
    });
  });

  describe('positive cases', () => {
    it('shows the board with the rows and server name and suppresses the browser focus cycle during play', () => {
      const view = mount(fakeBoard());
      const event = press('keydown');
      expect(event.defaultPrevented).toBe(true);
      expect(view.getByTestId('scoreboard').textContent).toContain('Test Server');
      expect(view.getByTestId('scoreboard').textContent).toContain('Other');
    });

    it('hides the board on the Tab keyup', () => {
      const view = mount(fakeBoard());
      press('keydown');
      press('keyup');
      expect(view.queryByTestId('scoreboard')).toBeNull();
    });

    it('still shows the board at the Click-to-play prompt (Tab keeps its default there)', () => {
      document.body.insertAdjacentHTML('beforeend', '<button class="sa-capture">Click to play</button>');
      const view = mount(fakeBoard());
      press('keydown');
      expect(view.queryByTestId('scoreboard')).not.toBeNull();
    });

    it('removes its window listeners on unmount', () => {
      const view = mount(fakeBoard());
      view.unmount();
      expect(press('keydown').defaultPrevented).toBe(false);
    });
  });
});

describe('Hud native atlas glyphs (clock / money)', () => {
  const GLYPHS = {
    height: 10,
    inkBottomPx: 8,
    lineHeightPx: 20,
    originX: 3,
    originY: 2,
    url: 'data:image/png;base64,AAA',
    width: 50,
  };
  /** Records every request; answers glyphs for everything but the zero-letterY warm-up request. */
  function fakeRenderer(answer: (request: NativeTextRequest) => null | typeof GLYPHS = () => GLYPHS): {
    calls: NativeTextRequest[];
    render: NativeTextRenderFn;
  } {
    const calls: NativeTextRequest[] = [];

    return {
      calls,
      render: (request) => {
        calls.push(request);

        return answer(request);
      },
    };
  }

  describe('negative cases', () => {
    it('keeps the web-font money and clock text while the renderer answers null (atlas loading/failed)', () => {
      const view = mount(fakeBoard(), { nativeTextRenderer: fakeRenderer(() => null).render });
      act(() => {
        vi.advanceTimersByTime(251); // the offline poll flips mpOnline on, mounting the money readout
      });
      expect(view.getByTestId('hud-money').textContent).toBe('$00000000');
      expect(view.container.querySelector('.sa-hud-clock')?.textContent).toBe('10:00');
      expect(view.container.querySelector('.sa-hud-money img')).toBeNull();
      expect(view.container.querySelector('.sa-hud-clock img')).toBeNull();
    });

    it('asks for no money bitmap while offline (the readout is gated on the connection anyway)', () => {
      const renderer = fakeRenderer();
      mount(null, { nativeTextRenderer: renderer.render });
      expect(
        renderer.calls.some((request) =>
          request.lines.some((line) => line.runs.some((run) => run.kind === 'text' && run.text.startsWith('$'))),
        ),
      ).toBe(false);
    });

    it('a null answer keeps the web font per surface: the clock falls back while money still draws native', () => {
      const renderer = fakeRenderer((request) =>
        request.lines.some((line) => line.runs.some((run) => run.kind === 'text' && run.text === '10:00'))
          ? null
          : GLYPHS,
      );
      const view = mount(fakeBoard(), { nativeTextRenderer: renderer.render });
      act(() => {
        vi.advanceTimersByTime(251); // the offline poll flips mpOnline on, arming the money line
      });
      expect(view.container.querySelector('.sa-hud-clock')?.textContent).toBe('10:00');
      expect(view.container.querySelector('.sa-hud-clock img')).toBeNull();
      expect(view.getByTestId('hud-money').querySelector('img')).not.toBeNull();
    });
  });

  describe('positive cases', () => {
    it('warms the renderer in an effect first: the warm-up request is the first call, before any drawn line', () => {
      const renderer = fakeRenderer();
      mount(fakeBoard(), { nativeTextRenderer: renderer.render });
      expect(renderer.calls.length).toBeGreaterThan(0);
      expect(renderer.calls[0]).toMatchObject({ letterY: 0, viewport: { height: 0, width: 0 } });
    });

    it('replaces the clock text with one atlas bitmap anchored at the same point', () => {
      const view = mount(fakeBoard(), { nativeTextRenderer: fakeRenderer().render });
      const img = view.container.querySelector('.sa-hud-clock img') as HTMLImageElement;
      expect(img.getAttribute('src')).toBe('data:image/png;base64,AAA');
      expect(img.style.left).toBe('-3px'); // -originX (the bitmap's baked-in right alignment)
      expect(img.style.top).toBe('-2px'); // -originY (quad top on the wrapper's native 22-unit top edge)
    });

    it('replaces the money text with the atlas bitmap once the session is online', () => {
      const view = mount(fakeBoard(), { nativeTextRenderer: fakeRenderer().render });
      act(() => {
        vi.advanceTimersByTime(251);
      });
      const money = view.getByTestId('hud-money');
      expect(money.querySelector('img')).not.toBeNull();
      expect(money.textContent).toBe('');
    });
  });
});
