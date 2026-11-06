/**
 * LIVE integration test — the whole browser-shaped path against the REAL
 * open.mp server (127.0.0.1:7777, docker `omp-server`).
 *
 * The bridge runs in-process (startBridge), the client stack is the real one:
 * WebSocketTransport (global WebSocket, the code a browser tab will run) ->
 * RakNetClient (full handshake) -> RakNetWire -> SampSession.  Asserts the
 * session reaches 'spawned', on-foot sync flows, and one application-level
 * round trip completes after spawn (RPC 155 request -> reply through the
 * RakNet reliability layer over the WS bridge).
 *
 * Skips automatically when the server is down (probed with a plain UDP query
 * first, following the repo's style of testing only against reachable
 * endpoints).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queryInfo } from '../raknet/query.js';
import { RakNetClient } from '../raknet/client.js';
import { WebSocketTransport } from '../raknet/websocket-transport.js';
import { startBridge, type BridgeHandle } from '../bridge/server.js';
import { RakNetWire } from './raknet-wire.js';
import { SampSession } from './samp-session.js';

const HOST = '127.0.0.1';
const PORT = 7777;

async function serverUp(): Promise<boolean> {
  try {
    await queryInfo(HOST, PORT, { timeoutMs: 800 });
    return true;
  } catch {
    return false;
  }
}

const live = await serverUp();

async function waitFor(what: string, check: () => boolean, timeoutMs: number): Promise<void> {
  const t0 = Date.now();
  while (!check()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test(
  'full join over WebSocket bridge: handshake -> spawned -> foot sync -> RPC round trip',
  { skip: live ? false : `open.mp server not reachable at ${HOST}:${PORT} (docker start omp-server)` },
  async () => {
    const bridge: BridgeHandle = await startBridge({ port: 0, idleTimeoutMs: 120_000 });
    // fresh name every run: the server denies rejoining with a name used in
    // the last 10 s (name-reuse anti-abuse)
    const name = `wscl${(Math.random() * 1e6) | 0}`;

    const transport = new WebSocketTransport(bridge.wsUrl(`${HOST}:${PORT}`));
    // declared here so the failure path can stop the 30 Hz sync loop and the
    // RakNet tick timer — otherwise their intervals keep the process alive
    let raknet: RakNetClient | null = null;
    let session: SampSession | null = null;
    try {
      await transport.opened;

      const before = await queryInfo(HOST, PORT, { timeoutMs: 2000 });

      raknet = new RakNetClient(transport);
      const connected = await raknet.connect(HOST, PORT, { timeoutMs: 12_000 });
      assert.ok(Number.isInteger(connected.playerIndex));
      assert.ok(connected.token !== 0);

      const wire = new RakNetWire(raknet);

      // fan-out wrapper (RakNetWire has a single RPC slot): counts syncs,
      // lets the test subscribe to specific RPC ids after SampSession took
      // its own subscription
      let syncSent = 0;
      const wire0 = wire.sendPacket.bind(wire);
      wire.sendPacket = (packetId: number, body: Uint8Array) => {
        if (packetId === 207) syncSent++;
        wire0(packetId, body);
      };
      type RpcListener = { id: number | null; fn: (body: Uint8Array) => void };
      const listeners: RpcListener[] = [];
      const onRpc0 = wire.onRpc.bind(wire);
      wire.onRpc = (cb: (id: number, body: Uint8Array) => void) => {
        onRpc0((id, body) => {
          cb(id, body);
          for (const l of listeners) if (l.id === null || l.id === id) l.fn(body);
        });
      };

      const session0 = new SampSession(wire, { name, token: connected.token });
      session = session0;
      session.start();

      await waitFor("session state 'spawned'", () => session0.state === 'spawned', 15_000);
      assert.ok(session0.init, 'PlayerInit decoded');
      assert.ok(session0.classSpawn, 'class spawn received');

      // foot-sync loop is running (30 Hz by default)
      await waitFor('first foot sync sent', () => syncSent >= 1, 3000);

      // application-level round trip AFTER spawn: RPC 155 (scores+ping
      // request, empty body) must come back through the reliability layer.
      // The server rate-limits it (requests in the first 3 s after connect
      // are ignored — player_pool.hpp onReceive), so poll like the real
      // 0.3.7 client does until the reply arrives.
      const scores = await new Promise<Uint8Array | null>((resolve) => {
        const timer = setInterval(() => wire.sendRpc(155, new Uint8Array(0)), 1500);
        const giveUp = setTimeout(() => {
          clearInterval(timer);
          resolve(null);
        }, 12_000);
        listeners.push({
          id: 155,
          fn: (body) => {
            clearInterval(timer);
            clearTimeout(giveUp);
            resolve(body);
          },
        });
        wire.sendRpc(155, new Uint8Array(0));
      });
      assert.ok(scores !== null, 'RPC 155 reply (scores/pings stream) arrived');
      // one {u16 id, i32 score, u32 ping} triple = 10 bytes minimum
      assert.ok(scores.length >= 10, `scores/pings stream has entries (${scores.length}B)`);
      // one {u16 id, i32 score, u32 ping} triple = 10 bytes minimum
      assert.ok(scores.length >= 10, `scores/pings stream arrived (${scores.length}B)`);

      // wire alive during sync: bridge kept relaying after the first sync
      const statsAtSync = bridge.sessions()[0];
      assert.ok(statsAtSync !== undefined, 'relay session still open during sync');
      assert.ok(statsAtSync.udpIn > 0, 'datagrams flowed back from the server through the bridge');
      await waitFor('inbound datagrams after first sync', () => {
        const s = bridge.sessions()[0];
        return s !== undefined && s.udpIn > statsAtSync.udpIn;
      }, 8000);

      // the server sees us: query count went up by one
      const after = await queryInfo(HOST, PORT, { timeoutMs: 2000 });
      assert.equal(after.players, before.players + 1, 'server player count includes the WS client');

      // diagnostics (not load-bearing): ACK-timed RTT over the WS path
      assert.ok(raknet.rtt > 0 && raknet.rtt < 1000, `sane rtt (${raknet.rtt.toFixed(1)} ms)`);
    } finally {
      // unconditional cleanup: the sync loop (30 Hz) and the RakNet tick
      // (25 ms) intervals would keep the test process alive otherwise
      session?.stop();
      raknet?.close('test done');
      await new Promise((r) => setTimeout(r, 200));
      transport.close();
      await bridge.close();
    }
  },
);
