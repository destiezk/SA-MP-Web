import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MessageChannel } from 'node:worker_threads';
import { type DatagramPort, MessagePortTransport } from '../raknet/message-port-transport.js';
import type { ConnectWebRTCTransportOptions, WebRTCConnection } from '../raknet/webrtc-transport.js';
import { SampWorkerClient, type WorkerLike } from './samp-client.js';

const OPTIONS = { url: 'wss://bridge.test/relay?keep=1&signal=unique', host: '127.0.0.1', port: 7777, name: 'tester', connectionType: 'webrtc' as const };
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

class FakeWorker implements WorkerLike {
  readonly messages: { message: unknown; transfer?: readonly unknown[] }[] = [];
  readonly listeners: ((event: { data: unknown }) => void)[] = [];
  terminated = false;
  postMessage(message: unknown, transfer?: readonly unknown[]): void { this.messages.push({ message, transfer }); }
  terminate(): void { this.terminated = true; }
  addEventListener(_type: 'message', listener: (event: { data: unknown }) => void): void { this.listeners.push(listener); }
  emit(data: unknown): void { for (const listener of this.listeners) listener({ data }); }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function rtcFixture(): { connection: WebRTCConnection; sent: Uint8Array[]; deliver: (bytes: Uint8Array) => void; closeCount: () => number } {
  let receiver: ((bytes: Uint8Array, address: string) => void) | null = null;
  let closed = 0;
  const sent: Uint8Array[] = [];
  const connection = { transport: { onReceive: (callback: typeof receiver) => { receiver = callback; }, send: (bytes: Uint8Array) => { sent.push(bytes.slice()); } }, close: () => { closed++; } } as unknown as WebRTCConnection;
  return { connection, sent, deliver: (bytes) => { receiver?.(bytes, 'webrtc'); }, closeCount: () => closed };
}

function harness() {
  const workers: FakeWorker[] = [];
  const attempts: { options: ConnectWebRTCTransportOptions; pending: ReturnType<typeof deferred<WebRTCConnection>> }[] = [];
  const client = new SampWorkerClient({
    createWorker: () => { const worker = new FakeWorker(); workers.push(worker); return worker; },
    connectWebRTC: (options) => { const pending = deferred<WebRTCConnection>(); attempts.push({ options, pending }); return pending.promise; },
    createMessageChannel: () => new MessageChannel() as unknown as { port1: DatagramPort; port2: DatagramPort },
  });
  return { client, workers, attempts };
}

test('RTC cancellation aborts negotiation, closes late results and leaves the facade ready for WS', async (context) => {
  const { client, workers, attempts } = harness();
  context.after(() => client.dispose());
  client.connect(OPTIONS);
  assert.equal(client.status().connection, 'connecting');
  assert.equal(workers.length, 0, 'no worker session starts before RTC negotiation opens');
  client.disconnect();
  assert.equal(attempts[0].options.signal?.aborted, true);
  const rtc = rtcFixture();
  attempts[0].pending.resolve(rtc.connection);
  await flush();
  assert.equal(rtc.closeCount(), 1);
  assert.equal(workers.length, 0);
  client.connect({ ...OPTIONS, connectionType: 'websocket' });
  assert.equal(workers.length, 1);
  assert.equal(client.status().connection, 'connecting');
});

test('stale WS state and done cannot overwrite a fresh pending RTC attempt', async (context) => {
  const { client, workers, attempts } = harness();
  context.after(() => client.dispose());
  client.connect({ ...OPTIONS, connectionType: 'websocket' });
  const oldWorker = workers[0];
  client.disconnect();
  client.connect(OPTIONS);
  assert.equal(oldWorker.terminated, false, 'old transport gets its graceful bye window');
  oldWorker.emit({ type: 'state', state: { connection: 'closed', detail: 'old failure', session: '', players: 0 } });
  oldWorker.emit({ type: 'done' });
  assert.equal(oldWorker.terminated, true);
  assert.equal(client.status().connection, 'connecting');
  attempts[0].pending.reject(new Error('allowlist denied'));
  await flush();
  assert.equal(client.status().detail, 'allowlist denied');
  client.connect({ ...OPTIONS, connectionType: 'websocket' });
  assert.equal(workers.length, 2);
  assert.equal(client.status().connection, 'connecting');
});

test('open RTC transfers the worker port, relays byte-exact datagrams and cleans up after remote close', async (context) => {
  const { client, workers, attempts } = harness();
  context.after(() => client.dispose());
  client.connect(OPTIONS);
  const rtc = rtcFixture();
  attempts[0].pending.resolve(rtc.connection);
  await flush();
  assert.equal(workers.length, 1);
  const posted = workers[0].messages[0];
  const message = posted.message as { type: string; transportPort: DatagramPort };
  assert.equal(message.type, 'connect');
  assert.deepEqual(posted.transfer, [message.transportPort]);
  const workerPipe = new MessagePortTransport(message.transportPort);
  context.after(() => workerPipe.close());
  const incoming = new Promise<Uint8Array>((resolve) => workerPipe.onReceive(resolve));
  rtc.deliver(new Uint8Array([1, 2, 3]));
  assert.deepEqual([...await incoming], [1, 2, 3]);
  workerPipe.send(new Uint8Array([4, 5]));
  for (let i = 0; i < 10 && rtc.sent.length === 0; i++) await flush();
  assert.deepEqual([...rtc.sent[0]], [4, 5]);
  attempts[0].options.onClose?.('peer disconnected');
  assert.equal(client.status().connection, 'closed');
  assert.equal(client.status().detail, 'peer disconnected');
  assert.equal(workers[0].terminated, true);
  assert.equal(attempts[0].options.signal?.aborted, true);
  assert.equal(rtc.closeCount(), 1);
  client.connect({ ...OPTIONS, connectionType: 'websocket' });
  assert.equal(workers.length, 2);
});

test('worker server denial closes RTC plumbing while preserving its reason for the next connect', async (context) => {
  const { client, workers, attempts } = harness();
  context.after(() => client.dispose());
  client.connect(OPTIONS);
  const rtc = rtcFixture();
  attempts[0].pending.resolve(rtc.connection);
  await flush();
  workers[0].emit({ type: 'state', state: { connection: 'closed', detail: 'server denied: bad name', denied: 'bad name', session: 'denied', players: 0 } });
  assert.equal(client.status().detail, 'server denied: bad name');
  assert.equal(rtc.closeCount(), 1);
  assert.equal(workers[0].terminated, true);
  client.connect({ ...OPTIONS, connectionType: 'websocket' });
  assert.equal(client.status().connection, 'connecting');
  assert.equal(workers.length, 2);
});

test('a late RTC rejection after cancellation cannot poison a newer RTC connection', async (context) => {
  const { client, workers, attempts } = harness();
  context.after(() => client.dispose());
  client.connect(OPTIONS);
  client.disconnect();
  client.connect(OPTIONS);
  attempts[0].pending.reject(new Error('superseded'));
  await flush();
  assert.equal(client.status().connection, 'connecting');
  const rtc = rtcFixture();
  attempts[1].pending.resolve(rtc.connection);
  await flush();
  assert.equal(workers.length, 1);
  const port = (workers[0].messages[0].message as { transportPort: DatagramPort }).transportPort;
  context.after(() => port.close());
  assert.equal(client.status().detail, '');
});

test('online RTC disconnect flushes the worker bye before retiring plumbing; old cleanup cannot close a new WS worker', async (context) => {
  const { client, workers, attempts } = harness();
  context.after(() => client.dispose());
  client.connect(OPTIONS);
  const rtc = rtcFixture();
  attempts[0].pending.resolve(rtc.connection);
  await flush();
  const oldWorker = workers[0];
  const port = (oldWorker.messages[0].message as { transportPort: DatagramPort }).transportPort;
  const workerPipe = new MessagePortTransport(port);
  context.after(() => workerPipe.close());
  oldWorker.emit({ type: 'state', state: { connection: 'online', detail: '', session: 'spawned', players: 1 } });
  client.disconnect();
  assert.equal(client.status().connection, 'closed');
  assert.equal(rtc.closeCount(), 0, 'keep DataChannel alive until the worker flushes its bye');
  assert.equal(oldWorker.terminated, false);
  client.connect({ ...OPTIONS, connectionType: 'websocket' });
  const newWorker = workers[1];
  workerPipe.send(new Uint8Array([21])); // final datagram from the retiring worker
  for (let i = 0; i < 10 && rtc.sent.length === 0; i++) await flush();
  assert.deepEqual([...rtc.sent[0]], [21]);
  workerPipe.close();
  for (let i = 0; i < 10 && rtc.closeCount() === 0; i++) await flush();
  assert.equal(rtc.closeCount(), 1);
  assert.equal(oldWorker.terminated, true);
  assert.equal(newWorker.terminated, false);
  assert.equal(client.status().connection, 'connecting');
});

test('a nonresponsive retiring worker has a bounded cleanup deadline', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { client, workers, attempts } = harness();
  context.after(() => client.dispose());
  client.connect(OPTIONS);
  const rtc = rtcFixture();
  attempts[0].pending.resolve(rtc.connection);
  await flush();
  const port = (workers[0].messages[0].message as { transportPort: DatagramPort }).transportPort;
  context.after(() => port.close());
  client.disconnect();
  context.mock.timers.tick(999);
  assert.equal(rtc.closeCount(), 0);
  context.mock.timers.tick(1);
  assert.equal(rtc.closeCount(), 1);
  assert.equal(workers[0].terminated, true);
  assert.equal(attempts[0].options.signal?.aborted, true);
});
