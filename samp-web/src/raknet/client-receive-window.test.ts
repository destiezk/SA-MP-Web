/** Real RakNet receive-window regressions, with fake in-memory datagrams/time.
 * No UDP/WS/DNS socket or live server is used. Minimal actual-codec bootstrap
 * precedes linking two actual reliability layers through obfuscation adapters.
 * The66000-message case uses constant application storage and normally takes
 * roughly1.5–2s locally; traffic/queue/time and diagnostic output stay bounded.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test, type TestContext } from 'node:test';
import { RakNetClient } from './client.js';
import {
  AckRangeList, MessageId, Reliability, SAMP_PETARDED, encodeAckDatagram,
  encodeDatagram, deobfuscateDatagram, isReliable, parseDatagram,
  type RaknetMessage,
} from './protocol.js';
import { SAMP_AUTH_TABLE } from './tables.js';
import type { Transport } from './transport.js';
import { DatagramImpairment } from '../../scripts/datagram-impairment.js';

class OfflineClock {
  nowMs = 100_000;
  private next = 0;
  readonly timers = new Map<unknown, { due: number; interval: number | null; run: () => void }>();
  peak = 0;
  schedule(run: () => void, delay = 0, interval: number | null = null): unknown {
    const handle = { id: ++this.next };
    this.timers.set(handle, { due: this.nowMs + Math.max(0, delay), interval, run });
    this.peak = Math.max(this.peak, this.timers.size);
    return handle;
  }
  clear(handle: unknown): void { this.timers.delete(handle); }
  advance(ms: number): void {
    const end = this.nowMs + ms;
    let calls = 0;
    for (;;) {
      const next = [...this.timers].filter(([, t]) => t.due <= end).sort((a, b) => a[1].due - b[1].due)[0];
      if (!next) break;
      assert.ok(++calls <= 100_000, 'bounded fake-clock callbacks');
      this.nowMs = next[1].due;
      if (next[1].interval === null) this.timers.delete(next[0]);
      else next[1].due += next[1].interval;
      next[1].run();
    }
    this.nowMs = end;
  }
  install(context: TestContext): void {
    context.mock.method(Date, 'now', () => this.nowMs);
    context.mock.method(globalThis, 'setTimeout', ((callback: (...args: unknown[]) => void, delay = 0, ...args: unknown[]) => this.schedule(() => callback(...args), delay)) as unknown as typeof setTimeout);
    context.mock.method(globalThis, 'setInterval', ((callback: (...args: unknown[]) => void, delay = 0, ...args: unknown[]) => this.schedule(() => callback(...args), Math.max(1, delay), Math.max(1, delay))) as unknown as typeof setInterval);
    context.mock.method(globalThis, 'clearTimeout', ((handle: unknown) => this.clear(handle)) as typeof clearTimeout);
    context.mock.method(globalThis, 'clearInterval', ((handle: unknown) => this.clear(handle)) as typeof clearInterval);
  }
}
type Delivered = { id: number; channel: number; hex: string };
type Internals = {
  state: string; nextMessageNumber: number; recvBase: number; orderedExpected: number[];
  resend: Map<number, unknown>; outbox: RaknetMessage[];
  orderedHeld: { message: RaknetMessage }[][]; splits: Map<number, unknown>;
  recvHoles: number[]; tickTimer: unknown; openTimer: unknown;
};
/** Diagnostic reads only. No private protocol state is patched or invoked. */
function inspect(client: RakNetClient) {
  const state = client as unknown as Internals;
  const held = state.orderedHeld.flat().filter(Boolean);
  return { state: state.state, orderedExpected: state.orderedExpected[2], nextMessageNumber: state.nextMessageNumber, recvBase: state.recvBase,
    resend: state.resend.size, outbox: state.outbox.length, held: held.length,
    heldBytes: held.reduce((n, entry) => n + entry.message.data.length, 0),
    splits: state.splits.size, recvHoles: state.recvHoles.length,
    tickTimer: state.tickTimer !== null, openTimer: state.openTimer !== null };
}
const PORT = 7777;
class MemoryTransport implements Transport {
  readonly mtu = 1500;
  closed = false;
  linked = false;
  readonly bootstrapEvents: number[] = [];
  private receive: (bytes: Uint8Array, addr: string) => void = () => {};
  route: (wire: Uint8Array) => void = () => { throw new Error('unlinked transport route'); };
  constructor(private readonly clock: OfflineClock) {}
  onReceive(cb: (bytes: Uint8Array, addr: string) => void): void { this.receive = cb; }
  close(): void { this.closed = true; }
  deliver(plain: Uint8Array): void { if (!this.closed) this.receive(Uint8Array.from(plain), 'memory:7777'); }
  send(wire: Uint8Array): void {
    assert.equal(this.closed, false, 'closed transport cannot send');
    if (this.linked) { this.route(Uint8Array.from(wire)); return; }
    const plain = deobfuscateDatagram(wire, PORT); assert.ok(plain);
    const reply = (bytes: Uint8Array) => this.clock.schedule(() => this.deliver(bytes), 1);
    if (plain.length === 3 && plain[0] === MessageId.ID_OPEN_CONNECTION_REQUEST) {
      const cookie = (plain[1]! | (plain[2]! << 8)) ^ SAMP_PETARDED;
      reply(cookie === 0xc0de ? Uint8Array.of(MessageId.ID_OPEN_CONNECTION_REPLY, 0) : Uint8Array.of(MessageId.ID_OPEN_CONNECTION_COOKIE, 0xde, 0xc0));
      return;
    }
    const decoded = parseDatagram(plain), acks = new AckRangeList();
    for (const message of decoded.messages) {
      assert.equal(message.split, undefined);
      if (isReliable(message.reliability)) acks.insert(message.messageNumber);
      const id = message.data[0]!; this.bootstrapEvents.push(id);
      if (id === MessageId.ID_CONNECTION_REQUEST) {
        const challenge = SAMP_AUTH_TABLE[0]!.send;
        reply(encodeDatagram([{ messageNumber: 0, reliability: Reliability.RELIABLE,
          data: Uint8Array.from([MessageId.ID_AUTH_KEY, challenge.length + 1, ...Buffer.from(challenge), 0]) }]));
      } else if (id === MessageId.ID_AUTH_KEY) {
        assert.equal(new TextDecoder().decode(message.data.subarray(2)), SAMP_AUTH_TABLE[0]!.recv);
        const accepted = new Uint8Array(13), view = new DataView(accepted.buffer);
        accepted[0] = MessageId.ID_CONNECTION_REQUEST_ACCEPTED;
        view.setUint32(1, 0x0100007f, true); view.setUint16(5, PORT, true); view.setUint16(7, 7, true); view.setUint32(9, 42, true);
        reply(encodeDatagram([{ messageNumber: 1, reliability: Reliability.RELIABLE, data: accepted }]));
      } else if (id === MessageId.ID_NEW_INCOMING_CONNECTION) {
        // Match the three actual reliable client handshake messages. The ignored
        // static-data message advances receive numbering without fake app delivery.
        reply(encodeDatagram([{ messageNumber: 2, reliability: Reliability.RELIABLE, data: Uint8Array.of(MessageId.ID_RECEIVED_STATIC_DATA) }]));
      }
    }
    if (acks.size) reply(encodeAckDatagram(acks));
  }
}
type LinkPolicy = { loseFirstData?: boolean; loseFirstAck?: boolean; loseAllAcks?: boolean; loseAllData?: boolean; duplicateData?: boolean; holdFirstData?: boolean; duplicateFirstData?: boolean; dropNumbers?: number[] };
function payload(index: number): Uint8Array { return Uint8Array.from({ length: 40 }, (_, n) => (index * 73 + n * 31) & 255); }
function connectDirection(clock: OfflineClock, source: MemoryTransport, target: MemoryTransport) {
  const policy: LinkPolicy = {};
  const trace: { at: number; sha256: string; kind: string; numbers: number[]; orders: number[]; delivered?: boolean }[] = [];
  const record = (entry: (typeof trace)[number]): void => { trace.push(entry); if (trace.length > 256) trace.shift(); };
  let randomDraws: number[] = [];
  let firstApplicationWire: Uint8Array | null = null;
  const scheduler = new DatagramImpairment({
    clock: { now: () => clock.nowMs, setTimer: (cb, delay) => clock.schedule(cb, delay), clearTimer: (handle) => clock.clear(handle) },
    // Targeted whole-datagram fault decisions, not a named percentage profile.
    profile: { delayMs: 1, lossRate: .5, duplicateRate: .5, reorderRate: .5, reorderHoldMs: 10 },
    limits: { maxDatagramBytes: 2048, maxQueueBytes: 65536, maxQueueDatagrams: 128, maxReceivedDatagrams: 100000, maxReceivedBytes: 8388608, maxLifetimeMs: 30000, maxSamples: 64 },
    random: () => { const value = randomDraws.shift(); assert.notEqual(value, undefined); return value!; },
    forward: (wire, metadata) => {
      const plain = deobfuscateDatagram(wire, PORT); assert.ok(plain);
      assert.equal(createHash('sha256').update(wire).digest('hex'), metadata.sha256, 'full encrypted datagram bytes unchanged');
      const decoded = parseDatagram(plain);
      record({ at: clock.nowMs, sha256: metadata.sha256, kind: decoded.messages.length ? 'data' : 'ack',
        numbers: decoded.messages.map((m) => m.messageNumber), orders: decoded.messages.map((m) => m.orderingIndex ?? -1), delivered: true });
      target.deliver(plain); return undefined;
    },
  });
  source.route = (wire) => {
    const plain = deobfuscateDatagram(wire, PORT); assert.ok(plain);
    const decoded = parseDatagram(plain);
    const app = decoded.messages.some((m) => m.data[0]! >= 200);
    if (app && firstApplicationWire === null) firstApplicationWire = Uint8Array.from(wire);
    const ack = decoded.messages.length === 0 && decoded.ackRanges !== null;
    const loss = app && (policy.loseAllData || policy.loseFirstData) || ack && (policy.loseAllAcks || policy.loseFirstAck) || decoded.messages.some((m) => policy.dropNumbers?.includes(m.messageNumber));
    const hold = app && policy.holdFirstData;
    const duplicate = app && (policy.duplicateData || policy.duplicateFirstData);
    if (app) { policy.loseFirstData = false; policy.holdFirstData = false; policy.duplicateFirstData = false; }
    if (ack) policy.loseFirstAck = false;
    randomDraws = [loss ? 0 : .99, duplicate ? 0 : .99, hold ? 0 : .99, .5];
    const kind = scheduler.enqueue(wire);
    record({ at: clock.nowMs, sha256: createHash('sha256').update(wire).digest('hex'), kind,
      numbers: decoded.messages.map((m) => m.messageNumber), orders: decoded.messages.map((m) => m.orderingIndex ?? -1) });
    assert.notEqual(kind, 'rejected');
  };
  return { policy, scheduler, trace, firstApplicationWire: () => firstApplicationWire };
}
async function reliabilityPair(context: TestContext, timeoutMs = 1000) {
  const clock = new OfflineClock(); clock.install(context);
  const transports = [new MemoryTransport(clock), new MemoryTransport(clock)] as const;
  const clients = transports.map((transport) => new RakNetClient(transport, { timeoutMs }));
  const got: Delivered[][] = [[], []], closed: string[][] = [[], []];
  clients.forEach((client, i) => { client.onUserMessage((id, bytes, channel) => got[i]!.push({ id, hex: Buffer.from(bytes).toString('hex'), channel })); client.onClose((reason) => closed[i]!.push(reason)); });
  const connecting = clients.map((client) => client.connect('127.0.0.1', PORT));
  await Promise.resolve(); clock.advance(20); await Promise.all(connecting);
  clients.forEach((client, i) => { assert.equal(client.connected, true); assert.equal(inspect(client).resend, 0); assert.equal(inspect(client).recvBase, 3); assert.equal(inspect(client).nextMessageNumber, 3); assert.deepEqual(got[i], []); });
  const links = [connectDirection(clock, transports[0], transports[1]), connectDirection(clock, transports[1], transports[0])] as const;
  transports.forEach((transport) => { transport.linked = true; });
  const snapshot = () => ({ now: clock.nowMs, timers: clock.timers.size, peakTimers: clock.peak,
    clients: clients.map(inspect), links: links.map((link) => link.scheduler.snapshot()), closed, got });
  const close = () => {
    clients.forEach((client) => client.close('offline fixture cleanup')); clock.advance(60);
    links.forEach((link) => link.scheduler.cancel());
    assert.ok(transports.every((t) => t.closed)); assert.equal(clock.timers.size, 0, 'no fake timers remain after teardown');
    clients.forEach((client) => { const state = inspect(client); assert.equal(state.resend, 0); assert.equal(state.outbox, 0); assert.equal(state.splits, 0); assert.equal(state.tickTimer, false); assert.equal(state.openTimer, false); });
    links.forEach((link) => { assert.equal(link.scheduler.snapshot().pendingBytes, 0); assert.equal(link.scheduler.snapshot().pendingDatagrams, 0); });
  };
  context.after(close);
  return { clock, transports, clients, got, closed, links, snapshot, close };
}


const appBytes = (n: number): Uint8Array => Uint8Array.of(n & 255, (n >>> 8) & 255, (n >>> 16) & 255);
async function exerciseWindow(context: TestContext, inversion: boolean, count: number): Promise<void> {
  const p = await reliabilityPair(context);
  let callbacks = 0;
  // Validate immediately rather than retaining66000 payload/log rows.
  p.clients[1]!.onUserMessage((id, bytes, channel) => {
    assert.equal(id, 220); assert.equal(channel, 2);
    assert.deepEqual(bytes, appBytes(callbacks)); callbacks++;
  });
  if (inversion) Object.assign(p.links[0].policy, { holdFirstData: true, duplicateFirstData: true });
  for (let n = 0; n < 2; n++) p.clients[0]!.sendUserMessage(220, appBytes(n), 'reliableOrdered', 2);
  p.clock.advance(3);
  if (inversion) { assert.equal(callbacks, 0); assert.equal(inspect(p.clients[1]!).held, 1); }
  p.clock.advance(17); assert.equal(callbacks, 2);
  for (let start = 2; start < count; start += 64) {
    for (let n = start; n < Math.min(start + 64, count); n++)
      p.clients[0]!.sendUserMessage(220, appBytes(n), 'reliableOrdered', 2);
    p.clock.advance(4);
  }
  p.clock.advance(300);
  assert.equal(inspect(p.clients[0]!).resend, 0, 'all sent data ACKed independently of app delivery');
  assert.equal(callbacks, count, 'no ACKed new data may be silently discarded as an old duplicate');
  assert.equal(inspect(p.clients[1]!).recvBase, (3 + count) & 0xffff);
  assert.equal(inspect(p.clients[1]!).orderedExpected, count & 0xffff);
  assert.equal(inspect(p.clients[1]!).recvHoles, 0);
  // Replay one retained actual complete encrypted datagram, without retaining
  // the66000 application rows or recreating an application protocol message.
  const replay = p.links[0].firstApplicationWire(); assert.ok(replay);
  p.transports[0].route(replay); p.clock.advance(10); assert.equal(callbacks, count);
  const network = p.links[0].scheduler.snapshot();
  if (inversion) { assert.ok(network.reorderedDeliveries > 0); assert.ok(network.duplicatesForwarded > 0); }
  else assert.equal(network.reorderedDeliveries, 0);
  assert.ok(network.peakQueueDatagrams <= 128 && network.peakQueueBytes <= 65536);
  p.close(); p.clock.advance(60000); assert.equal(callbacks, count); assert.equal(p.clock.timers.size, 0);
}

describe('real RakNet receive-window lifetime', () => {
  describe('negative regressions', () => {
    test('filled initial reorder+duplicate does not poison66000 ordered callbacks across u16 wrap', async (context) => {
      await exerciseWindow(context, true, 66000);
    });
    test('expired receive holes consume following received zeros while preserving a newer live hole', async (context) => {
      const p = await reliabilityPair(context, 300); p.links[0].policy.dropNumbers = [3, 5];
      const send = (n: number, reliability: 'unreliable' | 'reliable') => p.clients[0]!.sendUserMessage(221, appBytes(n), reliability, 2);
      send(3, 'unreliable'); send(4, 'reliable'); p.clock.advance(4);
      assert.equal(inspect(p.clients[1]!).recvBase, 3); assert.equal(inspect(p.clients[1]!).recvHoles, 2);
      p.clock.advance(196); send(5, 'unreliable'); send(6, 'reliable'); p.clock.advance(4);
      p.clock.advance(146); send(7, 'reliable'); p.clock.advance(4);
      assert.equal(inspect(p.clients[1]!).recvBase, 5, 'received4 retired but missing5 remains live');
      assert.equal(inspect(p.clients[1]!).recvHoles, 3);
      p.clock.advance(200); send(8, 'reliable'); p.clock.advance(4);
      assert.equal(inspect(p.clients[1]!).recvBase, 9); assert.equal(inspect(p.clients[1]!).recvHoles, 0);
      assert.deepEqual(p.got[1]!.map((m) => m.hex), [4, 6, 7, 8].map((n) => Buffer.from(appBytes(n)).toString('hex')));
    });
    test('close releases held ordered payloads and hole storage before its once-only callback', async (context) => {
      const p = await reliabilityPair(context); p.links[0].policy.loseFirstData = true;
      for (let n = 0; n < 3; n++) p.clients[0]!.sendUserMessage(220, payload(n), 'reliableOrdered', 2);
      p.clock.advance(3); assert.equal(inspect(p.clients[1]!).heldBytes, 82);
      const closed: ReturnType<typeof inspect>[] = [];
      p.clients[1]!.onClose(() => closed.push(inspect(p.clients[1]!)));
      p.clients[1]!.close('held cache cleanup'); p.clock.advance(60); p.close();
      assert.equal(closed.length, 1); assert.equal(closed[0]!.heldBytes, 0); assert.equal(closed[0]!.held, 0); assert.equal(closed[0]!.recvHoles, 0);
      p.clock.advance(60000); assert.equal(closed.length, 1); assert.equal(p.clock.timers.size, 0);
    });
  });
  describe('positive control', () => {
    test('direct ordered stream66000 retains exact callbacks and rejects old replay across u16 wrap', async (context) => {
      await exerciseWindow(context, false, 66000);
    });
  });
});
