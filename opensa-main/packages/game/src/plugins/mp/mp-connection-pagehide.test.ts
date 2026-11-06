import type { SampWorkerClientDeps, WorkerLike } from '@samp-web/worker/samp-client.js';

import { SampWorkerClient } from '@samp-web/worker/samp-client.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MpConnection, type MpConnectOptions, releaseSlotOnPageHide } from './mp-connection';

const OPTIONS: MpConnectOptions = { bridgeUrl: 'ws://127.0.0.1:8765', host: '127.0.0.1', name: 'Tester', port: 7777 };

type StatePatch = { connection: 'closed' | 'online'; detail: string; session: string };

/** A worker whose postMessage log is the observable "what left the page" record. */
class RecordingWorker implements WorkerLike {
  readonly listeners: ((event: { data: unknown }) => void)[] = [];

  readonly posted: { type?: string }[] = [];

  terminated = false;

  addEventListener(_type: 'message', listener: (event: { data: unknown }) => void): void {
    this.listeners.push(listener);
  }

  emit(data: unknown): void {
    for (const listener of [...this.listeners]) listener({ data });
  }

  postMessage(message: { type?: string }): void {
    this.posted.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  disconnects(): number {
    return this.posted.filter((message) => message.type === 'disconnect').length;
  }
}

class Harness extends MpConnection {
  readonly workers: RecordingWorker[] = [];

  protected override createWorkerClient(): SampWorkerClient {
    const deps: SampWorkerClientDeps = {
      createWorker: (): RecordingWorker => {
        const worker = new RecordingWorker();
        this.workers.push(worker);

        return worker;
      },
    };

    return new SampWorkerClient(deps);
  }

  /** Worker `state` push, like the real host's status poll. */
  post(state: StatePatch): void {
    this.workers[this.workers.length - 1]?.emit({ state: { ...state, players: 1 }, type: 'state' });
  }

  disconnectsPosted(): number {
    return this.workers.reduce((sum, worker) => sum + worker.disconnects(), 0);
  }
}

/** Minimal window: addEventListener / dispatch with a `persisted` payload, like PageTransitionEvent. */
class FakeWindow {
  private readonly listeners = new Set<(event: Event) => void>();

  addEventListener(_type: 'pagehide', listener: (event: Event) => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: 'pagehide', listener: (event: Event) => void): void {
    this.listeners.delete(listener);
  }

  listenerCount(): number {
    return this.listeners.size;
  }

  pagehide(persisted?: boolean): void {
    const event = Object.assign(new Event('pagehide'), persisted === undefined ? {} : { persisted });
    for (const listener of [...this.listeners]) listener(event);
  }
}

async function online(connection: Harness): Promise<void> {
  await connection.connect(OPTIONS);
  connection.post({ connection: 'online', detail: '', session: 'spawned' });
  expect(connection.status().connection).toBe('online');
}

function setup(): { connection: Harness; ends: () => number; page: FakeWindow; uninstall: () => void } {
  vi.stubGlobal('Worker', class {});
  const connection = new Harness();
  let ends = 0;
  connection.onSessionEnd(() => {
    ends += 1;
  });
  const page = new FakeWindow();
  const uninstall = releaseSlotOnPageHide(page, connection);

  return { connection, ends: (): number => ends, page, uninstall };
}

describe('page-teardown graceful disconnect (pagehide)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('negative cases', () => {
    it('does nothing for a connection that was never started', () => {
      const { connection, ends, page } = setup();
      page.pagehide(false);
      expect(connection.workers).toHaveLength(0);
      expect(ends()).toBe(0);
    });

    it('keeps the session across a bfcache entry (persisted pagehide); the liveness path owns that case', async () => {
      const { connection, page } = setup();
      await online(connection);
      page.pagehide(true);
      expect(connection.disconnectsPosted()).toBe(0);
      expect(connection.status().connection).toBe('online');
    });

    it('sends nothing after the user already disconnected', async () => {
      const { connection, page } = setup();
      await online(connection);
      connection.disconnect();
      const before = connection.disconnectsPosted();
      page.pagehide(false);
      expect(connection.disconnectsPosted()).toBe(before);
    });

    it('sends nothing for a connection the server already closed (denial / kick)', async () => {
      const { connection, page } = setup();
      await online(connection);
      connection.post({ connection: 'closed', detail: 'server denied: bad name or name in use', session: '' });
      const before = connection.disconnectsPosted();
      page.pagehide(false);
      expect(connection.disconnectsPosted()).toBe(before);
    });

    it('stops listening once the returned remover ran', async () => {
      const { connection, page, uninstall } = setup();
      await online(connection);
      uninstall();
      expect(page.listenerCount()).toBe(0);
      page.pagehide(false);
      expect(connection.disconnectsPosted()).toBe(0);
      expect(connection.status().connection).toBe('online');
    });

    it('does not schedule a reconnect behind its own disconnect, even when the worker later reports closed', async () => {
      const { connection, page } = setup();
      connection.autoReconnect = { baseMs: 10, maxAttempts: 3 };
      await online(connection);
      page.pagehide(false);
      connection.post({ connection: 'closed', detail: 'disconnected', session: '' });
      await vi.advanceTimersByTimeAsync(500);
      expect(connection.workers).toHaveLength(1);
      expect(connection.status().detail).toBe('disconnected');
    });
  });

  describe('positive cases', () => {
    it('posts exactly one worker disconnect synchronously inside the pagehide dispatch', async () => {
      const { connection, page } = setup();
      await online(connection);
      const countAtDispatch: number[] = [];
      page.addEventListener('pagehide', () => countAtDispatch.push(connection.disconnectsPosted()));
      page.pagehide(false);
      expect(countAtDispatch).toEqual([1]); // a later listener in the same dispatch already sees the bye posted
      expect(connection.disconnectsPosted()).toBe(1);
    });

    it('treats an event without a persisted flag as a dying page', async () => {
      const { connection, page } = setup();
      await online(connection);
      page.pagehide();
      expect(connection.disconnectsPosted()).toBe(1);
    });

    it('reports closed/disconnected and ends the session once, so a restored page never shows it online', async () => {
      const { connection, ends, page } = setup();
      await online(connection);
      page.pagehide(false);
      expect(connection.status().connection).toBe('closed');
      expect(connection.status().detail).toBe('disconnected');
      expect(ends()).toBe(1);
    });

    it('also releases a connection that is still negotiating', async () => {
      const { connection, page } = setup();
      await connection.connect(OPTIONS);
      expect(connection.status().connection).toBe('connecting');
      page.pagehide(false);
      expect(connection.disconnectsPosted()).toBe(1);
    });

    it('cancels a pending auto-reconnect so no new connect starts after the page is gone', async () => {
      const { connection, page } = setup();
      connection.autoReconnect = { baseMs: 100, maxAttempts: 3 };
      await online(connection);
      connection.post({ connection: 'closed', detail: 'connection lost (silent peer)', session: '' });
      page.pagehide(false);
      await vi.advanceTimersByTimeAsync(1000);
      expect(connection.workers).toHaveLength(1);
      expect(connection.workers[0]?.posted.filter((message) => message.type === 'connect')).toHaveLength(1);
    });
  });
});
