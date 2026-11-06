import type { SyncLoopState } from '@samp-web/client/samp-session.js';
import type { DeliveryLag } from '@samp-web/worker/delivery-lag.js';
import type { WorkerConnectOptions, WorkerStatus } from '@samp-web/worker/protocol.js';
import type { SampWorkerClient } from '@samp-web/worker/samp-client.js';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { MpConnection, type MpConnectOptions } from './mp-connection';

const BRIDGE_URL = 'ws://127.0.0.1:8765';

const CONNECT_OPTIONS: MpConnectOptions = { bridgeUrl: BRIDGE_URL, host: '127.0.0.1', name: 'Tester', port: 7777 };

const MANUAL_OPTIONS: MpConnectOptions = { bridgeUrl: BRIDGE_URL, host: '127.0.0.1', name: 'Tester2', port: 7777 };

/** RakNet's give-up-on-the-peer detail (raknet/client.ts) — the canonical retryable drop. */
const SILENT_PEER = 'connection lost (silent peer)';

/**
 * The slice of SampWorkerClient the facade's connectViaWorker + auto-reconnect
 * policy touch, scripted by the test. Unknown members (every unimplemented
 * `on<Name>` registrar, setInputAvailable, ...) fall through the Proxy to a
 * registrar that records nothing and returns a no-op unsubscriber.
 */
class ScriptedWorkerClient {
  /** Every worker connect call, in order — the policy's retry is the LAST entry. */
  readonly connectOptions: WorkerConnectOptions[] = [];

  disconnectCount = 0;

  statusValue: WorkerStatus = { connection: 'closed', detail: '', players: 0, session: '' };

  private readonly closeCbs: (() => void)[] = [];

  private readonly statusCbs: ((status: WorkerStatus) => void)[] = [];

  connect(options: WorkerConnectOptions): void {
    this.connectOptions.push(options);
    this.statusValue = { connection: 'connecting', detail: '', players: 0, session: '' };
  }

  deliveryLag(): DeliveryLag {
    return { lastMs: null, maxMs: null, samples: 0 };
  }

  /** Mirrors the real client: derived from the status snapshot's structured `denied`. */
  deniedReasonOf(): null | string {
    return this.statusValue.denied ?? null;
  }

  disconnect(): void {
    this.disconnectCount += 1;
    this.statusValue = { connection: 'closed', detail: 'disconnected', players: 0, session: '' };
  }

  dispose(): void {
    /* the test double holds no host resources */
  }

  /** Publish one status like the worker would: update the snapshot AND the onStatus fan-out. */
  emitStatus(status: WorkerStatus): void {
    this.set(status);
    for (const cb of [...this.statusCbs]) cb(this.statusValue);
  }

  /** Scripted transport drop hook: fire the facade's registered onClose handlers. */
  fireClose(): void {
    for (const cb of [...this.closeCbs]) cb();
  }

  onClose(cb: () => void): () => void {
    this.closeCbs.push(cb);

    return (): void => {
      const index = this.closeCbs.indexOf(cb);
      if (index >= 0) this.closeCbs.splice(index, 1);
    };
  }

  onStatus(cb: (status: WorkerStatus) => void): () => void {
    this.statusCbs.push(cb);

    return (): void => {
      const index = this.statusCbs.indexOf(cb);
      if (index >= 0) this.statusCbs.splice(index, 1);
    };
  }

  /** The facade-visible view: everything unimplemented becomes a no-op registrar. */
  proxied(): SampWorkerClient {
    return new Proxy(this, {
      get(target, property): unknown {
        if (property in target) {
          const value: unknown = Reflect.get(target, property);

          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        }

        return (): (() => void) => (): void => {
          /* nothing to tear down */
        };
      },
    }) as unknown as SampWorkerClient;
  }

  /** Merge one patch into the current status snapshot (the test's scripting seam). */
  set(patch: Partial<WorkerStatus>): void {
    this.statusValue = { ...this.statusValue, ...patch };
  }

  status(): WorkerStatus {
    return this.statusValue;
  }

  syncLoopState(): Promise<SyncLoopState> {
    return Promise.resolve({
      lastSendAtMs: null,
      lastTickAtMs: null,
      localCacheHealth: undefined,
      pushedHealth: undefined,
      running: false,
      serverHealthOverride: null,
      ticks: 0,
    });
  }
}

/** MpConnection over the scripted worker client (the protected factory seam). */
class TestConnection extends MpConnection {
  scripted: ScriptedWorkerClient;

  constructor(scripted: ScriptedWorkerClient) {
    super();
    this.scripted = scripted;
  }

  protected override createWorkerClient(): SampWorkerClient {
    return this.scripted.proxied();
  }
}

/** Script one transport drop: park the worker status on a closed shape, then fire onClose. */
function drop(scripted: ScriptedWorkerClient, detail: string, denied?: string): void {
  scripted.set({ connection: 'closed', denied, detail, players: 0, session: '' });
  scripted.fireClose();
}

/** The session reached spawned again (the worker's onStatus hook resets the budget). */
function reachSpawned(scripted: ScriptedWorkerClient): void {
  scripted.emitStatus({ connection: 'online', detail: '', players: 1, session: 'spawned' });
}

/** A fresh connection over the scripted double, with the policy tuned for real timers. */
function scriptedConnection(): { connection: TestConnection; scripted: ScriptedWorkerClient } {
  stubWorkerGlobal();
  const scripted = new ScriptedWorkerClient();
  const connection = new TestConnection(scripted);
  connection.autoReconnect = { baseMs: 10, maxAttempts: 3 };

  return { connection, scripted };
}

/** Real timers: wait past the (short) backoff, then flush the re-entrant async connect(). */
async function settle(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
  await Promise.resolve();
}

/**
 * connect()'s worker path is gated on `typeof Worker !== 'undefined'`; the Node
 * vitest env has no such global, so every test stubs a minimal shim (never
 * constructed: createWorkerClient() is overridden) and afterEach unstubs it.
 */
function stubWorkerGlobal(): void {
  vi.stubGlobal(
    'Worker',
    class {
      addEventListener(): void {
        /* never constructed */
      }
      postMessage(): void {
        /* never constructed */
      }
      terminate(): void {
        /* never constructed */
      }
    },
  );
}

describe('MpConnection bounded auto-reconnect', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('negative cases', () => {
    it('never retries a structured RPC 130 denial (the name stays parked server-side)', async () => {
      const { connection, scripted } = scriptedConnection();
      try {
        await connection.connect(CONNECT_OPTIONS);
        drop(scripted, 'server disconnected', 'bad name or name in use');
        await settle(100);
        expect(scripted.connectOptions).toHaveLength(1); // only the initial connect
        expect(connection.deniedReasonOf()).toBe('bad name or name in use');
        expect(connection.status()).toMatchObject({ connection: 'closed', detail: 'server disconnected' });
      } finally {
        connection.disconnect();
      }
    });

    it('never retries our own disconnect()', async () => {
      const { connection, scripted } = scriptedConnection();
      try {
        await connection.connect(CONNECT_OPTIONS);
        connection.disconnect(); // a user action, NOT a scripted transport close
        await settle(100);
        expect(scripted.connectOptions).toHaveLength(1);
        expect(scripted.disconnectCount).toBe(1);
        expect(connection.status().connection).toBe('closed');
      } finally {
        connection.disconnect();
      }
    });

    it('never retries a graceful server close', async () => {
      const { connection, scripted } = scriptedConnection();
      try {
        await connection.connect(CONNECT_OPTIONS);
        drop(scripted, 'server disconnected'); // ID_DISCONNECTION_NOTIFICATION: kick/shutdown
        await settle(100);
        expect(scripted.connectOptions).toHaveLength(1);
        expect(connection.status().detail).toBe('server disconnected');
      } finally {
        connection.disconnect();
      }
    });

    it('never retries an unrecognized close reason', async () => {
      const { connection, scripted } = scriptedConnection();
      try {
        await connection.connect(CONNECT_OPTIONS);
        drop(scripted, 'something new went wrong'); // no producer owns this string: honest no-retry default
        await settle(100);
        expect(scripted.connectOptions).toHaveLength(1);
        expect(connection.status()).toMatchObject({ connection: 'closed', detail: 'something new went wrong' });
      } finally {
        connection.disconnect();
      }
    });

    it('stops scheduling retries at the attempt cap (3 retries max)', async () => {
      const { connection, scripted } = scriptedConnection();
      try {
        await connection.connect(CONNECT_OPTIONS); // 1 initial
        for (const [attempt, waitMs] of [
          [1, 40],
          [2, 60],
          [3, 90],
        ] as const) {
          drop(scripted, SILENT_PEER);
          await settle(waitMs);
          expect(scripted.connectOptions).toHaveLength(1 + attempt); // each backoff elapsed -> one retry
        }
        drop(scripted, SILENT_PEER); // the 4th close: budget exhausted
        await settle(100);
        expect(scripted.connectOptions).toHaveLength(4); // 1 initial + 3 retries, no 5th connect
      } finally {
        connection.disconnect();
      }
    });

    it('cancels a pending retry when disconnect() runs before the backoff elapses', async () => {
      const { connection, scripted } = scriptedConnection();
      try {
        await connection.connect(CONNECT_OPTIONS);
        drop(scripted, SILENT_PEER); // schedules a ~10 ms retry
        connection.disconnect(); // the user wins the race against the timer
        await settle(100);
        expect(scripted.connectOptions).toHaveLength(1);
        expect(scripted.disconnectCount).toBe(1);
      } finally {
        connection.disconnect();
      }
    });

    it('supersedes a pending retry with a manual connect', async () => {
      const { connection, scripted } = scriptedConnection();
      try {
        await connection.connect(CONNECT_OPTIONS);
        drop(scripted, SILENT_PEER); // schedules a ~10 ms retry with the OLD options
        await connection.connect(MANUAL_OPTIONS); // manual connect clears the pending timer
        expect(scripted.connectOptions).toHaveLength(2);
        await settle(100);
        expect(scripted.connectOptions).toHaveLength(2); // the policy timer never fired a second connect
        expect(scripted.connectOptions[1].name).toBe('Tester2');
      } finally {
        connection.disconnect();
      }
    });
  });

  describe('positive cases', () => {
    it('retries a RakNet silence drop with exponential backoff, re-running the same options', async () => {
      const { connection, scripted } = scriptedConnection();
      try {
        await connection.connect(CONNECT_OPTIONS);
        expect(connection.status().connection).toBe('connecting');
        drop(scripted, SILENT_PEER);
        expect(connection.status().detail).toBe(SILENT_PEER);
        await settle(40);
        expect(scripted.connectOptions).toHaveLength(2); // first retry after baseMs (10 ms)
        const retried = scripted.connectOptions[1];
        expect(retried.host).toBe(CONNECT_OPTIONS.host);
        expect(retried.name).toBe(CONNECT_OPTIONS.name);
        expect(retried.port).toBe(CONNECT_OPTIONS.port);
        const url = new URL(retried.url); // bridgeUrl is folded into the worker's url
        expect(`${url.protocol}//${url.host}`).toBe(BRIDGE_URL);
        expect(url.searchParams.get('target')).toBe('127.0.0.1:7777');
        drop(scripted, SILENT_PEER); // the retry connection dropped the same way
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(scripted.connectOptions).toHaveLength(2); // backoff doubled to 20 ms: not yet
        await settle(50);
        expect(scripted.connectOptions).toHaveLength(3); // second retry after 2 * baseMs
      } finally {
        connection.disconnect();
      }
    });

    it('retries a WebRTC datachannel drop', async () => {
      const { connection, scripted } = scriptedConnection();
      try {
        await connection.connect({ ...CONNECT_OPTIONS, connectionType: 'webrtc' });
        drop(scripted, 'WebRTC datachannel closed');
        await settle(40);
        expect(scripted.connectOptions).toHaveLength(2);
        expect(scripted.connectOptions[1].connectionType).toBe('webrtc');
      } finally {
        connection.disconnect();
      }
    });

    it('a session that reaches spawned resets the attempt budget', async () => {
      const { connection, scripted } = scriptedConnection();
      try {
        await connection.connect(CONNECT_OPTIONS); // 1 initial
        drop(scripted, SILENT_PEER);
        await settle(40);
        expect(scripted.connectOptions).toHaveLength(2); // one attempt of the budget consumed
        reachSpawned(scripted); // online again: onStatus sees session 'spawned' and resets attempts
        drop(scripted, SILENT_PEER);
        await settle(40);
        expect(scripted.connectOptions).toHaveLength(3); // a fresh drop-sequence still retries
      } finally {
        connection.disconnect();
      }
    });

    it("continues the schedule through a zombie-name denial that follows our own transport drop", async () => {
      const { connection, scripted } = scriptedConnection();
      try {
        await connection.connect(CONNECT_OPTIONS); // 1 initial
        drop(scripted, SILENT_PEER); // transport drop
        await settle(40);
        expect(scripted.connectOptions).toHaveLength(2); // first retry
        // The retry lands while the server still holds OUR dead slot: the zombie denial.
        drop(scripted, 'server disconnected', 'bad name or name in use');
        await settle(60);
        expect(scripted.connectOptions).toHaveLength(3); // the schedule CONTINUES (not a squatter)
        drop(scripted, 'server disconnected', 'bad name or name in use');
        await settle(120);
        expect(scripted.connectOptions).toHaveLength(4); // last budget attempt
        drop(scripted, 'server disconnected', 'bad name or name in use');
        await settle(200);
        expect(scripted.connectOptions).toHaveLength(4); // cap reached: no further retries
      } finally {
        connection.disconnect();
      }
    });

    it("still refuses a bad-name denial that did NOT follow a transport drop", async () => {
      const { connection, scripted } = scriptedConnection();
      try {
        await connection.connect(CONNECT_OPTIONS);
        drop(scripted, 'server disconnected', 'bad name or name in use');
        await settle(100);
        expect(scripted.connectOptions).toHaveLength(1); // genuine squatter/denial: never retried
      } finally {
        connection.disconnect();
      }
    });
  });
});
