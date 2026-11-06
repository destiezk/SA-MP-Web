/**
 * Bridge unit tests (in-process): target validation, idle timeout, and
 * the load-bearing property — 1:1 datagram preservation (order, boundaries,
 * binary safety including zero bytes and 1500-byte payloads) between a
 * WebSocket client and a UDP target.
 *
 * Server side is the real bridge (startBridge); the UDP side is a local echo
 * responder; the WS client is the `ws` package (close-code assertions) and,
 * for the signaling test, the real SignalClient (global WebSocket).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import WebSocket from 'ws';
import {
  startBridge,
  parseTargetParam,
  isIcmpDerivedUdpError,
  type BridgeHandle,
} from './server.js';
import { SignalClient } from './signal.js';

function seededBytes(len: number, seed: number): Uint8Array {
  const out = new Uint8Array(len);
  let x = seed >>> 0;
  for (let i = 0; i < len; i++) {
    x = (x + 0x6d2b79f5) >>> 0;
    let t = x;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    out[i] = (t ^ (t >>> 14)) & 0xff;
  }
  return out;
}

interface UdpEcho {
  port: number;
  /** datagrams as they arrived on the UDP side (copies). */
  received: Uint8Array[];
  dispose(): void;
}

function startUdpEcho(): Promise<UdpEcho> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const received: Uint8Array[] = [];
    socket.on('message', (msg: Buffer, rinfo: dgram.RemoteInfo) => {
      received.push(new Uint8Array(msg));
      socket.send(msg, rinfo.port, rinfo.address); // echo 1:1
    });
    socket.bind(0, '127.0.0.1', () => {
      resolve({
        port: socket.address().port,
        received,
        dispose: () => socket.close(),
      });
    });
  });
}

interface WsProbe {
  open: Promise<void>;
  closed: Promise<{ code: number; reason: string }>;
  messages: Uint8Array[];
  send(bytes: Uint8Array): void;
  close(): void;
}

function wsProbe(url: string): WsProbe {
  const ws = new WebSocket(url);
  ws.binaryType = 'nodebuffer';
  const messages: Uint8Array[] = [];
  const open = new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (err: Error) => reject(err));
    ws.once('unexpected-response', () => reject(new Error('upgrade rejected')));
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.once('close', (code: number, reason: Buffer) => resolve({ code, reason: reason.toString() }));
  });
  ws.on('message', (data, isBinary) => {
    if (isBinary) messages.push(new Uint8Array(data as Buffer));
  });
  return {
    open,
    closed,
    messages,
    send: (bytes) => ws.send(bytes),
    close: () => ws.close(1000),
  };
}

async function waitFor(what: string, check: () => boolean, timeoutMs = 4000): Promise<void> {
  const t0 = Date.now();
  while (!check()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('target validation and unrestricted relay', async () => {
  assert.deepEqual(parseTargetParam('127.0.0.1:7777'), { host: '127.0.0.1', port: 7777 });
  for (const target of ['nope', '127.0.0.1:0', '127.0.0.1:70000', '[::1]:7777']) assert.equal(parseTargetParam(target), null);
  const bridge = await startBridge({ port: 0 });
  try {
    const malformed = wsProbe(`ws://127.0.0.1:${bridge.port}/?target=nope`);
    assert.equal((await malformed.closed).code, 4400);
    const arbitrary = wsProbe(`ws://127.0.0.1:${bridge.port}/?target=203.0.113.7:7777`);
    await arbitrary.open;
    await waitFor('relay created', () => bridge.sessions().length === 1);
    arbitrary.close();
    await arbitrary.closed;
  } finally { await bridge.close(); }
});

test('bridge relays datagrams 1:1 — order, boundaries, binary safety (zeros, 1500B)', async () => {
  const echo = await startUdpEcho();
  const bridge = await startBridge({ port: 0 });
  try {
    const probe = wsProbe(bridge.wsUrl(`127.0.0.1:${echo.port}`));
    await probe.open;

    // 200 datagrams: sizes cycle empty → 1 → 3 → 7 → 64 → 576 → 1472 → 1500;
    // every 5th is all-zero bytes (binary/NUL safety), the rest seeded random
    const sizes = [0, 1, 3, 7, 64, 576, 1472, 1500];
    const payloads: Uint8Array[] = [];
    for (let i = 0; i < 200; i++) {
      if (i % 5 === 0) payloads.push(new Uint8Array(sizes[i % sizes.length])); // all zeros
      else payloads.push(seededBytes(sizes[i % sizes.length], i + 1));
    }

    for (const p of payloads) probe.send(p);
    await waitFor('all 200 datagrams echoed', () => probe.messages.length === payloads.length, 8000);

    // WS -> UDP: exactly one datagram per message, byte-exact, in order
    assert.equal(echo.received.length, 200, 'one UDP datagram per WS message');
    for (let i = 0; i < payloads.length; i++) {
      assert.equal(echo.received[i].length, payloads[i].length, `udp datagram ${i} boundary preserved`);
      assert.deepEqual([...echo.received[i]], [...payloads[i]], `udp datagram ${i} byte-exact`);
    }
    // UDP -> WS: exactly one message per datagram, byte-exact, in order
    for (let i = 0; i < payloads.length; i++) {
      assert.equal(probe.messages[i].length, payloads[i].length, `ws message ${i} boundary preserved`);
      assert.deepEqual([...probe.messages[i]], [...payloads[i]], `ws message ${i} byte-exact`);
    }

    // session counters agree: 200 in/out on both legs
    const stats = bridge.sessions();
    assert.equal(stats.length, 1);
    assert.equal(stats[0].wsIn, 200);
    assert.equal(stats[0].udpOut, 200);
    assert.equal(stats[0].udpIn, 200);
    assert.equal(stats[0].wsOut, 200);
    assert.ok(stats[0].localPort > 0, 'dedicated ephemeral UDP socket bound');

    probe.close();
  } finally {
    await bridge.close();
    echo.dispose();
  }
});

test('idle timeout closes both sides; traffic in either direction resets it', async () => {
  const echo = await startUdpEcho();
  const bridge = await startBridge({ port: 0, idleTimeoutMs: 250 });
  try {
    const probe = wsProbe(bridge.wsUrl(`127.0.0.1:${echo.port}`));
    await probe.open;

    // keep it alive with traffic every 100 ms (well under the 250 ms timeout)
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 100));
      probe.send(new Uint8Array([i]));
    }
    await waitFor('8 echoes across ~800 ms of activity', () => probe.messages.length === 8, 2000);
    assert.equal(bridge.sessions().length, 1, 'session survived while active');

    // go silent: the bridge must close the WS within ~timeout (+grace)
    const close = await Promise.race([
      probe.closed,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('no idle close')), 2500)),
    ]);
    assert.equal(close.code, 4408);
    await waitFor('session reaped', () => bridge.sessions().length === 0, 2000);
  } finally {
    await bridge.close();
    echo.dispose();
  }
});

test('signal rooms: roles, verbatim relay, peer-left', async () => {
  const bridge = await startBridge({ port: 0, idleTimeoutMs: 60_000 });
  try {
    const a = new SignalClient(`ws://127.0.0.1:${bridge.port}/?signal=room1`, { timeoutMs: 4000 });
    const b = new SignalClient(`ws://127.0.0.1:${bridge.port}/?signal=room1`, { timeoutMs: 4000 });
    // arm the peer-joined capture synchronously: the hub announces roles the
    // moment the second peer connects, which can precede waitOpen() resolving
    const aRoleP = a.waitPeerJoined(4000);
    const bRoleP = b.waitPeerJoined(4000);
    await a.waitOpen();
    await b.waitOpen();

    const aRole = await aRoleP;
    const bRole = await bRoleP;
    assert.equal(aRole, 'initiator', 'first peer offers');
    assert.equal(bRole, 'joiner', 'second peer answers');

    // initiator -> joiner: JSON relayed verbatim
    const offer = { type: 'offer', sdp: 'v=0 fake-offer' };
    const gotOffer = new Promise<unknown>((resolve) => b.onMessage((m) => resolve(m)));
    a.send(offer);
    assert.deepEqual(await gotOffer, offer);

    // joiner -> initiator
    const answer = { type: 'answer', sdp: 'v=0 fake-answer' };
    const gotAnswer = new Promise<unknown>((resolve) => a.onMessage((m) => resolve(m)));
    b.send(answer);
    assert.deepEqual(await gotAnswer, answer);

    // peer-left when one side disconnects
    const leftA = new Promise<unknown>((resolve) => a.onMessage((m) => resolve(m)));
    b.close();
    const left = (await leftA) as { type?: string };
    assert.equal(left.type, 'peer-left');

    a.close();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(bridge.signalRooms().length, 0, 'empty room is reaped');
  } finally {
    await bridge.close();
  }
});

describe('udp socket errors: ICMP-derived ones must not kill the relay session', () => {
  test('non-ICMP errnos are NOT classified non-fatal (negatives first)', () => {
    const withCode = (code: string) => Object.assign(new Error(`boom ${code}`), { code });
    assert.equal(isIcmpDerivedUdpError(withCode('ENOTFOUND')), false, 'DNS failures stay fatal');
    assert.equal(isIcmpDerivedUdpError(withCode('EACCES')), false);
    assert.equal(isIcmpDerivedUdpError(withCode('EADDRINUSE')), false);
    assert.equal(isIcmpDerivedUdpError(new Error('no errno at all')), false);
    // and the full ICMP-derived set IS classified non-fatal
    for (const code of ['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH']) {
      assert.equal(isIcmpDerivedUdpError(withCode(code)), true, code);
    }
  });

  test('a real socket error (unresolvable target) still closes the session with 1011', async () => {
    const bridge = await startBridge({ port: 0 });
    try {
      // 'bad host' fails getaddrinfo without touching the network (ENOTFOUND
      // — not ICMP-derived), exercising the fatal branch
      const probe = wsProbe(`ws://127.0.0.1:${bridge.port}/?target=bad%20host:7777`);
      await probe.open;
      probe.send(new Uint8Array([1]));
      const close = await Promise.race([
        probe.closed,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('real socket error did not close the session')), 4000),
        ),
      ]);
      assert.equal(close.code, 1011);
      await waitFor('session reaped', () => bridge.sessions().length === 0, 2000);
    } finally {
      await bridge.close();
    }
  });

  test('ICMP-derived ECONNREFUSED keeps the relay session up and working', async () => {
    // a bound-then-closed local UDP port: one datagram from the CONNECTED
    // relay socket makes the kernel deliver ICMP port-unreachable as
    // ECONNREFUSED — the exact galaxy run-2 shape (bridge log
    // "udp error: recvmsg ECONNREFUSED") that used to close the session 1011
    const victim = dgram.createSocket('udp4');
    const victimPort = await new Promise<number>((resolve) =>
      victim.bind(0, '127.0.0.1', () => resolve(victim.address().port)),
    );
    await new Promise<void>((resolve) => victim.close(() => resolve()));

    const logs: string[] = [];
    const bridge = await startBridge({
      port: 0,
      log: (...args: unknown[]) => logs.push(args.join(' ')),
    });
    try {
      const probe = wsProbe(bridge.wsUrl(`127.0.0.1:${victimPort}`));
      await probe.open;
      probe.send(new Uint8Array([0]));

      // the ICMP round trip is sub-ms on loopback but delivered async — poll,
      // nudging with retries the way RakNet does, until the classification lands
      let nudges = 1;
      await waitFor(
        'non-fatal ICMP-derived error logged',
        () => {
          if (nudges < 10) probe.send(new Uint8Array([nudges++]));
          return logs.some((l) => l.includes('udp error (non-fatal)'));
        },
        4000,
      );
      assert.equal(bridge.sessions().length, 1, 'session survived the ICMP reject');
      const stillOpen = await Promise.race([
        probe.closed.then((c) => `closed:${c.code}`),
        new Promise<string>((resolve) => setTimeout(() => resolve('still-open'), 300)),
      ]);
      assert.equal(stillOpen, 'still-open', 'the WS was not torn down');

      // the relay is still fully functional: answer on the same port again
      const echo = dgram.createSocket('udp4');
      await new Promise<void>((resolve) => echo.bind(victimPort, '127.0.0.1', () => resolve()));
      echo.on('message', (msg: Buffer, rinfo: dgram.RemoteInfo) => echo.send(msg, rinfo.port, rinfo.address));
      probe.send(new Uint8Array([9]));
      await waitFor('echo after the ICMP reject', () => probe.messages.length === 1, 3000);
      assert.deepEqual([...probe.messages[0]], [9]);

      echo.close();
      probe.close();
    } finally {
      await bridge.close();
    }
  });
});
