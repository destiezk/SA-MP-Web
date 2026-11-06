/**
 * The unacked-reliable teardown predicate adopted from the SA-MP RakNet fork
 * (ReliabilityLayer.cpp:994) after the 2026-10-30 WTLS characterization
 * (samp-web/docs/HISTORY.md#wtls-connection-lost-2026-10-30/): the OLD per-message first-send clock
 * killed sessions whose OLDEST un-ACKed message passed timeoutMs even while the
 * peer's ACK stream was still alive (the "trickle stall": last ack 8.0 s at our
 * death). The fork dies only when NOTHING has been ACKed for timeoutMs while
 * resends are pending; every inbound ACK restarts the clock, and a peer that
 * never ACKed anything still dies timeoutMs after its first pending send
 * (lastAckTime starts at the first resend, :2401-2403, cleared when the resend
 * list empties, :419). Fake transport + fake clock, no network. Negative-first:
 * the first test fails on the pre-fix client.
 */
import assert from 'node:assert/strict';
import { describe, test, type TestContext } from 'node:test';
import { RakNetClient } from './client.js';
import {
  MessageId, Reliability, SAMP_PETARDED, deobfuscateDatagram, encodeDatagram, isReliable, parseDatagram,
} from './protocol.js';
import { SAMP_AUTH_TABLE } from './tables.js';
import { Clock, connectedPair, startClientActivity, startTraffic, type Pair } from './client-wire-fixture.js';
import type { Transport } from './transport.js';

const PORT = 7777;

/** Handshake-only peer that never sends a single ACK: lastAckInAt stays 0 forever. */
class NoAckServer implements Transport {
  readonly mtu = 1500;
  closed = false;
  private receive: (bytes: Uint8Array, addr: string) => void = () => {};
  private done = false;
  constructor(readonly clock: Clock) {}
  onReceive(cb: (bytes: Uint8Array, addr: string) => void): void { this.receive = cb; }
  close(): void { this.closed = true; }
  private reply(bytes: Uint8Array): void {
    this.clock.schedule(() => { if (!this.closed) this.receive(Uint8Array.from(bytes), 'fake:7777'); }, 1);
  }

  send(wire: Uint8Array): void {
    const plain = deobfuscateDatagram(wire, PORT); assert.ok(plain);
    if (plain.length === 3 && plain[0] === MessageId.ID_OPEN_CONNECTION_REQUEST) {
      const cookie = (plain[1]! | (plain[2]! << 8)) ^ SAMP_PETARDED;
      this.reply(cookie === 0xc0de ? Uint8Array.of(MessageId.ID_OPEN_CONNECTION_REPLY, 0) : Uint8Array.of(MessageId.ID_OPEN_CONNECTION_COOKIE, 0xde, 0xc0));
      return;
    }
    // inbound ACK datagrams are ignored: this peer never ACKs anything
    const decoded = parseDatagram(plain);
    for (const m of decoded.messages) {
      const id = m.data[0]!;
      if (this.done) continue;
      if (id === MessageId.ID_CONNECTION_REQUEST) {
        const challenge = SAMP_AUTH_TABLE[0]!.send;
        this.reply(encodeDatagram([{ messageNumber: 0, reliability: Reliability.RELIABLE, data: Uint8Array.from([MessageId.ID_AUTH_KEY, challenge.length + 1, ...Buffer.from(challenge), 0]) }]));
      } else if (id === MessageId.ID_AUTH_KEY) {
        const accepted = new Uint8Array(13), view = new DataView(accepted.buffer);
        accepted[0] = MessageId.ID_CONNECTION_REQUEST_ACCEPTED;
        view.setUint32(1, 0x0100007f, true); view.setUint16(5, PORT, true); view.setUint16(7, 7, true); view.setUint32(9, 42, true);
        this.reply(encodeDatagram([{ messageNumber: 1, reliability: Reliability.RELIABLE, data: accepted }]));
      } else if (id === MessageId.ID_NEW_INCOMING_CONNECTION) this.done = true;
    }
  }
}

/** The WTLS stall shape: the server's ACK path loses exactly ONE reliable client message, forever. */
function stickOneMessage(p: Pair): number {
  const handshakeReliable = p.server.clientReliable.slice();
  let stuck = -1;
  p.server.onClientDatagram = (d) => {
    if (stuck < 0) {
      const first = d.messages.find((m) => isReliable(m.reliability) && !handshakeReliable.includes(m.messageNumber));
      if (first) stuck = first.messageNumber;
    }
    const i = d.messages.findIndex((m) => m.messageNumber === stuck);
    if (i >= 0) d.messages.splice(i, 1); // never reaches the server's ACK builder
  };
  return stuck;
}

describe('unacked-reliable teardown follows the fork lastAckTime predicate (WTLS 2026-10-30)', () => {
  describe('negative regressions (fail on the pre-fix client)', () => {
    test('trickle stall: a message that is never ACKed survives while other ACKs keep arriving', async (context) => {
      const p = await connectedPair(context, { timeoutMs: 'worker' }); // 10 s, exactly what samp-worker.ts constructs
      startClientActivity(p); // one reliable RPC every 3 s, ACKed ~1-2 ms later
      stickOneMessage(p);
      p.clock.advance(3_100); // RPC #1 sent at ~3 s, now stuck forever
      p.clock.advance(25_000); // the pre-fix client died ~10 s after the stuck first send
      assert.equal(p.closed.length, 0, 'any inbound ACK restarts the clock: the connection stays up');
      assert.equal(p.client.connected, true);
      const s = p.client.receiveStats();
      assert.ok(s.unacked >= 1, 'the stuck message is still pending');
      assert.ok(s.oldestUnackedAgeMs > 10_000, `pre-fix predicate would have fired here (oldest unacked ${s.oldestUnackedAgeMs} ms)`);
      assert.ok(s.msSinceLastAckIn < 4_000, `the ACK stream is alive (last ack ${s.msSinceLastAckIn} ms ago)`);
    });
  });

  describe('positive', () => {
    test('full ACK stop: resends pending with no ACK at all still die on the fork clock', async (context) => {
      const p = await connectedPair(context, { timeoutMs: 'worker' });
      const connectedAt = p.clock.nowMs;
      startClientActivity(p);
      p.clock.advance(1_000);
      p.server.mute = true; // the ACK stream stops here and never recovers
      let guard = 0;
      while (p.closed.length === 0 && guard++ < 4_000) p.clock.advance(5);
      assert.equal(p.closed.length, 1, 'a peer that never ACKs the pending batch is dead');
      assert.match(p.closed[0]!.reason, /^connection lost \(reliable message unacknowledged; /);
      // the batch anchor is the first pending send (~3 s, nothing ACKed since the
      // handshake), so the fork bound is first-send + timeout, not first-send of
      // each individual message
      const detected = p.closed[0]!.at - connectedAt;
      assert.ok(detected >= 13_000 && detected <= 13_600, `batch anchor + timeoutMs (got ${detected} ms)`);
    });

    test('never-ACKed peer: lastAckInAt stays 0 and the first-pending-send anchor still kills after timeoutMs', async (context) => {
      const clock = new Clock(); clock.install(context);
      const server = new NoAckServer(clock);
      const client = new RakNetClient(server, { timeoutMs: 10_000 });
      const closed: { reason: string; at: number }[] = [];
      client.onClose((reason) => closed.push({ reason, at: clock.nowMs }));
      const connecting = client.connect('127.0.0.1', PORT, { timeoutMs: 10_000 });
      await Promise.resolve(); clock.advance(30); await connecting;
      context.after(() => { client.close('fixture cleanup'); clock.advance(100); });
      assert.equal(client.connected, true, 'the handshake completed without a single ACK');
      assert.equal(client.receiveStats().msSinceLastAckIn, 0, 'gauge semantics: 0 means never ACKed (lastAckInAt === 0)');
      clock.advance(9_000);
      assert.equal(closed.length, 0, 'not before timeoutMs');
      clock.advance(1_500);
      assert.equal(closed.length, 1, 'timeoutMs after the first pending send (the handshake messages)');
      assert.match(closed[0]!.reason, /^connection lost \(reliable message unacknowledged; /);
      assert.match(closed[0]!.reason, /last ack -1 ms ago/);
    });

    test('healthy session: ACKs flowing, nothing pending — unaffected past the timeout window', async (context) => {
      const p = await connectedPair(context, { timeoutMs: 'worker' });
      startClientActivity(p);
      startTraffic(p, { seconds: 12, numbersPerSec: 300, datagramsPerSec: 60 });
      p.clock.advance(12_500); // well past timeoutMs with live traffic
      assert.equal(p.closed.length, 0);
      assert.equal(p.client.connected, true);
      const s = p.client.receiveStats();
      assert.ok(s.oldestUnackedAgeMs < 10_000, `nothing stayed pending past the timeout (${s.oldestUnackedAgeMs} ms)`);
      assert.ok(s.msSinceLastAckIn < 10_000, `ACKs keep arriving (last ack ${s.msSinceLastAckIn} ms ago)`);
    });
  });
});
