/**
 * Loopback integration tests: a minimal SA-MP/open.mp-compatible fake server
 * built from the protocol module exercises the full RakNetClient handshake and
 * reliability layer over real UDP sockets on 127.0.0.1 ephemeral ports.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import {
  AckRangeList,
  MessageId,
  OrderingChannel,
  Reliability,
  SAMP_PETARDED,
  authResponseFor,
  buildAuthKeyResponse,
  deobfuscateDatagram,
  encodeAckDatagram,
  encodeDatagram,
  isReliable,
  parseDatagram,
  planSplit,
  splitHeaderBytes,
  usesOrdering,
  type RaknetMessage,
} from './protocol.js';
import { RakNetClient } from './client.js';
import { UDP_HEADER_SIZE } from './udp-transport.js';

async function waitFor(what: string, check: () => boolean, timeoutMs = 4000): Promise<void> {
  const t0 = Date.now();
  while (!check()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function inetOf(ip: string): number {
  const [a, b, c, d] = ip.split('.').map(Number) as [number, number, number, number];
  return ((d << 24) | (c << 16) | (b << 8) | a) >>> 0;
}

interface QueuedSend {
  data: Uint8Array;
  reliability: number;
  channel: number;
  orderingIndex?: number; // manual override for ordering tests
}

/**
 * Fake SA-MP server: implements the fork's offline handshake (cookie +
 * open-connection-reply), the ID_AUTH_KEY challenge from the auth table,
 * ID_CONNECTION_REQUEST_ACCEPTED, plus a minimal reliability layer (ACKs,
 * ordered sends, split sends/reassembly).  Everything decoded from the client
 * goes through the same obfuscation layer the real server enforces.
 */
class FakeServer {
  socket: dgram.Socket;
  port = 0;
  events: string[] = [];
  stage: 'waitOpen' | 'waitConnReq' | 'waitAuth' | 'connected' = 'waitOpen';
  cookie = 0xc0de;
  client: { address: string; port: number } | null = null;

  private nextMessageNumber = 0;
  private orderedWriteIndex = new Array<number>(32).fill(0);
  private acks = new AckRangeList();
  private outbox: RaknetMessage[] = [];
  private splits = new Map<number, Map<number, Uint8Array>>();
  private splitMeta = new Map<number, { count: number; reliability: number; channel?: number; order?: number }>();

  /** messages received from the client (post-reassembly) */
  received: Array<{ id: number; payload: Uint8Array; channel: number | undefined }> = [];
  ackedByClient = new Set<number>();
  /** when true, the first datagram carrying a user message is dropped to exercise client retransmission */
  dropFirstUserDatagram = false;

  onConnected: (() => void) | null = null;

  constructor() {
    this.socket = dgram.createSocket('udp4');
    this.socket.on('message', (msg: Buffer, rinfo: dgram.RemoteInfo) => {
      this.handle(new Uint8Array(msg), rinfo.address, rinfo.port);
    });
  }

  async bind(): Promise<void> {
    await new Promise<void>((resolve) => this.socket.bind(0, '127.0.0.1', () => resolve()));
    this.port = this.socket.address().port;
  }

  dispose(): void {
    try {
      this.socket.close();
    } catch {
      /* ignore */
    }
  }

  private raw(bytes: Uint8Array): void {
    if (!this.client) return;
    this.socket.send(bytes, this.client.port, this.client.address);
  }

  private handle(wire: Uint8Array, address: string, port: number): void {
    // every client->server datagram must pass the obfuscation checksum
    const payload = deobfuscateDatagram(wire, this.port);
    if (payload === null) {
      this.events.push('bad-checksum');
      return;
    }

    if (this.stage === 'waitOpen' && payload.length === 3 && payload[0] === MessageId.ID_OPEN_CONNECTION_REQUEST) {
      this.client = { address, port };
      const xord = payload[1] | (payload[2] << 8);
      if ((xord ^ SAMP_PETARDED) !== this.cookie) {
        this.events.push('cookie-issued');
        this.raw(new Uint8Array([MessageId.ID_OPEN_CONNECTION_COOKIE, this.cookie & 0xff, (this.cookie >> 8) & 0xff]));
        return;
      }
      this.events.push('open-reply');
      this.stage = 'waitConnReq';
      this.raw(new Uint8Array([MessageId.ID_OPEN_CONNECTION_REPLY, 0]));
      return;
    }

    // reliability-layer datagram
    const dgramParsed = (() => {
      try {
        return parseDatagram(payload);
      } catch {
        return null;
      }
    })();
    if (dgramParsed === null) return;

    // emulate loss of the first datagram carrying a user message (post-reassembly ids)
    const looksLikeUserData = (m: RaknetMessage): boolean => m.data.length > 0 && m.data[0] >= MessageId.ID_USER_PACKET_ENUM;
    if (this.dropFirstUserDatagram && dgramParsed.messages.some((m) => looksLikeUserData(m) || m.split !== undefined)) {
      this.dropFirstUserDatagram = false;
      this.events.push('dropped-user-datagram');
      return; // a real drop loses the whole datagram, acks included
    }

    if (dgramParsed.ackRanges) {
      for (const rg of dgramParsed.ackRanges) {
        for (let n = rg.min; ; n = (n + 1) & 0xffff) {
          this.ackedByClient.add(n);
          if (n === rg.max) break;
        }
      }
    }

    for (const m of dgramParsed.messages) {
      if (isReliable(m.reliability)) this.acks.insert(m.messageNumber);
      let full = m;
      if (m.split) {
        const have = this.splits.get(m.split.id) ?? new Map<number, Uint8Array>();
        have.set(m.split.index, m.data);
        this.splits.set(m.split.id, have);
        if (!this.splitMeta.has(m.split.id)) {
          this.splitMeta.set(m.split.id, {
            count: m.split.count,
            reliability: m.reliability,
            channel: m.orderingChannel,
            order: m.orderingIndex,
          });
        }
        const meta = this.splitMeta.get(m.split.id)!;
        if (have.size < meta.count) continue;
        this.splits.delete(m.split.id);
        this.splitMeta.delete(m.split.id);
        const sorted = Array.from(have.entries()).sort((x, y) => x[0] - y[0]);
        let len = 0;
        for (const [, p] of sorted) len += p.length;
        const data = new Uint8Array(len);
        let off = 0;
        for (const [, p] of sorted) {
          data.set(p, off);
          off += p.length;
        }
        full = {
          messageNumber: m.messageNumber,
          reliability: meta.reliability,
          orderingChannel: meta.channel,
          orderingIndex: meta.order,
          data,
        };
      }
      this.onMessage(full);
    }

    this.flush();
  }

  private onMessage(m: RaknetMessage): void {
    if (m.data.length === 0) return;
    const id = m.data[0];
    switch (id) {
      case MessageId.ID_CONNECTION_REQUEST: {
        assert.equal(this.stage, 'waitConnReq');
        this.events.push('conn-req');
        this.stage = 'waitAuth';
        // challenge from the auth table (index 7 for determinism)
        const entry = AUTH_ENTRIES_FOR_TEST[7];
        this.pendingAuthRecv = entry.recv;
        const chal = new Uint8Array(2 + entry.send.length + 1);
        chal[0] = MessageId.ID_AUTH_KEY;
        chal[1] = entry.send.length + 1;
        for (let i = 0; i < entry.send.length; i++) chal[2 + i] = entry.send.charCodeAt(i);
        chal[chal.length - 1] = 0;
        this.queue(chal, Reliability.RELIABLE, 0);
        return;
      }
      case MessageId.ID_AUTH_KEY: {
        assert.equal(this.stage, 'waitAuth');
        assert.equal(m.data[1], 40, 'response must be the 40-char table entry');
        const resp = new TextDecoder().decode(m.data.subarray(2, 2 + m.data[1]));
        assert.equal(resp, this.pendingAuthRecv, 'client must answer with the table response');
        this.events.push('auth-response');
        this.stage = 'connected';
        // ID_CONNECTION_REQUEST_ACCEPTED: [34, clientIp u32, clientPort u16, playerIndex u16, token u32]
        const acc = new Uint8Array(13);
        const dv = new DataView(acc.buffer);
        acc[0] = MessageId.ID_CONNECTION_REQUEST_ACCEPTED;
        dv.setUint32(1, inetOf(this.client!.address), true);
        dv.setUint16(5, this.client!.port, true);
        dv.setUint16(7, 3, true); // playerIndex
        dv.setUint32(9, 0x11223344, true);
        this.queue(acc, Reliability.RELIABLE, 0);
        return;
      }
      case MessageId.ID_NEW_INCOMING_CONNECTION: {
        assert.equal(m.data.length, 7);
        const dv = new DataView(m.data.buffer, m.data.byteOffset, m.data.byteLength);
        assert.equal(dv.getUint32(1, true), inetOf('127.0.0.1'), 'client must echo our address');
        assert.equal(dv.getUint16(5, true), this.port, 'client must echo our port');
        this.events.push('new-incoming');
        this.onConnected?.();
        return;
      }
      default:
        this.received.push({ id, payload: m.data.subarray(1), channel: m.orderingChannel });
        return;
    }
  }

  private pendingAuthRecv = '';

  /** Queue a message to the client (auto splitting when oversized). */
  queue(data: Uint8Array, reliability: number, channel: number, orderingIndex?: number): void {
    const budget = 1500 - UDP_HEADER_SIZE;
    const plan = planSplit(data.length, budget, splitHeaderBytes());
    const msgs: RaknetMessage[] = [];
    const ordered = usesOrdering(reliability);
    const idx =
      orderingIndex !== undefined
        ? orderingIndex & 0xffff
        : ordered && reliability === Reliability.RELIABLE_ORDERED
          ? (this.orderedWriteIndex[channel]++ & 0xffff)
          : ordered
            ? (this.sequencedWriteIndex[channel]++ & 0xffff)
            : undefined;
    const base = {
      messageNumber: this.nextMessageNumber++ & 0xffff,
      reliability,
      orderingChannel: ordered ? channel & 0x1f : undefined,
      orderingIndex: idx,
    };
    if (!plan) {
      msgs.push({ ...base, data });
    } else {
      const splitId = this.nextSplitId++ & 0xffff;
      for (let i = 0; i < plan.count; i++) {
        const off = i * plan.partBytes;
        const len = Math.min(plan.partBytes, data.length - off);
        msgs.push({
          messageNumber: i === 0 ? base.messageNumber : this.nextMessageNumber++ & 0xffff,
          reliability,
          orderingChannel: base.orderingChannel,
          orderingIndex: base.orderingIndex,
          data: data.slice(off, off + len),
          split: { id: splitId, index: i, count: plan.count },
        });
      }
    }
    this.outbox.push(...msgs);
    this.flush();
  }

  /** Send queued messages (with piggybacked or standalone ACKs), plaintext. */
  flush(): void {
    if (this.outbox.length > 0) {
      // one datagram per message keeps the test server simple
      for (const m of this.outbox) this.raw(encodeDatagram([m], this.acks.size > 0 ? this.acks : null));
      this.outbox = [];
    } else if (this.acks.size > 0) {
      this.raw(encodeAckDatagram(this.acks));
    }
  }

  /** Wait until the client has ACKed the given message number. */
  async waitAcked(messageNumber: number): Promise<void> {
    await waitFor(`ack for #${messageNumber}`, () => this.ackedByClient.has(messageNumber));
  }

  private sequencedWriteIndex = new Array<number>(32).fill(0);
  private nextSplitId = 0;
}

import { SAMP_AUTH_TABLE } from './tables.js';
const AUTH_ENTRIES_FOR_TEST = SAMP_AUTH_TABLE;

// ---------------------------------------------------------------------------

async function startServer(): Promise<FakeServer> {
  const s = new FakeServer();
  await s.bind();
  return s;
}

test('full handshake + reliableOrdered exchange + ACKs both ways', async () => {
  const server = await startServer();
  const client = RakNetClient.udp('127.0.0.1', server.port);
  try {

    const got: Array<{ id: number; payload: Uint8Array; channel: number | undefined }> = [];
    client.onUserMessage((id, payload, channel) => got.push({ id, payload, channel }));

    const info = await client.connect('127.0.0.1', server.port, { openRetryMs: 200, timeoutMs: 5000 });
    assert.equal(info.playerIndex, 3);
    assert.equal(info.token, 0x11223344);
    await waitFor('server connected', () => server.events.includes('new-incoming'));
    assert.ok(client.connected);

    // cookie dance happened exactly as the fork prescribes
    assert.ok(server.events.includes('cookie-issued'));
    assert.ok(server.events.includes('open-reply'));
    assert.ok(server.events.includes('conn-req'));
    assert.ok(server.events.includes('auth-response'));

    // server -> client: one reliableOrdered user message on SyncRPC
    server.queue(
      new Uint8Array([200, ...new TextEncoder().encode('hello-from-server')]),
      Reliability.RELIABLE_ORDERED,
      OrderingChannel.SyncRPC,
    );
    await waitFor('client user message', () => got.length > 0);
    assert.equal(got[0].id, 200);
    assert.equal(new TextDecoder().decode(got[0].payload), 'hello-from-server');
    assert.equal(got[0].channel, OrderingChannel.SyncRPC);

    // client -> server: one reliableOrdered user message
    client.sendUserMessage(210, new TextEncoder().encode('hello-from-client'), 'reliableOrdered', OrderingChannel.SyncRPC);
    await waitFor('server user message', () => server.received.some((r) => r.id === 210));
    const rx = server.received.find((r) => r.id === 210)!;
    assert.equal(new TextDecoder().decode(rx.payload), 'hello-from-client');

    // client ACKed the server's reliable messages (0=auth challenge, 1=accepted, 2=user msg)
    await server.waitAcked(0);
    await server.waitAcked(1);
    await server.waitAcked(2);

  } finally {
    client.close('cleanup');
    server.dispose();
  }
});

test('server-side split reassembles on the client', async () => {
  const server = await startServer();
  const client = RakNetClient.udp('127.0.0.1', server.port);
  try {
    const got: Array<{ id: number; payload: Uint8Array }> = [];
    client.onUserMessage((id, payload) => got.push({ id, payload }));
    await client.connect('127.0.0.1', server.port, { openRetryMs: 200, timeoutMs: 5000 });
    await waitFor('server connected', () => server.events.includes('new-incoming'));

    const big = new Uint8Array(3000);
    for (let i = 0; i < big.length; i++) big[i] = (i * 7 + 13) & 0xff;
    server.queue(new Uint8Array([205, ...big]), Reliability.RELIABLE_ORDERED, OrderingChannel.Reliable);

    await waitFor('reassembled 3000-byte message', () => got.length > 0);
    assert.equal(got[0].id, 205);
    assert.equal(got[0].payload.length, 3000);
    assert.deepEqual([...got[0].payload], [...big]);

  } finally {
    client.close('cleanup');
    server.dispose();
  }
});

test('client-side split send reassembles on the server (small MTU)', async () => {
  const server = await startServer();
  const client = RakNetClient.udp('127.0.0.1', server.port, { mtu: 200 });
  try {
    await client.connect('127.0.0.1', server.port, { openRetryMs: 200, timeoutMs: 5000 });
    await waitFor('server connected', () => server.events.includes('new-incoming'));

    const big = new Uint8Array(400);
    for (let i = 0; i < big.length; i++) big[i] = (i * 31 + 5) & 0xff;
    client.sendUserMessage(211, big, 'reliableOrdered', OrderingChannel.SyncRPC);

    await waitFor('server reassembled split user message', () => server.received.some((r) => r.id === 211));
    const rx = server.received.find((r) => r.id === 211)!;
    assert.equal(rx.payload.length, 400);
    assert.deepEqual([...rx.payload], [...big]);

  } finally {
    client.close('cleanup');
    server.dispose();
  }
});

test('out-of-order ordered messages are delivered in order', async () => {
  const server = await startServer();
  const client = RakNetClient.udp('127.0.0.1', server.port);
  try {
    const got: number[] = [];
    client.onUserMessage((id, payload) => got.push(payload[0]));
    await client.connect('127.0.0.1', server.port, { openRetryMs: 200, timeoutMs: 5000 });
    await waitFor('server connected', () => server.events.includes('new-incoming'));

    // send orderingIndex 1 BEFORE 0 on the same channel; client must hold #1
    server.queue(new Uint8Array([200, 1]), Reliability.RELIABLE_ORDERED, OrderingChannel.SyncRPC, 1);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(got.length, 0, 'client must hold the newer ordered message');
    server.queue(new Uint8Array([200, 0]), Reliability.RELIABLE_ORDERED, OrderingChannel.SyncRPC, 0);
    await waitFor('both ordered messages delivered', () => got.length === 2);
    assert.deepEqual(got, [0, 1], 'must deliver in orderingIndex order');

  } finally {
    client.close('cleanup');
    server.dispose();
  }
});

test('dropped datagram is retransmitted by the client RTO timer', async () => {
  const server = await startServer();
  server.dropFirstUserDatagram = true;
  const client = RakNetClient.udp('127.0.0.1', server.port);
  try {
    await client.connect('127.0.0.1', server.port, { openRetryMs: 200, timeoutMs: 5000 });
    await waitFor('server connected', () => server.events.includes('new-incoming'));

    client.sendUserMessage(212, new TextEncoder().encode('must-be-retransmitted'), 'reliable', OrderingChannel.Reliable);
    await waitFor('drop recorded', () => server.events.includes('dropped-user-datagram'));
    await waitFor('retransmission received', () => server.received.some((r) => r.id === 212), 6000);
    const rx = server.received.find((r) => r.id === 212)!;
    assert.equal(new TextDecoder().decode(rx.payload), 'must-be-retransmitted');

  } finally {
    client.close('cleanup');
    server.dispose();
  }
});

test('graceful close delivers ID_DISCONNECTION_NOTIFICATION', async () => {
  const server = await startServer();
  const client = RakNetClient.udp('127.0.0.1', server.port);
  try {
    let closed = '';
    client.onClose((reason) => (closed = reason));
    await client.connect('127.0.0.1', server.port, { openRetryMs: 200, timeoutMs: 5000 });
    await waitFor('server connected', () => server.events.includes('new-incoming'));

    client.close('bye');
    await waitFor('disconnect notification', () => server.received.some((r) => r.id === MessageId.ID_DISCONNECTION_NOTIFICATION));
    // teardown (and thus onClose) is deferred ~50ms so the final send flushes
    await waitFor('onClose fired', () => closed === 'bye');
    assert.ok(!client.connected);

    server.dispose();
  } finally {
    client.close('cleanup');
    server.dispose();
  }
});

test('connect() rejects when the server never answers', async () => {
  const blackHole = dgram.createSocket('udp4');
  await new Promise<void>((res) => blackHole.bind(0, '127.0.0.1', () => res()));
  const port = blackHole.address().port;
  const client = RakNetClient.udp('127.0.0.1', port);
  try {
    await assert.rejects(
      client.connect('127.0.0.1', port, { openRetryMs: 50, timeoutMs: 400 }),
      /connection attempt failed/,
    );
  } finally {
    client.close('cleanup');
    blackHole.close();
  }
});

test('authResponseFor resolves every table challenge', () => {
  for (const e of SAMP_AUTH_TABLE) {
    assert.equal(authResponseFor(e.send), e.recv);
  }
  // sanity: the client builder emits [12, 40, ...]
  const resp = buildAuthKeyResponse(SAMP_AUTH_TABLE[0].recv);
  assert.equal(resp.length, 42);
});
