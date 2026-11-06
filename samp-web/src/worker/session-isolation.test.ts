import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { SampWorkerClient, type WorkerLike } from './samp-client.js';

const CONNECT = { url: 'ws://127.0.0.1:8765', host: '127.0.0.1', port: 7777, name: 'isolation' };
class QueuedWorker implements WorkerLike {
  terminated = false;
  readonly posted: unknown[] = [];
  readonly listeners: ((event: { data: unknown }) => void)[] = [];
  addEventListener(_type: 'message', listener: (event: { data: unknown }) => void): void { this.listeners.push(listener); }
  postMessage(data: unknown): void { this.posted.push(data); }
  terminate(): void { this.terminated = true; }
  emit(data: unknown): void { for (const listener of [...this.listeners]) listener({ data }); }
}
function fixture(): { client: SampWorkerClient; workers: QueuedWorker[] } {
  const workers: QueuedWorker[] = [];
  return { workers, client: new SampWorkerClient({ createWorker: () => { const worker = new QueuedWorker(); workers.push(worker); return worker; } }) };
}
const state = (connection: 'closed' | 'online') => ({ type: 'state', state: { connection, session: connection === 'online' ? 'spawned' : '', players: 1, detail: '' } });

describe('session isolation', () => {
  describe('negative cases', () => {
    test('queued old WS events and close cannot poison an immediate reconnect', () => {
      const { client, workers } = fixture();
      try {
        const health: number[] = [];
        client.onPlayerEffect((effect) => { if (effect.kind === 'health') health.push(effect.health); });
        client.connect(CONNECT);
        const old = workers[0]!;
        old.emit(state('online'));
        client.disconnect();
        client.connect({ ...CONNECT, name: 'second' });
        old.emit({ type: 'event', name: 'playerEffect', payload: { kind: 'health', health: 0 } });
        old.emit({ type: 'event', name: 'vehicles', payload: [{ VehicleID: 7 }] });
        old.emit(state('closed'));
        assert.equal(client.status().connection, 'connecting');
        assert.deepEqual(health, []);
        assert.equal(client.vehiclesOf().size, 0);
        assert.equal(workers.length, 2);
        old.emit({ type: 'done' });
        assert.equal(old.terminated, true);
        assert.equal(workers[1]!.terminated, false);
        workers[1]!.emit(state('online'));
        assert.equal(client.status().session, 'spawned');
      } finally { client.dispose(); }
    });

    test('server closure detaches queued events before the next connect', () => {
      const { client, workers } = fixture();
      try {
        client.connect(CONNECT);
        workers[0]!.emit(state('online'));
        workers[0]!.emit(state('closed'));
        workers[0]!.emit({ type: 'event', name: 'money', payload: 999 });
        assert.equal(client.moneyOf(), 0);
        client.connect(CONNECT);
        assert.equal(workers.length, 2);
      } finally { client.dispose(); }
    });
  });

  describe('positive cases', () => {
    test('close callbacks run once per active connection after mirrors reset, without polling', () => {
      const { client, workers } = fixture();
      const observed: unknown[] = [];
      const off = client.onClose(() => observed.push({ status: client.status().connection, money: client.moneyOf() }));
      try {
        client.connect(CONNECT);
        workers[0]!.emit(state('online'));
        workers[0]!.emit({ type: 'event', name: 'money', payload: 123 });
        client.disconnect();
        workers[0]!.emit(state('closed'));
        assert.deepEqual(observed, [{ status: 'closed', money: 0 }]);
        client.connect(CONNECT);
        workers[1]!.emit(state('online'));
        workers[1]!.emit(state('closed'));
        assert.equal(observed.length, 2);
        off();
        client.connect(CONNECT);
        client.disconnect();
        assert.equal(observed.length, 2);
      } finally { client.dispose(); }
    });
  });
});
