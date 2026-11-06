/**
 * Offline reproduction of the 2026-10-23 public-join defect (RevolutionX,
 * ~1,700 reliable-ordered RPC/s): the browser client closed itself with
 * "ordered hold overflow" after ~58 s.
 *
 * A fake server feeds a REAL RakNetClient (actual codec + reliability layer,
 * fake clock/timers, no UDP/WS/DNS/network) with a flood of reliable-ordered
 * messages whose message numbers are interleaved with unreliable-sequenced
 * ones (RakNet 3.x uses ONE u16 message-number counter for all messages), and
 * answers the client's ACKs with timer-based retransmission. The wire protocol
 * has no NAKs, so "recovery" here means: the server's RTO resend of an unACKed
 * message is accepted, the ordering gap closes and the hold buffer drains.
 */
import assert from 'node:assert/strict';
import { describe, test, type TestContext } from 'node:test';
import { RakNetClient } from './client.js';
import {
  MessageId, Reliability, SAMP_PETARDED, deobfuscateDatagram, encodeAckDatagram, encodeDatagram,
  isReliable, parseDatagram, AckRangeList, type RaknetMessage,
} from './protocol.js';
import { SAMP_AUTH_TABLE } from './tables.js';
import type { Transport } from './transport.js';

const PORT = 7777;
const APP_ID = 220;
const SEQ_ID = 200;

class Clock {
  nowMs = 100_000;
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
    context.mock.method(Date, 'now', () => this.nowMs);
    context.mock.method(globalThis, 'setTimeout', ((cb: (...a: unknown[]) => void, delay = 0, ...args: unknown[]) => this.schedule(() => cb(...args), delay)) as unknown as typeof setTimeout);
    context.mock.method(globalThis, 'setInterval', ((cb: (...a: unknown[]) => void, delay = 0, ...args: unknown[]) => this.schedule(() => cb(...args), Math.max(1, delay), Math.max(1, delay))) as unknown as typeof setInterval);
    context.mock.method(globalThis, 'clearTimeout', ((h: unknown) => this.clear(h)) as typeof clearTimeout);
    context.mock.method(globalThis, 'clearInterval', ((h: unknown) => this.clear(h)) as typeof clearInterval);
  }
}

type Sent = { message: RaknetMessage; sentAt: number };

/** Fake open.mp-like server endpoint. Handshake first, then scripted traffic. */
class FloodServer implements Transport {
  readonly mtu = 1500;
  closed = false;
  private receive: (bytes: Uint8Array, addr: string) => void = () => {};
  nextNumber = 0; // shared by ALL messages, reliable or not (RakNet 3.x)
  orderedIndex = 0;
  seqIndex = 0;
  readonly unacked = new Map<number, Sent>();
  /** Datagrams whose message numbers intersect this set are dropped (once per entry use). */
  dropNumbersOnce = new Set<number>();
  /** The next N retransmission datagrams are lost as well. */
  dropResends = 0;
  droppedAt: number | null = null;
  rto = 100;
  resent = 0;
  datagrams = 0;
  private handshakeDone = false;
  constructor(readonly clock: Clock) {}
  onReceive(cb: (bytes: Uint8Array, addr: string) => void): void { this.receive = cb; }
  close(): void { this.closed = true; }
  private toClient(plain: Uint8Array): void { if (!this.closed) this.receive(Uint8Array.from(plain), 'fake:7777'); }
  private reply(bytes: Uint8Array): void { this.clock.schedule(() => this.toClient(bytes), 1); }

  /** client -> server wire datagram */
  send(wire: Uint8Array): void {
    const plain = deobfuscateDatagram(wire, PORT); assert.ok(plain);
    if (plain.length === 3 && plain[0] === MessageId.ID_OPEN_CONNECTION_REQUEST) {
      const cookie = (plain[1]! | (plain[2]! << 8)) ^ SAMP_PETARDED;
      this.reply(cookie === 0xc0de ? Uint8Array.of(MessageId.ID_OPEN_CONNECTION_REPLY, 0) : Uint8Array.of(MessageId.ID_OPEN_CONNECTION_COOKIE, 0xde, 0xc0));
      return;
    }
    const decoded = parseDatagram(plain);
    if (decoded.ackRanges) for (const r of decoded.ackRanges) for (let n = r.min; n <= r.max; n++) this.unacked.delete(n);
    const acks = new AckRangeList();
    for (const m of decoded.messages) {
      if (isReliable(m.reliability)) acks.insert(m.messageNumber);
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
      }
    }
    if (acks.size) this.reply(encodeAckDatagram(acks));
  }

  // ---- scripted traffic -------------------------------------------------
  private counter = 0;
  /** Build one app message. `kind` picks reliability; each consumes one shared message number. */
  makeMessage(kind: 'ordered' | 'sequenced' | 'reliable'): RaknetMessage {
    const n = this.counter++;
    const data = Uint8Array.of(kind === 'sequenced' ? SEQ_ID : APP_ID, n & 255, (n >>> 8) & 255, (n >>> 16) & 255);
    const messageNumber = this.nextNumber++ & 0xffff;
    if (kind === 'ordered') return { messageNumber, reliability: Reliability.RELIABLE_ORDERED, orderingChannel: 2, orderingIndex: this.orderedIndex++ & 0xffff, data };
    if (kind === 'sequenced') return { messageNumber, reliability: Reliability.UNRELIABLE_SEQUENCED, orderingChannel: 1, orderingIndex: this.seqIndex++ & 0xffff, data };
    return { messageNumber, reliability: Reliability.RELIABLE, data };
  }
  /** Transmit one datagram (first transmission); reliable messages join the resend set. */
  transmit(messages: RaknetMessage[]): void {
    for (const m of messages) if (isReliable(m.reliability)) this.unacked.set(m.messageNumber, { message: m, sentAt: this.clock.nowMs });
    this.wire(messages, false);
  }
  private wire(messages: RaknetMessage[], isResend: boolean): void {
    this.datagrams++;
    const lostByNumber = messages.some((m) => this.dropNumbersOnce.has(m.messageNumber));
    if (lostByNumber && !isResend) {
      this.droppedAt ??= this.clock.nowMs;
      for (const m of messages) this.dropNumbersOnce.delete(m.messageNumber);
      return;
    }
    if (isResend && this.dropResends > 0) { this.dropResends--; return; }
    this.toClient(encodeDatagram(messages));
  }
  /** RakNet 3.x style timer retransmission: unACKed reliable messages older than the RTO. */
  startResendTimer(): void {
    this.clock.schedule(() => {
      const due = [...this.unacked.values()].filter((s) => this.clock.nowMs - s.sentAt >= this.rto);
      for (let i = 0; i < due.length; i += 14) {
        const chunk = due.slice(i, i + 14);
        for (const s of chunk) s.sentAt = this.clock.nowMs;
        this.resent += chunk.length;
        this.wire(chunk.map((s) => s.message), true);
      }
    }, 25, 25);
  }
}

type Internals = {
  state: string; recvBase: number; recvHoles: number[]; orderedExpected: number[];
  orderedHeld: { index: number }[][]; resend: Map<number, unknown>;
};
const inspect = (c: RakNetClient) => c as unknown as Internals;

async function connectedPair(context: TestContext) {
  const clock = new Clock(); clock.install(context);
  const server = new FloodServer(clock);
  const client = new RakNetClient(server, { timeoutMs: 12_000 });
  const closed: string[] = [];
  const app: number[] = []; // ordered/reliable app payload counters in delivery order
  const seq: number[] = [];
  client.onClose((reason) => closed.push(reason));
  client.onUserMessage((id, bytes) => {
    const n = bytes[0]! | (bytes[1]! << 8) | (bytes[2]! << 16);
    (id === APP_ID ? app : seq).push(n);
  });
  const connecting = client.connect('127.0.0.1', PORT, { timeoutMs: 12_000 });
  await Promise.resolve(); clock.advance(30); await connecting;
  assert.equal(client.connected, true);
  server.startResendTimer();
  context.after(() => { client.close('fixture cleanup'); clock.advance(100); });
  return { clock, server, client, closed, app, seq };
}

/** Drive `seconds` of server traffic at `perSecond` message numbers/s, `unreliableShare` unreliable-sequenced. */
function flood(p: Awaited<ReturnType<typeof connectedPair>>, seconds: number, perSecond: number, unreliableShare: number) {
  const tickMs = 5, perTick = Math.round(perSecond * tickMs / 1000);
  let maxHeld = 0, maxHeldAtMs = 0, sentOrdered = 0, acc = 0;
  const start = p.clock.nowMs;
  p.clock.schedule(() => {
    const batch: RaknetMessage[] = [];
    for (let i = 0; i < perTick; i++) {
      acc += unreliableShare;
      const unreliable = acc >= 1; if (unreliable) acc -= 1;
      batch.push(p.server.makeMessage(unreliable ? 'sequenced' : 'ordered'));
      if (!unreliable) sentOrdered++;
    }
    p.server.transmit(batch);
  }, tickMs, tickMs);
  p.clock.schedule(() => {
    const depth = Math.max(0, ...Array.from(inspect(p.client).orderedHeld, (h) => h?.length ?? 0));
    if (depth > maxHeld) { maxHeld = depth; maxHeldAtMs = p.clock.nowMs - start; }
  }, 10, 10);
  for (let s = 0; s < seconds; s++) p.clock.advance(1000);
  return { get sentOrdered() { return sentOrdered; }, get maxHeld() { return maxHeld; }, get maxHeldAtMs() { return maxHeldAtMs; } };
}

function assertInOrderExactlyOnce(app: number[], expectedCount: number, label: string): void {
  let firstBad = -1;
  for (let i = 0; i < app.length; i++) if (app[i] !== undefined && i > 0 && app[i]! <= app[i - 1]!) { firstBad = i; break; }
  assert.equal(firstBad, -1, `${label}: delivery order violated at ${firstBad}`);
  assert.equal(app.length, expectedCount, `${label}: delivered ${app.length} of ${expectedCount} (ACKed messages must never be silently discarded)`);
}

describe('ordered flood: receive-window saturation and hold overflow (2026-10-23 RevolutionX)', () => {
  describe('negative regressions (fail on the pre-fix client)', () => {
    test('3,000 message numbers/s for 40 s: every ACKed ordered message is delivered once, in order, no close', async (context) => {
      const p = await connectedPair(context);
      const run = flood(p, 40, 3000, 0.05);
      p.clock.advance(1000);
      assert.deepEqual(p.closed, [], 'connection must stay up');
      assertInOrderExactlyOnce(p.app, run.sentOrdered, 'flood');
      assert.ok(run.maxHeld < 64, `loss-free link: hold depth ${run.maxHeld} must stay tiny`);
      assert.equal(p.server.unacked.size, 0, 'everything ACKed');
      assert.ok(inspect(p.client).recvHoles.length <= 0x4000, 'receive window bounded');
    });

    test('same flood with one lost datagram and a lost first resend: gap closes quickly, hold stays bounded', async (context) => {
      const p = await connectedPair(context);
      p.clock.advance(1);
      const lostFrom = p.server.nextNumber + 3000 * 25; // ~25 s into the flood
      for (let k = 0; k < 15; k++) p.server.dropNumbersOnce.add((lostFrom + k) & 0xffff);
      p.server.dropResends = 1; // first retransmission datagram lost too
      const run = flood(p, 40, 3000, 0.05);
      p.clock.advance(1000);
      assert.deepEqual(p.closed, [], 'no "ordered hold overflow" close');
      assert.notEqual(p.server.droppedAt, null, 'fixture really dropped a datagram');
      assertInOrderExactlyOnce(p.app, run.sentOrdered, 'lossy flood');
      // RTO 100 ms + lost resend + next timer round: hold covers ~0.4 s of ordered traffic at most
      assert.ok(run.maxHeld > 0, 'the loss really created an ordering gap');
      assert.ok(run.maxHeld < 2500, `hold depth ${run.maxHeld} within what ~0.8 s of traffic can legitimately queue`);
      assert.equal(p.server.unacked.size, 0);
    });

    test('a retransmission whose message number already left the receive window is still delivered (ACK means delivered)', async (context) => {
      const p = await connectedPair(context);
      // ordered idx 0 is lost; 40,000 reliable-unordered messages follow (more than half the u16 number space)
      p.server.rto = 3000; // the lost message's retransmission only happens after the burst
      const first = p.server.makeMessage('ordered');
      p.server.unacked.set(first.messageNumber, { message: first, sentAt: p.clock.nowMs });
      let unordered = 0;
      for (let d = 0; d < 40_000 / 30; d++) {
        const batch: RaknetMessage[] = [];
        for (let i = 0; i < 30; i++) { batch.push(p.server.makeMessage('reliable')); unordered++; }
        p.server.transmit(batch);
        p.clock.advance(1); // keeps the whole run inside the 12 s hole lifetime
      }
      assert.equal(p.server.resent, 0, 'fixture: the resend has not happened yet');
      p.clock.advance(3000); // the server's own RTO timer now retransmits the lost ordered message
      assert.ok(p.server.resent >= 1);
      assert.deepEqual(p.closed, []);
      assert.equal(p.app.length, unordered + 1, 'all unordered messages and the late ordered resend delivered');
      assert.equal(new Set(p.app).size, p.app.length, 'no duplicate delivery');
      assert.equal(p.server.unacked.size, 0);
    });
  });

  describe('positive controls', () => {
    test('a permanently lost ordered message still ends the connection loudly at the hold cap, with diagnostics', async (context) => {
      const p = await connectedPair(context);
      p.server.rto = 60_000; // the peer never retransmits within the run
      for (let k = 0; k < 15; k++) p.server.dropNumbersOnce.add((p.server.nextNumber + 3000 * 2 + k) & 0xffff);
      flood(p, 10, 3000, 0.05);
      assert.equal(p.closed.length, 1);
      assert.match(p.closed[0]!, /^ordered hold overflow \(channel 2, \d+ held, expected index \d+, gap \d+ ms\)$/);
      assert.ok(p.client.receiveStats().orderedHeldMax >= 8193);
    });
    test('receiveStats exposes window/hold/gap counters and no NAKs exist on this wire', async (context) => {
      const p = await connectedPair(context);
      for (let k = 0; k < 15; k++) p.server.dropNumbersOnce.add((p.server.nextNumber + 3000 * 3 + k) & 0xffff);
      flood(p, 12, 3000, 0.05);
      p.clock.advance(500);
      const st = p.client.receiveStats();
      assert.equal(st.naksSent, 0);
      assert.ok(st.orderedHeldMax > 0 && st.orderedHeldMax < 2500);
      assert.ok(st.orderedGapMaxMs >= 90 && st.orderedGapMaxMs < 1000, `gap ${st.orderedGapMaxMs} ms ~ server RTO`);
      assert.ok(st.windowMax <= 0x4000);
      assert.equal(st.orderedHeld, 0);
    });
    test('1,700 message numbers/s (below the window limit) delivers everything with an empty hold', async (context) => {
      const p = await connectedPair(context);
      const run = flood(p, 30, 1700, 0.05);
      p.clock.advance(500);
      assert.deepEqual(p.closed, []);
      assertInOrderExactlyOnce(p.app, run.sentOrdered, 'below-limit flood');
      assert.equal(run.maxHeld, 0);
    });
  });
});
