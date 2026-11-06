/**
 * Page-teardown bye (2026-10-30): the Disconnect button's clean RakNet bye must reach the transport in ONE
 * synchronous call chain, because a closing tab only guarantees that code already running (and messages
 * already posted to the worker) get a chance to execute.  Real SampWorkerClient -> real worker host -> real
 * RakNetClient over the simulated open.mp transport of client-wire-fixture.ts; fake clock, nothing is advanced
 * after the disconnect call.  Report: samp-web/docs/HISTORY.md#reload-zombie-2026-10-30.
 */
import assert from 'node:assert/strict';
import { describe, test, type TestContext } from 'node:test';

import { MessageId, type parseDatagram } from '../raknet/protocol.js';
import { Clock, PORT, SimServer } from '../raknet/client-wire-fixture.js';
import { classifyClose, isRetryableClose } from './close-classification.js';
import { isMainToWorkerMessage } from './protocol.js';
import { SampWorkerClient, type WorkerLike } from './samp-client.js';
import { createWorkerHost, type WorkerHost } from './samp-worker.js';

type Datagram = ReturnType<typeof parseDatagram>;

const CONNECT = { url: `ws://127.0.0.1:8765/?target=127.0.0.1:${PORT}`, host: '127.0.0.1', port: PORT, name: 'zombie' };

/** postMessage hands the message to the real host in the same call stack — the best case the browser can offer. */
class SyncPairedWorker implements WorkerLike {
  private listeners: Array<(event: { data: unknown }) => void> = [];
  readonly host: WorkerHost;
  readonly posted: string[] = [];
  terminated = false;
  constructor(server: SimServer) {
    this.host = createWorkerHost(
      (message) => { for (const listener of [...this.listeners]) listener({ data: message }); },
      {
        createTransport: () => server,
        statusIntervalMs: 5,
        heartbeatMs: 0,
        loopSeams: { makeLoopChannel: () => ({ onFire: () => undefined, post: () => undefined }), loopClock: () => 0 },
      },
    );
  }
  addEventListener(_type: 'message', listener: (event: { data: unknown }) => void): void { this.listeners.push(listener); }
  postMessage(message: unknown): void {
    this.posted.push(isMainToWorkerMessage(message) ? message.type : 'invalid');
    if (isMainToWorkerMessage(message)) this.host.handle(message);
  }
  terminate(): void { this.terminated = true; this.listeners = []; this.host.dispose(); }
}

interface Online { clock: Clock; server: SimServer; client: SampWorkerClient; worker: SyncPairedWorker; datagrams: Datagram[] }

/** Handshake through the host, then return with no pending clock work between the caller and the next call. */
async function onlineThroughHost(context: TestContext): Promise<Online> {
  const clock = new Clock();
  clock.install(context);
  const server = new SimServer(clock);
  const datagrams: Datagram[] = [];
  server.onClientDatagram = (decoded) => datagrams.push(decoded);
  let created: SyncPairedWorker | null = null;
  const client = new SampWorkerClient({ createWorker: () => (created = new SyncPairedWorker(server)) });
  context.after(() => { client.dispose(); clock.advance(200); });
  client.connect(CONNECT);
  await Promise.resolve();
  clock.advance(30);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(client.status().connection, 'online');
  assert.ok(created);
  return { clock, server, client, worker: created, datagrams };
}

const byes = (datagrams: Datagram[]): number =>
  datagrams.filter((d) => d.messages.some((m) => m.data[0] === MessageId.ID_DISCONNECTION_NOTIFICATION)).length;

describe('page teardown bye', () => {
  describe('negative cases', () => {
    test('a session that is online but never asked to disconnect puts no bye on the wire', async (context) => {
      const { clock, datagrams } = await onlineThroughHost(context);
      clock.advance(1000);
      assert.equal(byes(datagrams), 0);
    });

    test('the post-teardown close reason is local, so the facade never auto-reconnects it', () => {
      assert.equal(classifyClose({ detail: 'disconnected' }), 'local');
      assert.equal(isRetryableClose(classifyClose({ detail: 'disconnected' })), false);
    });

    test('a disconnect with no session running posts nothing to a worker that does not exist', () => {
      const client = new SampWorkerClient({ createWorker: () => { throw new Error('no worker may be created to disconnect'); } });
      client.disconnect();
      assert.equal(client.status().connection, 'closed');
    });
  });

  describe('positive cases', () => {
    test('disconnect() reaches the transport as a RakNet DISCONNECTION_NOTIFICATION before it returns (no timer advanced)', async (context) => {
      const { client, datagrams, clock } = await onlineThroughHost(context);
      const before = byes(datagrams);
      const startedAt = clock.nowMs;
      client.disconnect();
      assert.equal(byes(datagrams) - before, 1, 'exactly one bye datagram written synchronously');
      assert.equal(clock.nowMs, startedAt, 'no fake time passed');
    });

    test('the bye is the only message the teardown posts to the worker (one hop, no round trip needed)', async (context) => {
      const { client, worker } = await onlineThroughHost(context);
      const before = worker.posted.length;
      client.disconnect();
      assert.deepEqual(worker.posted.slice(before), ['disconnect']);
    });

    test('the transport close is deferred 50 ms by RakNet so the bye precedes it on the wire', async (context) => {
      const { client, server, clock } = await onlineThroughHost(context);
      client.disconnect();
      assert.equal(server.closed, false, 'transport still open right after the bye was written');
      clock.advance(60);
      assert.equal(server.closed, true);
    });

    test('the facade reports closed/disconnected immediately (a bfcache restore never shows this session online)', async (context) => {
      const { client } = await onlineThroughHost(context);
      client.disconnect();
      assert.equal(client.status().connection, 'closed');
      assert.equal(client.status().detail, 'disconnected');
    });
  });
});
