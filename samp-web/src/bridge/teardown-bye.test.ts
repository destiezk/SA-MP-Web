/**
 * Bridge leg of the page-teardown bye (2026-10-30): a dying tab writes its last datagram and the browser then
 * drops the WebSocket (close frame or plain TCP loss).  The bridge must still put that datagram on the UDP
 * socket BEFORE it closes the socket for the closed WebSocket — otherwise the server never sees the bye.
 * Real bridge, real UDP target, `ws` client.
 */
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { describe, test } from 'node:test';
import WebSocket from 'ws';

import { startBridge } from './server.js';

const BYE = Uint8Array.of(0x15, 0x00, 0x7f);

interface Target { port: number; received: Uint8Array[]; dispose(): void }

function startTarget(): Promise<Target> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const received: Uint8Array[] = [];
    socket.on('message', (msg: Buffer) => received.push(new Uint8Array(msg)));
    socket.bind(0, '127.0.0.1', () => resolve({ port: socket.address().port, received, dispose: () => socket.close() }));
  });
}

async function waitFor(what: string, check: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Open a relay session, send the datagram, then end the socket the way `how` says, with no wait in between. */
async function byeThenDrop(how: 'close-frame' | 'tcp-drop'): Promise<{ target: Uint8Array[]; sessionsAfter: number }> {
  const target = await startTarget();
  const bridge = await startBridge({ port: 0 });
  try {
    const ws = new WebSocket(bridge.wsUrl(`127.0.0.1:${target.port}`));
    await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
    ws.send(BYE);
    if (how === 'close-frame') ws.close(1001, 'going away');
    else ws.terminate();
    await waitFor('the relay session to end', () => bridge.sessions().length === 0);
    await waitFor('the datagram', () => target.received.length > 0, 1500).catch(() => undefined);
    return { target: [...target.received], sessionsAfter: bridge.sessions().length };
  } finally {
    await bridge.close();
    target.dispose();
  }
}

describe('bridge teardown bye', () => {
  describe('negative cases', () => {
    test('a socket that never sent anything delivers no datagram to the target', async () => {
      const target = await startTarget();
      const bridge = await startBridge({ port: 0 });
      try {
        const ws = new WebSocket(bridge.wsUrl(`127.0.0.1:${target.port}`));
        await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
        ws.terminate();
        await waitFor('the relay session to end', () => bridge.sessions().length === 0);
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.deepEqual(target.received, []);
      } finally {
        await bridge.close();
        target.dispose();
      }
    });
  });

  describe('positive cases', () => {
    test('a datagram followed immediately by a WebSocket close frame still reaches the UDP target', async () => {
      const result = await byeThenDrop('close-frame');
      assert.deepEqual(result.target, [BYE]);
      assert.equal(result.sessionsAfter, 0);
    });

    test('a datagram followed immediately by an abrupt TCP drop still reaches the UDP target', async () => {
      const result = await byeThenDrop('tcp-drop');
      assert.deepEqual(result.target, [BYE]);
      assert.equal(result.sessionsAfter, 0);
    });
  });
});
