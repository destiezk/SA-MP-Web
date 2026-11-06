import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SignalClient } from './signal.js';

class FakeSocket {
  static instances: FakeSocket[] = [];
  readonly OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  closeCount = 0;
  constructor(_url: string) { FakeSocket.instances.push(this); }
  send(_message: unknown): void {}
  close(code = 1000, reason = ''): void { this.closeCount++; this.readyState = 3; this.onclose?.({ code, reason }); }
}

test('SignalClient close settles a pending open and releases listeners idempotently', async (context) => {
  const original = globalThis.WebSocket;
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  context.after(() => { globalThis.WebSocket = original; });
  const signal = new SignalClient('ws://test.invalid', { timeoutMs: 100 });
  let messages = 0;
  signal.onMessage(() => { messages++; });
  signal.close();
  signal.close();
  await assert.rejects(signal.waitOpen(), /signal client closed/);
  const socket = FakeSocket.instances.at(-1)!;
  socket.onmessage?.({ data: '{"type":"late"}' });
  assert.equal(messages, 0);
  assert.equal(socket.closeCount, 1);
});

test('SignalClient publishes remote close reason after opening and supports unsubscribe', async (context) => {
  const original = globalThis.WebSocket;
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  context.after(() => { globalThis.WebSocket = original; });
  const signal = new SignalClient('ws://test.invalid', { timeoutMs: 100 });
  context.after(() => signal.close());
  const reasons: string[] = [];
  const removed: string[] = [];
  signal.onClose((reason) => reasons.push(reason));
  const off = signal.onClose((reason) => removed.push(reason));
  off();
  const socket = FakeSocket.instances.at(-1)!;
  socket.readyState = 1;
  socket.onopen?.();
  await signal.waitOpen();
  socket.close(4403, 'target denied');
  socket.close(4403, 'duplicate');
  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /4403: target denied/);
  assert.deepEqual(removed, []);
});
