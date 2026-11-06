import type { ConnectWebRTCTransportOptions, WebRTCConnection } from '@samp-web/raknet/webrtc-transport.js';
import type { WorkerLike } from '@samp-web/worker/samp-client.js';

import { SampWorkerClient, type SampWorkerClientDeps } from '@samp-web/worker/samp-client.js';
import { MessageChannel } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MpConnection, type MpConnectOptions } from './mp-connection';

const RTC_OPTIONS: MpConnectOptions = {
  bridgeUrl: 'ws://127.0.0.1:8765',
  connectionType: 'webrtc',
  host: '127.0.0.1',
  name: 'Tester',
  port: 7777,
};

interface Harness {
  /** Every connectWebRTC attempt the real client made, in order. */
  attempts: ConnectWebRTCTransportOptions[];
  connection: MpConnection;
  /** Worker `state` message, like the real worker host would post. */
  postState: (state: { connection: 'closed' | 'online'; detail: string; session: string }) => void;
  sessionEnds: () => number;
}

class FakeWorker implements WorkerLike {
  readonly listeners: ((event: { data: unknown }) => void)[] = [];

  terminated = false;

  addEventListener(_type: 'message', listener: (event: { data: unknown }) => void): void {
    this.listeners.push(listener);
  }

  emit(data: unknown): void {
    for (const listener of this.listeners) listener({ data });
  }

  postMessage(): void {
    /* only the connect message is posted in these scenarios */
  }

  terminate(): void {
    this.terminated = true;
  }
}

/**
 * The REAL SampWorkerClient RTC path (failRTC -> closed() -> onClose) under the
 * REAL MpConnection facade policy, with only the browser primitives faked.
 */
function rtcHarness(): Harness {
  vi.stubGlobal('Worker', class {});
  const workers: FakeWorker[] = [];
  const attempts: ConnectWebRTCTransportOptions[] = [];
  class RtcConnection extends MpConnection {
    protected override createWorkerClient(): SampWorkerClient {
      return new SampWorkerClient({
        connectWebRTC: (options): Promise<WebRTCConnection> => {
          attempts.push(options);

          return Promise.resolve({
            close: (): void => undefined,
            transport: { onReceive: (): void => undefined, send: (): void => undefined },
          } as unknown as WebRTCConnection);
        },
        createMessageChannel: (): ReturnType<NonNullable<SampWorkerClientDeps['createMessageChannel']>> =>
          new MessageChannel() as never,
        createWorker: (): FakeWorker => {
          const worker = new FakeWorker();
          workers.push(worker);

          return worker;
        },
      });
    }
  }
  const connection = new RtcConnection();
  connection.autoReconnect = { baseMs: 10, maxAttempts: 3 };
  let ends = 0;
  connection.onSessionEnd(() => {
    ends += 1;
  });

  return {
    attempts,
    connection,
    postState: (state): void => {
      workers[workers.length - 1]?.emit({ state: { ...state, players: 1 }, type: 'state' });
    },
    sessionEnds: (): number => ends,
  };
}

async function settle(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
  await Promise.resolve();
}

/** Bring the harness to an established, spawned RTC session. */
async function spawned(h: Harness): Promise<void> {
  await h.connection.connect(RTC_OPTIONS);
  await settle(5);
  h.postState({ connection: 'online', detail: '', session: 'spawned' });
  expect(h.connection.status().connection).toBe('online');
}

describe('MpConnection over the real RTC worker client: transport-drop liveness', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('negative cases', () => {
    it('never retries our own disconnect(), even though the RTC plumbing closes behind it', async () => {
      const h = rtcHarness();
      await spawned(h);
      h.connection.disconnect();
      h.attempts[0].onClose?.('WebRTC connection cancelled'); // the abort-driven teardown notification
      await settle(40);
      expect(h.attempts).toHaveLength(1);
      expect(h.connection.status().detail).toBe('disconnected');
    });

    it('a permanent bridge refusal ("WebRTC signaling: ...") is retried but stays bounded by the attempt cap', async () => {
      const h = rtcHarness();
      await h.connection.connect(RTC_OPTIONS);
      await settle(5);
      // Three consecutive negotiation failures exhaust the budget; the fourth drop is final.
      for (let drop = 0; drop < 4; drop += 1) {
        h.attempts[h.attempts.length - 1]?.onClose?.('WebRTC signaling: target not allowed');
        await settle(120);
      }
      expect(h.attempts).toHaveLength(4); // 1 initial + 3 retries, no more
    });

    it('stays online (no retry, no session end) while ICE fails but no close event reaches the page', async () => {
      const h = rtcHarness();
      await spawned(h);
      // ICE failed/disconnected is invisible at this layer — nothing is delivered (see the liveness report).
      await settle(60);
      expect(h.connection.status().connection).toBe('online');
      expect(h.sessionEnds()).toBe(0);
      expect(h.attempts).toHaveLength(1);
    });
  });

  describe('positive cases', () => {
    it.each([
      'WebRTC datachannel closed',
      'WebRTC datachannel failed',
      'WebRTC signaling socket closed (1006: peer disconnected)',
    ])('an established-session drop "%s" ends the session once and auto-reconnects over RTC', async (reason) => {
      const h = rtcHarness();
      await spawned(h);
      h.attempts[0].onClose?.(reason);
      h.attempts[0].onClose?.(reason); // duplicate drop notifications are generation-guarded
      expect(h.sessionEnds()).toBe(1);
      expect(h.connection.status().connection).toBe('closed');
      expect(h.connection.status().detail).toBe(reason);
      await settle(40);
      expect(h.attempts).toHaveLength(2);
      expect(h.attempts[1].target).toBe('127.0.0.1:7777');
      expect(h.attempts[1].signalUrl).not.toBe(h.attempts[0].signalUrl); // a fresh signal room per attempt
      h.connection.disconnect();
    });

    it('reaching spawned again after the RTC retry restores the full budget', async () => {
      const h = rtcHarness();
      await spawned(h);
      h.attempts[0].onClose?.('WebRTC datachannel closed');
      await settle(40);
      h.postState({ connection: 'online', detail: '', session: 'spawned' });
      expect(h.connection.status().connection).toBe('online');
      h.attempts[1].onClose?.('WebRTC datachannel closed');
      await settle(40);
      expect(h.attempts).toHaveLength(3); // the second drop retried again at the base delay
      h.connection.disconnect();
    });
  });
});
