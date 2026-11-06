/**
 * WebSocketTransport framing tests against a local in-process echo server
 * (the `ws` package server side; the transport itself uses the GLOBAL
 * WebSocket client, i.e. the exact code a browser tab will run).
 *
 * The contract under test: one send() = one binary message, byte-exact,
 * in order — the framing the bridge relays 1:1 onto UDP datagrams.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer, type WebSocket } from 'ws';
import { WebSocketTransport } from './websocket-transport.js';

/** Deterministic pseudo-random bytes (no flaky test vectors). */
function seededBytes(len: number, seed: number): Uint8Array {
  const out = new Uint8Array(len);
  let x = seed >>> 0;
  for (let i = 0; i < len; i++) {
    // mulberry32
    x = (x + 0x6d2b79f5) >>> 0;
    let t = x;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    out[i] = (t ^ (t >>> 14)) & 0xff;
  }
  return out;
}

interface EchoServer {
  port: number;
  /** binary frames received (copies). */
  received: Uint8Array[];
  /** Push a TEXT frame to the connected client (protocol violation probe). */
  pushText(text: string): void;
  close(): Promise<void>;
}

function startEchoServer(): Promise<EchoServer> {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false });
    const received: Uint8Array[] = [];
    let client: WebSocket | null = null;
    wss.on('connection', (ws: WebSocket) => {
      client = ws;
      ws.on('message', (data, isBinary) => {
        if (!isBinary) return;
        const copy = new Uint8Array(data as Buffer);
        received.push(copy);
        ws.send(data, { binary: true }); // echo 1:1
      });
    });
    wss.on('listening', () => {
      const port = (wss.address() as { port: number }).port;
      resolve({
        port,
        received,
        pushText: (text: string) => client?.send(text),
        close: () => new Promise((res) => wss.close(() => res())),
      });
    });
  });
}

test('one send() = one binary message, byte-exact, boundaries preserved', async () => {
  const echo = await startEchoServer();
  const transport = new WebSocketTransport(`ws://127.0.0.1:${echo.port}/?target=ignored`);
  try {
    // datagram-shaped payloads: empty, single zero, all-zero, text-unsafe
    // binary, max RakNet wire size (1472 = 1500 - 28 UDP header), full 1500
    const payloads: Uint8Array[] = [
      new Uint8Array(0),
      new Uint8Array([0x00]),
      new Uint8Array(64), // all zero bytes — binary safety (no NUL stripping)
      seededBytes(3, 1),
      new TextEncoder().encode('SAMP\x00\x01\x7f\xff binary-ish'),
      seededBytes(1472, 42),
      seededBytes(1500, 0x5eed),
    ];

    const got: Uint8Array[] = [];
    transport.onReceive((bytes, addr) => {
      assert.equal(addr, `127.0.0.1:${echo.port}`);
      got.push(bytes.slice()); // copy: the transport hands out a view
    });
    await transport.opened;

    // fire them all back-to-back: boundaries must survive, not coalesce
    for (const p of payloads) transport.send(p);
    await waitFor('all echoes', () => got.length === payloads.length, 4000);

    assert.equal(echo.received.length, payloads.length, 'server saw one message per send');
    assert.equal(got.length, payloads.length, 'client saw one echo per message');
    for (let i = 0; i < payloads.length; i++) {
      assert.equal(got[i].length, payloads[i].length, `echo ${i} boundary preserved`);
      assert.deepEqual([...got[i]], [...payloads[i]], `echo ${i} byte-exact`);
      assert.deepEqual([...echo.received[i]], [...payloads[i]], `server frame ${i} byte-exact`);
    }
  } finally {
    transport.close();
    await echo.close();
  }
});

test('datagrams sent before open are queued and flushed in order', async () => {
  const echo = await startEchoServer();
  const transport = new WebSocketTransport(`ws://127.0.0.1:${echo.port}/`);
  try {
    // readyState is CONNECTING here; the transport must queue, not drop
    assert.ok(!transport.open);
    const first = seededBytes(11, 7);
    const second = new Uint8Array([24, 0, 0]); // ID_OPEN_CONNECTION_REQUEST shape
    const third = seededBytes(200, 8);
    transport.send(first);
    transport.send(second);
    transport.send(third);

    const got: Uint8Array[] = [];
    transport.onReceive((bytes) => got.push(bytes.slice()));
    await transport.opened;
    await waitFor('3 queued datagrams flushed and echoed', () => got.length === 3, 4000);

    assert.deepEqual([...got[0]], [...first], 'queued order preserved');
    assert.deepEqual([...got[1]], [...second]);
    assert.deepEqual([...got[2]], [...third]);
  } finally {
    transport.close();
    await echo.close();
  }
});

test('close() stops delivery and further sends are dropped silently', async () => {
  const echo = await startEchoServer();
  const transport = new WebSocketTransport(`ws://127.0.0.1:${echo.port}/`);
  try {
    const got: Uint8Array[] = [];
    transport.onReceive((bytes) => got.push(bytes.slice()));
    await transport.opened;
    transport.send(new Uint8Array([1]));
    await waitFor('one echo', () => got.length === 1, 4000);

    transport.close();
    transport.send(new Uint8Array([2])); // must be dropped, not thrown
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(got.length, 1, 'nothing arrives after close');
    assert.equal(echo.received.length, 1, 'nothing sent after close');
    assert.ok(!transport.open);
  } finally {
    transport.close();
    await echo.close();
  }
});

test('text frames from the peer are ignored without breaking the transport', async () => {
  const echo = await startEchoServer();
  const transport = new WebSocketTransport(`ws://127.0.0.1:${echo.port}/`);
  try {
    const got: Uint8Array[] = [];
    transport.onReceive((bytes) => got.push(bytes.slice()));
    await transport.opened;

    echo.pushText('{"not":"a datagram"}'); // protocol violation probe
    await new Promise((r) => setTimeout(r, 50));

    transport.send(new Uint8Array([9, 9])); // must still work
    await waitFor('echo after text frame', () => got.length === 1, 4000);
    assert.deepEqual([...got[0]], [9, 9], 'only the binary frame was delivered');
  } finally {
    transport.close();
    await echo.close();
  }
});

test('a bridge error frame before any binary fails the open with its reason (4403 shape)', async () => {
  const server = await startBridgeRejectingServer(
    JSON.stringify({ bridge: 'error', code: 4403, message: 'target 94.23.145.137:7776 is not in the bridge allowlist' }),
  );
  const transport = new WebSocketTransport(`ws://127.0.0.1:${server.port}/?target=94.23.145.137%3A7776`);
  try {
    await assert.rejects(transport.opened, (err: Error) => {
      assert.match(
        err.message,
        /bridge rejected the connection: target 94\.23\.145\.137:7776 is not in the bridge allowlist \(code 4403\)/,
      );
      return true;
    });
  } finally {
    transport.close();
    await server.close();
  }
});

test('open rejection without a close reason still reports the code (refused shape)', async () => {
  // nothing listens on this port: the browser/undici close is 1006 with no reason
  const transport = new WebSocketTransport('ws://127.0.0.1:9/?target=127.0.0.1%3A7777', { connectTimeoutMs: 3000 });
  try {
    await assert.rejects(transport.opened, (err: Error) => {
      assert.match(err.message, /closed \(1006\)/);
      return true;
    });
  } finally {
    transport.close();
  }
});

/** Accepts one client, pushes one bridge-error text frame, then closes (4403-style). */
function startBridgeRejectingServer(errorFrame: string): Promise<{ port: number; close(): Promise<void> }> {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false });
    wss.on('connection', (ws: WebSocket) => {
      ws.send(errorFrame);
      ws.close(4403, 'rejected');
    });
    wss.on('listening', () => {
      const port = (wss.address() as { port: number }).port;
      resolve({ port, close: () => new Promise((res) => wss.close(() => res())) });
    });
  });
}

async function waitFor(what: string, check: () => boolean, timeoutMs = 4000): Promise<void> {
  const t0 = Date.now();
  while (!check()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
