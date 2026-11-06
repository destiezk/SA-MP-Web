import assert from 'node:assert/strict';
import { test } from 'node:test';

// WebSocketTransport.bufferedAmount mirrors the socket's value (fake global WebSocket, no network).
class FakeWs {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  readonly CONNECTING = 0; readonly OPEN = 1;
  readyState = 1; binaryType = ''; bufferedAmount = 0; url: string;
  onopen: (() => void) | null = null; onclose: (() => void) | null = null; onerror: (() => void) | null = null; onmessage: ((e: unknown) => void) | null = null;
  constructor(url: string) { this.url = url; queueMicrotask(() => this.onopen?.()); }
  send(): void { /* fake */ }
  close(): void { /* fake */ }
}
test('WebSocketTransport.bufferedAmount follows the underlying socket', async () => {
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWs;
  const { WebSocketTransport } = await import('./websocket-transport.js');
  const t = new WebSocketTransport('ws://127.0.0.1:1/?target=1.2.3.4:7777');
  await t.opened;
  assert.equal(t.bufferedAmount, 0);
  (t as unknown as { ws: FakeWs }).ws.bufferedAmount = 99;
  assert.equal(t.bufferedAmount, 99);
  t.close();
});
