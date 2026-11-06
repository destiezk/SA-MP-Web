/** Unit tests for the pure helpers of scripts/verify-liveness-browser.cjs (negatives first). No browser, no I/O.
 *  Run: node --test samp-web/docs/session-liveness-gate-2026-10-30/browser/verify-liveness-browser.test.cjs */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const h = require(path.join(__dirname, '../../../scripts/verify-liveness-browser.cjs'));

const T0 = 1_000_000;
const ev = (relMs, kind, state, pc = 0) => ({ t: T0 + relMs, kind, pc, state });
const end = (relMs, detail) => ({ t: T0 + relMs, detail });
const summary = (over) => ({ sessionEndMs: 15000, failedMs: 25000, closeKind: 'raknet-backstop', leadMs: -10000, ...over });

test('closeKind separates the backstop, the channel, signaling, a failed listener and unknowns', () => {
  assert.equal(h.closeKind('connection lost (silent peer)'), 'raknet-backstop');
  assert.equal(h.closeKind('connection lost (reliable message unacknowledged for 10000 ms)'), 'raknet-backstop');
  assert.equal(h.closeKind('WebRTC datachannel closed'), 'datachannel');
  assert.equal(h.closeKind('WebRTC signaling socket closed (1006)'), 'signaling');
  assert.equal(h.closeKind('WebRTC peer connection failed'), 'ice-failed-listener');
  assert.equal(h.closeKind('disconnected'), 'other');
  assert.equal(h.closeKind(null), 'none');
});

test('summarizeIce: no ICE failure and no end yields nulls, not zeros (negative)', () => {
  const s = h.summarizeIce({ events: [ev(-500, 'ice', 'connected')], ends: [], tStop: T0, pcId: 0 });
  assert.equal(s.failedMs, null); assert.equal(s.sessionEndMs, null); assert.equal(s.leadMs, null);
  assert.equal(s.closeKind, 'none'); assert.equal(s.sessionEnds, 0);
});

test('summarizeIce ignores other peer connections (a retry PC must not pollute the first)', () => {
  const s = h.summarizeIce({ events: [ev(1000, 'ice', 'failed', 1), ev(5000, 'ice', 'disconnected', 0)], ends: [end(15000, 'connection lost (silent peer)')], tStop: T0, pcId: 0 });
  assert.equal(s.failedMs, null); assert.equal(s.disconnectedMs, 5000);
});

test('summarizeIce: failed after the backstop close gives a NEGATIVE lead; failed before gives a positive one', () => {
  const late = h.summarizeIce({ events: [ev(5200, 'ice', 'disconnected'), ev(30100, 'ice', 'failed'), ev(30100, 'conn', 'failed')], ends: [end(14800, 'connection lost (silent peer)')], tStop: T0, pcId: 0 });
  assert.equal(late.failedMs, 30100); assert.equal(late.leadMs, -15300); assert.equal(late.closeKind, 'raknet-backstop');
  const early = h.summarizeIce({ events: [ev(7000, 'conn', 'failed'), ev(8000, 'ice', 'failed')], ends: [end(14800, 'connection lost (silent peer)')], tStop: T0, pcId: 0 });
  assert.equal(early.failedMs, 7000); assert.equal(early.leadMs, 7800);
});

test('summarizeIce records the DataChannel and app pc.close() times', () => {
  const s = h.summarizeIce({ events: [ev(9000, 'dc-closing'), ev(9100, 'dc-close'), ev(9150, 'pc-close-called')], ends: [end(9200, 'WebRTC datachannel closed')], tStop: T0, pcId: 0 });
  assert.deepEqual([s.dcClosingMs, s.dcCloseMs, s.pcCloseCalledMs, s.sessionEndMs, s.closeKind], [9000, 9100, 9150, 9200, 'datachannel']);
});

test('decideIce: fewer runs than required is INCONCLUSIVE (negative)', () => {
  assert.equal(h.decideIce([summary({ failedMs: 6000, leadMs: 9000 })], { minRuns: 3 }).decision, 'INCONCLUSIVE');
  assert.equal(h.decideIce([summary(), null, summary({ sessionEndMs: null })], { minRuns: 3 }).decision, 'INCONCLUSIVE');
});

test('decideIce: ICE failed that lands after the backstop (or never) keeps the backstop', () => {
  assert.equal(h.decideIce([summary(), summary(), summary({ failedMs: null, leadMs: null })]).decision, 'BACKSTOP_SUFFICIENT');
});

test('decideIce: a lead of exactly 3 s is NOT enough (strictly more than 3 s, every run)', () => {
  const three = summary({ failedMs: 11800, leadMs: 3000 });
  assert.equal(h.decideIce([three, three, three]).decision, 'BACKSTOP_SUFFICIENT');
});

test('decideIce: one run short of the margin makes the result MIXED, not adopt', () => {
  const good = summary({ failedMs: 6000, leadMs: 8800 });
  assert.equal(h.decideIce([good, good, summary({ failedMs: 12500, leadMs: 2300 })]).decision, 'MIXED_DO_NOT_ADOPT');
});

test('decideIce: failed beating the backstop by > 3 s in all runs adopts the listener', () => {
  const good = (lead) => summary({ failedMs: 14800 - lead, leadMs: lead });
  const d = h.decideIce([good(8800), good(7000), good(3200)]);
  assert.equal(d.decision, 'ADOPT_FAILED_LISTENER'); assert.deepEqual(d.leads, [8800, 7000, 3200]);
});

test('decideIce: when the DataChannel close already ends every session no listener is needed', () => {
  const channel = summary({ closeKind: 'datachannel', sessionEndMs: 9000, failedMs: null, leadMs: null });
  const d = h.decideIce([channel, channel, channel]);
  assert.equal(d.decision, 'BACKSTOP_SUFFICIENT'); assert.match(d.reason, /DataChannel/);
});

test('a "failed" that is only seen on a session closed by the failed listener is not credited to the backstop rule', () => {
  const viaListener = summary({ closeKind: 'ice-failed-listener', failedMs: 6000, sessionEndMs: 6010, leadMs: 10 });
  assert.equal(h.decideIce([viaListener, viaListener, viaListener]).decision, 'BACKSTOP_SUFFICIENT');
});

test('parseMembership reads join/part rows of one nickname only', () => {
  const text = [
    '[2026-10-30T08:59:05+0000] [Info] [join] Lvx1 has joined the server (0:192.168.65.1)',
    '[2026-10-30T08:59:06+0000] [Info] [join] Other has joined the server (1:192.168.65.1)',
    '[2026-10-30T08:59:20+0000] [Info] [part] Lvx1 has left the server (0:0)',
    'garbage line',
    '[2026-10-30T08:59:30+0000] [Info] [join] Lvx1 has joined the server (2:192.168.65.1)',
  ].join('\n');
  const rows = h.parseMembership(text, 'Lvx1');
  assert.deepEqual(rows.map((r) => [r.kind, r.id, r.reason]), [['join', 0, undefined], ['part', 0, 0], ['join', 2, undefined]]);
  assert.equal(rows[1].atMs - rows[0].atMs, 15000);
  assert.deepEqual(h.parseMembership(text, 'Nobody'), []);
});

test('parsePmchecks totals driver+passenger+foot updates (a returning player may be seated in a car)', () => {
  const line = '[2026-10-30T09:00:00+0000] [Info] [pmcheck] player=3 tag=post-freeze-20 state=2 vehicle=5 seat=0 interior=0 pos=1,2,3 car=1,2,3 quat=1,0,0,0 velocity=0,0,0 keys=0 ud=0 lr=0 updates=12,0,0 health=100 armour=0';
  const [row] = h.parsePmchecks(line + '\nnoise');
  assert.deepEqual([row.playerId, row.tag, row.driverUpdates, row.footUpdates, row.totalUpdates], [3, 'post-freeze-20', 12, 0, 12]);
  assert.deepEqual(h.parsePmchecks('nothing here'), []);
});

test('maxGapMs / compressTimeline / statusFromBaseline', () => {
  assert.equal(h.maxGapMs([]), 0);
  assert.equal(h.maxGapMs([{ from: 0, to: 1500 }, { from: 2000, to: 22000 }]), 20000);
  const rows = [
    { t: 100, connection: 'closed', session: '', detail: '' },
    { t: 500, connection: 'online', session: 'spawned', detail: '' },
    { t: 900, connection: 'online', session: 'spawned', detail: '' },
    { t: 5000, connection: 'closed', session: '', detail: 'connection lost (silent peer)' },
    { t: 7000, connection: 'online', session: 'classSelection', detail: '' },
  ];
  const fromBaseline = h.statusFromBaseline(rows, 600);
  assert.equal(fromBaseline[0].connection, 'online'); assert.equal(fromBaseline[0].t, 600);
  assert.deepEqual(h.compressTimeline(fromBaseline, 600).map((r) => r.connection), ['online', 'closed', 'online']);
  assert.equal(h.compressTimeline(fromBaseline, 600)[1].relS, 4.4);
});

const frozen = (over = {}) => ({
  durS: 20, tFreezeMs: 1_000_000, tResumeMs: 1_020_000,
  lifecycle: { freeze: true, resume: true }, maxGapMs: 20_050,
  timeline: [{ connection: 'online', session: 'spawned', detail: '', relS: 0 }, { connection: 'closed', session: '', detail: 'connection lost (silent peer)', relS: 20.1 }, { connection: 'online', session: 'spawned', detail: '', relS: 25 }],
  ends: [{ t: 1_020_100, detail: 'connection lost (silent peer)' }],
  final: { connection: 'online', session: 'spawned' }, rejoinClickedSpawn: true,
  membership: [{ kind: 'join', atMs: 990_000, id: 1 }, { kind: 'part', atMs: 1_011_000, id: 1, reason: 0 }, { kind: 'join', atMs: 1_024_000, id: 2 }],
  pmcheck: [{ tag: 'post-freeze-20', playerId: 2, totalUpdates: 40, footUpdates: 40, driverUpdates: 0, passengerUpdates: 0 }], pmTag: 'post-freeze-20', playerIdAfter: 2,
  pageErrors: 0, onlineAgainAtMs: 1_023_000, spawnedAtMs: 1_025_000,
  ...over,
});
const kinds = (rows) => Object.fromEntries(rows.map((r) => [r.id.replace(/^freeze-\d+s-/, ''), r.kind]));

test('evaluateFreeze: a clean freeze -> one end -> rejoin passes every hard invariant', () => {
  const k = kinds(h.evaluateFreeze(frozen()));
  assert.deepEqual(k, { 'took-effect': 'PASS', 'status-timeline': 'PASS', 'session-end-count': 'INFO', 'session-end-consistency': 'PASS', 'rejoin-spawned': 'PASS', 'server-view': 'PASS', 'page-errors': 'PASS', latencies: 'INFO' });
});

test('evaluateFreeze negative: a freeze that did not freeze (no timer gap) fails took-effect', () => {
  assert.equal(kinds(h.evaluateFreeze(frozen({ maxGapMs: 400 })))['took-effect'], 'FAIL');
  assert.equal(kinds(h.evaluateFreeze(frozen({ lifecycle: { freeze: false, resume: true } })))['took-effect'], 'FAIL');
});

test('evaluateFreeze negative: two session ends, or a server part with NO client end, fail the consistency rule', () => {
  assert.equal(kinds(h.evaluateFreeze(frozen({ ends: [{ t: 1, detail: 'a' }, { t: 2, detail: 'b' }] })))['session-end-consistency'], 'FAIL');
  assert.equal(kinds(h.evaluateFreeze(frozen({ ends: [], timeline: [{ connection: 'online', session: 'spawned', detail: '', relS: 0 }, { connection: 'online', session: 'spawned', detail: 'x', relS: 5 }] })))['session-end-consistency'], 'FAIL');
});

test('evaluateFreeze: a survived session (no end, no server part) is consistent and passes', () => {
  const survived = frozen({ ends: [], membership: [{ kind: 'join', atMs: 990_000, id: 1 }], timeline: [{ connection: 'online', session: 'spawned', detail: '', relS: 0 }], pmcheck: [{ tag: 'post-freeze-20', playerId: 2, totalUpdates: 9, footUpdates: 9, driverUpdates: 0, passengerUpdates: 0 }] });
  const k = kinds(h.evaluateFreeze(survived));
  assert.equal(k['session-end-consistency'], 'PASS'); assert.equal(k['status-timeline'], 'PASS'); assert.equal(k['server-view'], 'PASS');
});

test('evaluateFreeze negative: an end without a non-online state, a stuck final state, a missing server row and page errors each FAIL', () => {
  assert.equal(kinds(h.evaluateFreeze(frozen({ timeline: [{ connection: 'online', session: 'spawned', detail: '', relS: 0 }, { connection: 'online', session: 'spawned', detail: 'z', relS: 1 }] })))['status-timeline'], 'FAIL');
  assert.equal(kinds(h.evaluateFreeze(frozen({ final: { connection: 'closed', session: '' } })))['rejoin-spawned'], 'FAIL');
  assert.equal(kinds(h.evaluateFreeze(frozen({ pmcheck: [] })))['server-view'], 'FAIL');
  assert.equal(kinds(h.evaluateFreeze(frozen({ membership: [{ kind: 'join', atMs: 990_000, id: 1 }, { kind: 'part', atMs: 1_011_000, id: 1, reason: 0 }] })))['server-view'], 'FAIL');
  assert.equal(kinds(h.evaluateFreeze(frozen({ pageErrors: 2 })))['page-errors'], 'FAIL');
});

// ---- the in-page RTCPeerConnection observer, exercised against a fake browser global ----
function withFakeWindow(cfg, body) {
  class FakeChannel extends EventTarget { constructor() { super(); this.readyState = 'connecting'; } close() { this.readyState = 'closed'; } }
  class FakePC extends EventTarget {
    constructor(config) { super(); this.config = config; this.iceConnectionState = 'new'; this.connectionState = 'new'; this.nativeCloseCalls = 0; this.channels = []; }
    createDataChannel() { const c = new FakeChannel(); this.channels.push(c); return c; }
    close() { this.nativeCloseCalls += 1; }
  }
  const previous = globalThis.window;
  globalThis.window = { RTCPeerConnection: FakePC };
  try { h.rtcInit(cfg); return body(globalThis.window, FakePC); } finally { globalThis.window = previous; }
}

test('rtcInit: records ICE / connection / DataChannel events with the peer-connection id (observer, app-compatible)', () => {
  withFakeWindow({ swallowClose: false }, (window) => {
    const pc = new window.RTCPeerConnection({ iceServers: [{ urls: 'stun:x' }] });
    assert.ok(pc instanceof window.RTCPeerConnection);
    const channel = pc.createDataChannel('raknet');
    pc.iceConnectionState = 'disconnected'; pc.dispatchEvent(new Event('iceconnectionstatechange'));
    pc.connectionState = 'failed'; pc.dispatchEvent(new Event('connectionstatechange'));
    channel.readyState = 'closed'; channel.dispatchEvent(new Event('close'));
    pc.close();
    const kindsSeen = window.__liveness.ev.map((e) => [e.kind, e.pc, e.state]);
    assert.deepEqual(kindsSeen.filter((k) => k[0] !== 'pc-new' && k[0] !== 'pc-close-called'), [['ice', 0, 'disconnected'], ['conn', 0, 'failed'], ['dc-close', 0, undefined]]);
    assert.equal(pc.nativeCloseCalls, 1, 'swallowClose=false passes the close through');
    assert.match(window.__liveness.ev[0].iceServers, /stun:x/);
  });
});

test('rtcInit: swallowClose defers the native close until releaseAll (the harness keeps observing ICE after the app tears down)', () => {
  withFakeWindow({ swallowClose: true }, (window) => {
    const pc = new window.RTCPeerConnection({});
    pc.close();
    assert.equal(pc.nativeCloseCalls, 0);
    assert.ok(window.__liveness.ev.some((e) => e.kind === 'pc-close-called'));
    window.__liveness.releaseAll();
    assert.equal(pc.nativeCloseCalls, 1);
    window.__liveness.releaseAll();
    assert.equal(pc.nativeCloseCalls, 1, 'idempotent');
  });
});

test('rtcInit: a second peer connection gets the next id (retry PCs never alias the first)', () => {
  withFakeWindow({ swallowClose: true }, (window) => {
    new window.RTCPeerConnection({}); const second = new window.RTCPeerConnection({});
    second.iceConnectionState = 'failed'; second.dispatchEvent(new Event('iceconnectionstatechange'));
    assert.equal(window.__liveness.ev.find((e) => e.kind === 'ice').pc, 1);
  });
});
