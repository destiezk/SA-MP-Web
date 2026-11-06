/**
 * Test fixture for the receive/ACK path of RakNetClient: a simulated open.mp-like server transport, fake clock and
 * timers, scripted server->client traffic (reorder / duplication / loss) and capture of every client->server
 * datagram. No sockets, no DNS, no network. Used by client-wire-stats.test.ts and client-ack-coalesce.test.ts.
 */
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { RakNetClient } from './client.js';
import {
  AckRangeList, MessageId, Reliability, SAMP_PETARDED, deobfuscateDatagram, encodeAckDatagram, encodeDatagram,
  isReliable, parseDatagram, type RaknetMessage,
} from './protocol.js';
import { SAMP_AUTH_TABLE } from './tables.js';
import type { Transport } from './transport.js';

export type { RaknetMessage };
export { RakNetClient };

export const PORT = 7777;
export const APP_ID = 220;
export const SEQ_ID = 200;

export class Clock {
  nowMs = 1_000_000;
  /** added to Date.now() only (simulates a stalled thread: timers fire on schedule but the wall clock jumped) */
  skewMs = 0;
  private next = 0;
  readonly timers = new Map<unknown, { due: number; interval: number | null; run: () => void }>();
  schedule(run: () => void, delay = 0, interval: number | null = null): unknown {
    const handle = { id: ++this.next };
    this.timers.set(handle, { due: this.nowMs + Math.max(0, delay), interval, run });
    return handle;
  }
  clear(handle: unknown): void { this.timers.delete(handle); }
  advance(ms: number): void {
    const end = this.nowMs + ms;
    for (;;) {
      let pick: [unknown, { due: number; interval: number | null; run: () => void }] | undefined;
      for (const entry of this.timers) if (entry[1].due <= end && (!pick || entry[1].due < pick[1].due)) pick = entry;
      if (!pick) break;
      this.nowMs = pick[1].due;
      if (pick[1].interval === null) this.timers.delete(pick[0]); else pick[1].due += pick[1].interval;
      pick[1].run();
    }
    this.nowMs = end;
  }
  install(context: TestContext): void {
    context.mock.method(Date, 'now', () => this.nowMs + this.skewMs);
    context.mock.method(globalThis, 'setTimeout', ((cb: (...a: unknown[]) => void, delay = 0, ...args: unknown[]) => this.schedule(() => cb(...args), delay)) as unknown as typeof setTimeout);
    context.mock.method(globalThis, 'setInterval', ((cb: (...a: unknown[]) => void, delay = 0, ...args: unknown[]) => this.schedule(() => cb(...args), Math.max(1, delay), Math.max(1, delay))) as unknown as typeof setInterval);
    context.mock.method(globalThis, 'clearTimeout', ((h: unknown) => this.clear(h)) as typeof clearTimeout);
    context.mock.method(globalThis, 'clearInterval', ((h: unknown) => this.clear(h)) as typeof clearInterval);
  }
}

type Sent = { message: RaknetMessage; sentAt: number };

export interface SecondBucket {
  datagrams: number; // client->server datagrams in this simulated second
  ackOnly: number;
  ackRanges: number;
  ackNumbers: number;
  msgs: number;
}

/** Simulated open.mp-like server. */
export class SimServer implements Transport {
  readonly mtu = 1500;
  closed = false;
  private receive: (bytes: Uint8Array, addr: string) => void = () => {};
  nextNumber = 0;
  orderedIndex = 0;
  seqIndex = 0;
  readonly unacked = new Map<number, Sent>();
  rto = 180; // server RTO = 3 x ping (60 ms)
  resentMessages = 0;
  /** worst (client ACK arrival - first transmission) over all reliable messages, resends excluded by sentAt refresh */
  maxAckLatencyMs = 0;
  /** readable by RakNetClient.receiveStats() like WebSocketTransport.bufferedAmount */
  bufferedAmount = 0;
  datagramsToClient = 0;
  private handshakeDone = false;
  startedAt = 0;
  buckets: SecondBucket[] = [];
  /** when true the server ignores everything from the client (no acks) */
  mute = false;
  /** when true the server answers every client datagram with a 2-byte reply while muted */
  shortReplies = false;
  shortRepliesSent = 0;
  /** client acks are ignored while now < ackBlackoutUntil (server never sees them) */
  ackBlackoutUntil = 0;
  /** reliable messages (from client) received, by number */
  clientReliable: number[] = [];
  /** called for each client datagram after parse */
  onClientDatagram: ((d: ReturnType<typeof parseDatagram>, bytes: number) => void) | null = null;
  constructor(readonly clock: Clock) {}
  onReceive(cb: (bytes: Uint8Array, addr: string) => void): void { this.receive = cb; }
  close(): void { this.closed = true; }
  toClient(plain: Uint8Array): void { if (!this.closed) { this.datagramsToClient++; this.receive(Uint8Array.from(plain), 'fake:7777'); } }
  private reply(bytes: Uint8Array): void { this.clock.schedule(() => this.toClient(bytes), 1); }
  bucket(): SecondBucket {
    const i = Math.floor((this.clock.nowMs - this.startedAt) / 1000);
    while (this.buckets.length <= i) this.buckets.push({ datagrams: 0, ackOnly: 0, ackRanges: 0, ackNumbers: 0, msgs: 0 });
    return this.buckets[i]!;
  }

  send(wire: Uint8Array): void {
    const plain = deobfuscateDatagram(wire, PORT); assert.ok(plain);
    if (plain.length === 3 && plain[0] === MessageId.ID_OPEN_CONNECTION_REQUEST) {
      const cookie = (plain[1]! | (plain[2]! << 8)) ^ SAMP_PETARDED;
      this.reply(cookie === 0xc0de ? Uint8Array.of(MessageId.ID_OPEN_CONNECTION_REPLY, 0) : Uint8Array.of(MessageId.ID_OPEN_CONNECTION_COOKIE, 0xde, 0xc0));
      return;
    }
    const b = this.handshakeDone ? this.bucket() : null;
    const decoded = parseDatagram(plain);
    if (b) {
      b.datagrams++;
      if (decoded.messages.length === 0) b.ackOnly++;
      b.msgs += decoded.messages.length;
      if (decoded.ackRanges) { b.ackRanges += decoded.ackRanges.length; for (const r of decoded.ackRanges) b.ackNumbers += r.max - r.min + 1; }
    }
    this.onClientDatagram?.(decoded, wire.length);
    if (this.mute) {
      if (this.shortReplies) { this.shortRepliesSent++; this.reply(Uint8Array.of(MessageId.ID_CONNECTION_BANNED, 0)); }
      return;
    }
    if (decoded.ackRanges && this.clock.nowMs >= this.ackBlackoutUntil) {
      for (const r of decoded.ackRanges) {
        for (let n = r.min; n <= r.max; n++) {
          const e = this.unacked.get(n);
          if (e) { this.maxAckLatencyMs = Math.max(this.maxAckLatencyMs, this.clock.nowMs - e.sentAt); this.unacked.delete(n); }
        }
      }
    }
    const acks = new AckRangeList();
    for (const m of decoded.messages) {
      if (isReliable(m.reliability)) { acks.insert(m.messageNumber); this.clientReliable.push(m.messageNumber); }
      const id = m.data[0]!;
      if (this.handshakeDone) continue;
      if (id === MessageId.ID_CONNECTION_REQUEST) {
        const challenge = SAMP_AUTH_TABLE[0]!.send;
        this.reply(encodeDatagram([{ messageNumber: 0, reliability: Reliability.RELIABLE, data: Uint8Array.from([MessageId.ID_AUTH_KEY, challenge.length + 1, ...Buffer.from(challenge), 0]) }]));
      } else if (id === MessageId.ID_AUTH_KEY) {
        const accepted = new Uint8Array(13), view = new DataView(accepted.buffer);
        accepted[0] = MessageId.ID_CONNECTION_REQUEST_ACCEPTED;
        view.setUint32(1, 0x0100007f, true); view.setUint16(5, PORT, true); view.setUint16(7, 7, true); view.setUint32(9, 42, true);
        this.reply(encodeDatagram([{ messageNumber: 1, reliability: Reliability.RELIABLE, data: accepted }]));
      } else if (id === MessageId.ID_NEW_INCOMING_CONNECTION) {
        this.reply(encodeDatagram([{ messageNumber: 2, reliability: Reliability.RELIABLE, data: Uint8Array.of(MessageId.ID_RECEIVED_STATIC_DATA) }]));
        this.handshakeDone = true;
        this.nextNumber = 3;
        this.startedAt = this.clock.nowMs;
      }
    }
    if (acks.size) this.reply(encodeAckDatagram(acks));
  }

  private counter = 0;
  /** One app message; every kind consumes one shared message number. */
  makeMessage(kind: 'ordered' | 'sequenced' | 'reliable'): RaknetMessage {
    const n = this.counter++;
    const data = Uint8Array.of(kind === 'sequenced' ? SEQ_ID : APP_ID, n & 255, (n >>> 8) & 255, (n >>> 16) & 255);
    const messageNumber = this.nextNumber++ & 0xffff;
    if (kind === 'ordered') return { messageNumber, reliability: Reliability.RELIABLE_ORDERED, orderingChannel: 2, orderingIndex: this.orderedIndex++ & 0xffff, data };
    if (kind === 'sequenced') return { messageNumber, reliability: Reliability.UNRELIABLE_SEQUENCED, orderingChannel: 1, orderingIndex: this.seqIndex++ & 0xffff, data };
    return { messageNumber, reliability: Reliability.RELIABLE, data };
  }
  /** Register reliable messages for server-side resend; returns the datagram bytes. */
  register(messages: RaknetMessage[]): Uint8Array {
    for (const m of messages) if (isReliable(m.reliability)) this.unacked.set(m.messageNumber, { message: m, sentAt: this.clock.nowMs });
    return encodeDatagram(messages);
  }
  startResendTimer(): void {
    this.clock.schedule(() => {
      const due = [...this.unacked.values()].filter((s) => this.clock.nowMs - s.sentAt >= this.rto);
      for (let i = 0; i < due.length; i += 14) {
        const chunk = due.slice(i, i + 14);
        for (const s of chunk) s.sentAt = this.clock.nowMs;
        this.resentMessages += chunk.length;
        this.toClient(encodeDatagram(chunk.map((s) => s.message)));
      }
    }, 25, 25);
  }
}

export async function connectedPair(context: TestContext, opts: { timeoutMs?: number | 'worker' } = {}) {
  const clock = new Clock(); clock.install(context);
  const server = new SimServer(clock);
  // 'worker' = exactly what samp-worker.ts does: new RakNetClient(t) + connect(host, port) (default timeout 10 s)
  const client = opts.timeoutMs === 'worker' ? new RakNetClient(server) : new RakNetClient(server, { timeoutMs: opts.timeoutMs ?? 12_000 });
  const closed: { reason: string; at: number }[] = [];
  const app: number[] = [];
  const seq: number[] = [];
  client.onClose((reason) => closed.push({ reason, at: clock.nowMs }));
  client.onUserMessage((id, bytes) => {
    const n = bytes[0]! | (bytes[1]! << 8) | (bytes[2]! << 16);
    (id === APP_ID ? app : seq).push(n);
  });
  const connecting = opts.timeoutMs === 'worker' ? client.connect('127.0.0.1', PORT) : client.connect('127.0.0.1', PORT, { timeoutMs: (opts.timeoutMs as number | undefined) ?? 12_000 });
  await Promise.resolve(); clock.advance(30); await connecting;
  assert.equal(client.connected, true);
  server.startResendTimer();
  context.after(() => { client.close('fixture cleanup'); clock.advance(100); });
  return { clock, server, client, closed, app, seq };
}
export type Pair = Awaited<ReturnType<typeof connectedPair>>;

export interface TrafficOpts {
  seconds: number;
  numbersPerSec: number;
  datagramsPerSec: number;
  /** share of numbers that are unreliable-sequenced (remoteUpdate) */
  unreliableShare?: number;
  /** probability a datagram is lost on the way to the client (first transmission only) */
  lossProb?: number;
  /** probability a datagram is delayed by 1..maxReorderMs */
  reorderProb?: number;
  maxReorderMs?: number;
  /** probability a datagram is duplicated */
  dupProb?: number;
  /** probability that ONLY the unreliable numbers of a datagram are removed (they were lost, reliable ones arrive) */
  seed?: number;
}

/** deterministic PRNG */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0x100000000; };
}

/** Schedule server->client traffic; returns stats about what was generated. */
export function startTraffic(p: Pair, o: TrafficOpts) {
  const rnd = rng(o.seed ?? 1);
  const tickMs = 1;
  const dgramsPerTick = o.datagramsPerSec * tickMs / 1000;
  const numbersPerDgram = Math.max(1, Math.round(o.numbersPerSec / o.datagramsPerSec));
  const share = o.unreliableShare ?? 0;
  const gen = { orderedSent: 0, seqSent: 0, datagramsSent: 0, datagramsLost: 0, datagramsDup: 0, datagramsReordered: 0 };
  let acc = 0, shareAcc = 0;
  const end = p.clock.nowMs + o.seconds * 1000;
  const handle = p.clock.schedule(() => {
    if (p.clock.nowMs >= end) { p.clock.clear(handle); return; }
    acc += dgramsPerTick;
    while (acc >= 1) {
      acc -= 1;
      const batch: RaknetMessage[] = [];
      for (let i = 0; i < numbersPerDgram; i++) {
        shareAcc += share;
        const unreliable = shareAcc >= 1; if (unreliable) shareAcc -= 1;
        batch.push(p.server.makeMessage(unreliable ? 'sequenced' : 'ordered'));
        if (unreliable) gen.seqSent++; else gen.orderedSent++;
      }
      gen.datagramsSent++;
      const bytes = p.server.register(batch);
      if (rnd() < (o.lossProb ?? 0)) { gen.datagramsLost++; continue; }
      const deliver = () => p.server.toClient(bytes);
      if (rnd() < (o.reorderProb ?? 0)) { gen.datagramsReordered++; p.clock.schedule(deliver, 1 + Math.floor(rnd() * (o.maxReorderMs ?? 3))); }
      else deliver();
      if (rnd() < (o.dupProb ?? 0)) { gen.datagramsDup++; p.clock.schedule(deliver, 2); }
    }
  }, tickMs, tickMs);
  return gen;
}

export function ackedWithin(server: SimServer): number { return server.unacked.size; }

/** What the real session sends while idle in sustain: ~33 unreliable-sequenced sync/s + RPC 155 (reliable-ordered) every 3 s. */
export function startClientActivity(p: Pair, opts: { syncMs?: number; rpcMs?: number } = {}) {
  const sent = { sync: 0, rpc: 0 };
  p.clock.schedule(() => { sent.sync++; p.client.sendUserMessage(207, new Uint8Array(68), 'unreliableSequenced', 1); }, opts.syncMs ?? 30, opts.syncMs ?? 30);
  p.clock.schedule(() => { sent.rpc++; p.client.sendUserMessage(20, Uint8Array.of(155, 0), 'reliableOrdered', 2); }, opts.rpcMs ?? 3000, opts.rpcMs ?? 3000);
  return sent;
}
