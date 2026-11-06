/**
 * Diagnostics added after the 2026-10-23 RevolutionX disconnect ("connection lost (reliable message
 * unacknowledged)" 284 s into a healthy session): the receive stats must say what the wire did.
 * Negative-first: the first describe blocks fail on the pre-patch client.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { MessageId, Reliability, encodeDatagram, type RaknetMessage } from './protocol.js';
import { APP_ID, connectedPair, startClientActivity, startTraffic } from './client-wire-fixture.js';

describe('orderedOlderDropped counts only real older/late drops (was: every in-order delivery)', () => {
  test('an in-order stream delivers N messages and drops none', async (context) => {
    const p = await connectedPair(context);
    startTraffic(p, { seconds: 3, numbersPerSec: 2000, datagramsPerSec: 150, unreliableShare: 0.05 });
    p.clock.advance(3500);
    const s = p.client.receiveStats();
    assert.ok(p.app.length > 5000);
    assert.equal(s.orderedOlderDropped, 0, 'nothing was older than expected');
    assert.equal(s.orderedDelivered, p.app.length, 'delivered counter equals what the app saw');
  });

  test('a late ordered resend with a NEW message number but an old ordering index is an older drop', async (context) => {
    const p = await connectedPair(context);
    startTraffic(p, { seconds: 1, numbersPerSec: 1000, datagramsPerSec: 100 });
    p.clock.advance(1200);
    const before = p.client.receiveStats();
    const stale: RaknetMessage = {
      messageNumber: p.server.nextNumber++ & 0xffff, reliability: Reliability.RELIABLE_ORDERED,
      orderingChannel: 2, orderingIndex: 3, data: Uint8Array.of(APP_ID, 0, 0, 0),
    };
    p.server.toClient(encodeDatagram([stale]));
    const after = p.client.receiveStats();
    assert.equal(after.orderedOlderDropped, before.orderedOlderDropped + 1);
    assert.equal(after.orderedDelivered, before.orderedDelivered);
  });

  test('messages delivered by draining the hold are counted as delivered', async (context) => {
    const p = await connectedPair(context);
    p.server.nextNumber = 50;
    const mk = (idx: number): RaknetMessage => ({
      messageNumber: p.server.nextNumber++ & 0xffff, reliability: Reliability.RELIABLE_ORDERED,
      orderingChannel: 2, orderingIndex: idx, data: Uint8Array.of(APP_ID, idx, 0, 0),
    });
    const m0 = mk(0), m1 = mk(1), m2 = mk(2);
    p.server.toClient(encodeDatagram([m2]));
    p.server.toClient(encodeDatagram([m1]));
    assert.equal(p.client.receiveStats().orderedHeld, 2);
    p.server.toClient(encodeDatagram([m0]));
    const s = p.client.receiveStats();
    assert.deepEqual(p.app, [0, 1, 2]);
    assert.equal(s.orderedDelivered, 3);
    assert.equal(s.orderedOlderDropped, 0);
  });
});

describe('wire counters match what the server really saw', () => {
  test('datagramsOut / ackOnlyDatagramsOut / ackRangesOut / ackNumbersOut equal the capture', async (context) => {
    const p = await connectedPair(context);
    p.clock.advance(100);
    const base = p.client.receiveStats();
    const seen = { datagrams: 0, ackOnly: 0, ranges: 0, numbers: 0 };
    p.server.onClientDatagram = (d) => {
      seen.datagrams++;
      if (d.messages.length === 0) seen.ackOnly++;
      if (d.ackRanges) { seen.ranges += d.ackRanges.length; for (const r of d.ackRanges) seen.numbers += r.max - r.min + 1; }
    };
    startClientActivity(p);
    startTraffic(p, { seconds: 3, numbersPerSec: 1500, datagramsPerSec: 120, unreliableShare: 0.1, reorderProb: 0.1, lossProb: 0.02, seed: 5 });
    p.clock.advance(4000);
    const s = p.client.receiveStats();
    assert.equal(s.datagramsOut - base.datagramsOut, seen.datagrams);
    assert.equal(s.ackOnlyDatagramsOut - base.ackOnlyDatagramsOut, seen.ackOnly);
    assert.equal(s.ackRangesOut - base.ackRangesOut, seen.ranges);
    assert.equal(s.ackNumbersOut - base.ackNumbersOut, seen.numbers);
    assert.ok(s.peakDatagramsOutPerS >= 100 && s.peakAckNumbersOutPerS >= 1000);
    assert.ok(s.datagramsIn > 300 && s.reliableIn > 3000 && s.messagesIn >= s.reliableIn);
  });

  test('server ACKs are counted (ackDatagramsIn, ackNumbersIn, msSinceLastAckIn)', async (context) => {
    const p = await connectedPair(context);
    const base = p.client.receiveStats();
    p.client.sendUserMessage(20, Uint8Array.of(155, 0), 'reliableOrdered', 2);
    p.clock.advance(50);
    const s = p.client.receiveStats();
    assert.equal(s.ackNumbersIn - base.ackNumbersIn, 1);
    assert.ok(s.ackDatagramsIn > base.ackDatagramsIn);
    assert.ok(s.msSinceLastAckIn <= 50);
    p.clock.advance(2000);
    assert.ok(p.client.receiveStats().msSinceLastAckIn >= 2000);
  });
});

describe('what the client knows when the server goes quiet', () => {
  test('2-byte datagrams while connected are counted with their first byte; they do not close the client', async (context) => {
    const p = await connectedPair(context);
    p.server.toClient(Uint8Array.of(MessageId.ID_CONNECTION_BANNED, 0));
    p.server.toClient(Uint8Array.of(MessageId.ID_CONNECTION_BANNED, 0));
    p.clock.advance(10);
    const s = p.client.receiveStats();
    assert.equal(s.shortDatagrams, 2);
    assert.equal(s.shortLastId, MessageId.ID_CONNECTION_BANNED);
    assert.equal(p.client.connected, true);
    assert.equal(p.closed.length, 0);
  });

  test('unacked gauges + resend counters while the peer is mute; the close reason carries the evidence', async (context) => {
    const p = await connectedPair(context, { timeoutMs: 'worker' });
    startClientActivity(p);
    p.clock.advance(1000);
    p.server.mute = true; p.server.shortReplies = true;
    p.clock.advance(4000); // RPC at t=3 s is now unacked
    const mid = p.client.receiveStats();
    assert.ok(mid.unacked >= 1 && mid.oldestUnackedAgeMs > 500 && mid.oldestUnackedAgeMs < 4000);
    assert.ok(mid.resendMessages >= 1 && mid.resendRounds >= 1);
    assert.ok(mid.rtoMs >= 30);
    assert.ok(mid.shortDatagrams > 50);
    assert.ok(mid.msSinceLastAckIn >= 3000);
    assert.ok(mid.msSinceLastRealDatagram >= 3000, 'the server stopped sending real datagrams');
    assert.ok(mid.msSinceLastDatagram <= 50, 'but the 2-byte replies keep the generic last-datagram age near 0');
    let guard = 0;
    while (p.closed.length === 0 && guard++ < 6000) p.clock.advance(5);
    assert.equal(p.closed.length, 1);
    const reason = p.closed[0]!.reason;
    assert.match(reason, /^connection lost \(reliable message unacknowledged; /, 'the old prefix is preserved (harness predicates match it)');
    // fork ReliabilityLayer.cpp:994 predicate: the clock is the last ACK (here the
    // handshake ACKs, ~0.2 s into the session), so "no ack" is the oldest number
    assert.match(
      reason,
      /no ack for \d+ ms, oldest sent \d+ ms ago, \d+ unacked, last real datagram \d+ ms ago, last ack \d+ ms ago, \d+ short datagrams, last short id 36\)$/,
    );
  });

  test('maxTickLagMs reports an event-loop stall of the worker', async (context) => {
    const p = await connectedPair(context);
    p.clock.advance(200);
    assert.ok(p.client.receiveStats().maxTickLagMs <= 1);
    p.clock.skewMs = 400; // the worker thread was stalled for 400 ms: the next tick sees the wall clock 400 ms ahead
    p.clock.advance(30);
    p.clock.skewMs = 0;
    const lag = p.client.receiveStats().maxTickLagMs;
    assert.ok(lag >= 350 && lag <= 450, `lag ${lag}`);
  });

  test('transport.bufferedAmount is exposed (gauge + peak at send time), 0 when the transport has none', async (context) => {
    const p = await connectedPair(context);
    assert.equal(p.client.receiveStats().bufferedAmount, 0);
    p.server.bufferedAmount = 4321;
    p.client.sendUserMessage(20, Uint8Array.of(155, 0), 'reliableOrdered', 2);
    p.server.bufferedAmount = 17;
    const s = p.client.receiveStats();
    assert.equal(s.bufferedAmount, 17);
    assert.equal(s.peakBufferedAmount, 4321);
  });
});
