// @vitest-environment jsdom
import type { MpStatus } from '@opensa/game/plugins/mp/mp-connection';

import { MpConnection } from '@opensa/game/plugins/mp/mp-connection';
import { act, cleanup, render } from '@testing-library/react';
import { createElement, Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type MultiplayerHandle, MultiplayerPanel } from './multiplayer-panel';

/** useMpConnect polls status() every 300 ms and passes the result to setState: an unstable identity re-renders the panel each poll. */
const POLL_MS = 300;

/** One act() per poll interval: updates inside a single act() are batched into one commit and would hide the per-poll renders. */
async function advance(ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += POLL_MS) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(POLL_MS, ms - elapsed));
    });
  }
}

function mount(mp: MultiplayerHandle): { commits: () => number } {
  let commits = 0;
  render(
    createElement(
      Profiler,
      {
        id: 'panel',
        onRender: () => {
          commits++;
        },
      },
      createElement(MultiplayerPanel, { mp, paused: false }),
    ),
  );

  return { commits: () => commits };
}

/** The real `MpConnection` in worker mode (the browser path) over a controllable facade status. */
function workerBackedConnection(): { connection: MpConnection; patch: (change: Partial<MpStatus>) => void } {
  const connection = new MpConnection();
  let status: MpStatus = { connection: 'online', detail: '', players: 12, session: 'spawned' };
  (connection as unknown as { worker: unknown }).worker = { status: () => status };

  return {
    connection,
    patch: (change): void => {
      status = { ...status, ...change };
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
  HTMLElement.prototype.scrollTo = vi.fn();
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('MultiplayerPanel while connected and idle', () => {
  describe('negative cases', () => {
    it('a status handle that returns a fresh object each poll DOES re-render the panel every poll (the mechanism)', async () => {
      const state: MpStatus = { connection: 'online', detail: '', players: 12, session: 'spawned' };
      const view = mount({
        chat: () => undefined,
        connect: async () => undefined,
        disconnect: () => undefined,
        onChat: () => () => undefined,
        status: () => ({ ...state }),
      });
      await advance(100);
      const settled = view.commits();
      await advance(POLL_MS * 10);
      expect(view.commits() - settled).toBeGreaterThanOrEqual(8);
    });
  });

  describe('positive cases', () => {
    it('does not re-render at all over ten polls when the connection status did not change', async () => {
      const { connection } = workerBackedConnection();
      const view = mount(connection);
      await advance(100);
      const settled = view.commits();
      await advance(POLL_MS * 10);
      expect(view.commits()).toBe(settled);
    });

    it('re-renders for a real status change (at most twice: React re-renders once more before it bails out), then settles', async () => {
      const { connection, patch } = workerBackedConnection();
      const view = mount(connection);
      await advance(100);
      const settled = view.commits();
      patch({ players: 13 });
      await advance(POLL_MS * 3);
      const changed = view.commits() - settled;
      expect(changed).toBeGreaterThanOrEqual(1);
      expect(changed).toBeLessThanOrEqual(2);
      expect(document.body.textContent).toContain('13 online');
      await advance(POLL_MS * 10);
      expect(view.commits() - settled).toBe(changed);
      patch({ detail: 'server disconnected', connection: 'closed' });
      await advance(POLL_MS * 3);
      expect(document.body.textContent).toContain('closed · server disconnected');
    });
  });
});
