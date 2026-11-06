// @vitest-environment jsdom
import type { MpConnectionState, MpConnectOptions, MpStatus } from '@opensa/game/plugins/mp/mp-connection';

import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type ConnectionSettings } from './connection-settings';
import { type ConnectionHandle, useMpConnect } from './use-mp-connect';

/** useMpConnect polls status() every 300 ms. */
const POLL_MS = 300;

/** The hook return as the harness last rendered it (every poll/attempt state update re-renders). */
let latest: ReturnType<typeof useMpConnect> | undefined;

interface StubState {
  connection: MpConnectionState;
  denial: null | string;
  detail: string;
}

function Harness({ mp, settings }: { mp: ConnectionHandle; settings: ConnectionSettings }): null {
  latest = useMpConnect(mp, settings);

  return null;
}

/** A controllable ConnectionHandle: connect resolves, status()/deniedReasonOf() read the mutable state. */
function stubHandle(state: StubState): {
  connect: ReturnType<typeof vi.fn<(options: MpConnectOptions) => Promise<void>>>;
  mp: ConnectionHandle;
  patch: (change: Partial<StubState>) => void;
} {
  const current = { ...state };
  const connect = vi.fn<(options: MpConnectOptions) => Promise<void>>().mockResolvedValue();
  const mp: ConnectionHandle = {
    connect,
    deniedReasonOf: (): null | string => current.denial,
    disconnect: (): void => undefined,
    status: (): MpStatus => ({
      connection: current.connection,
      detail: current.detail,
      players: 0,
      session: '',
    }),
  };

  return {
    connect,
    mp,
    patch: (change): void => {
      Object.assign(current, change);
    },
  };
}

const SETTINGS: ConnectionSettings = {
  address: '127.0.0.1:7777',
  bridgeUrl: 'ws://127.0.0.1:8765',
  connectionType: 'websocket',
  nickname: 'RetryTester',
  textEncoding: 'auto',
};

/** One act() per poll interval: updates inside a single act() are batched into one commit. */
async function advance(ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += POLL_MS) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(POLL_MS, ms - elapsed));
    });
  }
}

/** Mounts the hook, performs the initial connect and lets it settle. */
async function connectOnce(state: StubState): Promise<ReturnType<typeof stubHandle>> {
  const data = stubHandle(state);
  render(createElement(Harness, { mp: data.mp, settings: SETTINGS }));
  act(() => {
    latest?.connect();
  });
  await flush();

  return data;
}

/** Lets the connect promise chain (attempt → finally status read) settle. */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('useMpConnect initial-connect retry', () => {
  describe('negative cases', () => {
    it('never retries a structured "bad name or name in use" denial and surfaces the detail', async () => {
      const data = await connectOnce({ connection: 'closed', denial: null, detail: '' });
      data.patch({
        connection: 'closed',
        denial: 'bad name or name in use',
        detail: 'server denied: bad name or name in use',
      });
      await advance(POLL_MS);
      expect(latest?.error).toBe('server denied: bad name or name in use');
      expect(latest?.retrying).toBe(false);
      await advance(60_000);
      expect(data.connect).toHaveBeenCalledTimes(1);
      expect(latest?.retrying).toBe(false);
    });

    it('never retries a structured denial of another reason (version mismatch)', async () => {
      const data = await connectOnce({
        connection: 'closed',
        denial: 'version mismatch',
        detail: 'server denied: version mismatch',
      });
      await advance(POLL_MS);
      expect(latest?.error).toBe('server denied: version mismatch');
      expect(latest?.retrying).toBe(false);
      await advance(60_000);
      expect(data.connect).toHaveBeenCalledTimes(1);
      expect(latest?.retrying).toBe(false);
    });

    it('cancelRetries clears a scheduled retry completely', async () => {
      const data = await connectOnce({ connection: 'closed', denial: null, detail: 'server disconnected' });
      await advance(POLL_MS);
      expect(latest?.retrying).toBe(true);
      act(() => {
        latest?.cancelRetries();
      });
      expect(latest?.retrying).toBe(false);
      expect(latest?.error).toBe('');
      await advance(30_000);
      expect(data.connect).toHaveBeenCalledTimes(1);
      expect(latest?.retrying).toBe(false);
      expect(latest?.error).toBe('');
    });
  });

  describe('positive cases', () => {
    it('keeps the bounded retry schedule for a plain server-disconnected refusal with a null denial', async () => {
      const data = await connectOnce({ connection: 'closed', denial: null, detail: 'server disconnected' });
      await advance(POLL_MS);
      expect(latest?.retrying).toBe(true);
      await advance(6_000 + POLL_MS); // RETRY_DELAY_MS
      expect(data.connect).toHaveBeenCalledTimes(2);
      await advance(POLL_MS);
      expect(latest?.retrying).toBe(true);
      await advance(6_000 + POLL_MS);
      expect(data.connect).toHaveBeenCalledTimes(3);
      await advance(POLL_MS);
      await advance(6_000 + POLL_MS);
      expect(data.connect).toHaveBeenCalledTimes(4);
      await advance(POLL_MS);
      expect(latest?.retrying).toBe(false);
      expect(latest?.error).toBe('Connection refused after 3 retries. Check the nickname or try again later.');
      await advance(60_000);
      expect(data.connect).toHaveBeenCalledTimes(4);
    });
  });
});
