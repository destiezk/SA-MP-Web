const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { CASES, assertActiveInput, assertFollow, assertNativeCallbacks, assertReliableCommands, burstPlan, assertProfileEffects, assertClosed } = require('./verify-network-impairment-browser.cjs');
const row = () => ({
  driver: { twin: { passenger: false }, active: { position: [10, 10, 12], quaternion: [0, 0, 0, 1] } },
  passenger: { twin: { passenger: true }, active: { position: [9.5, 10, 12], quaternion: [0, 0, 0, 1] }, rider: [9.9, 10, 12.5], character: { position: [9.9, 10, 12.5] }, camera: [9, 5, 15], rendered: [{ model: 'sultan', position: [9.5, 10, 12] }] },
});
const native = '[2026-10-21T12:00:00] [Info] [enter] 3 vehicle=7 passenger=0\n[Info] [enter] 4 vehicle=7 passenger=1\n[Info] [exit] 4 vehicle=7\n';
const { require: tsxRequire } = require('tsx/cjs/api');
const { DatagramImpairment, DATAGRAM_IMPAIRMENT_PROFILES } = tsxRequire('./datagram-impairment.ts', __filename);
const profile = (name) => new DatagramImpairment({ seed: 42, profile: name === 'burstMoving200' ? { lossBurst: { startMs: 60000, durationMs: 200 } } : DATAGRAM_IMPAIRMENT_PROFILES[name],
  clock: { now: () => 0, setTimer: () => { throw Error('empty snapshot must own no timer'); }, clearTimer: () => {} }, forward: () => undefined }).snapshot().profile;
const direction = (name, extra = {}) => ({ received: 500, written: 499, modifiedPayloads: 0, writeFailures: 0, forwardFailures: 0, rejected: 0,
  lost: 0, reorderedDeliveries: 0, duplicatesForwarded: 0, burstLost: 0, selectedHolds: 0, selectedDuplicates: 0, samples: [], profile: profile(name), ...extra });
const network = (name, extra = {}) => ({ connections: [0, 1].map(() => ({ profile: name === 'burstMoving200' ? 'burst200' : name, clientToBridge: direction(name, extra), bridgeToClient: direction(name, extra) })) });
describe('prepared browser proof acceptance predicates (no browser/server launched)', () => {
  describe('negative cases', () => {
    it('rejects a stationary passenger, authority promotion and a detached rendered chassis', () => {
      const stationary = row(); stationary.passenger.active.position = [-30, 10, 12]; assert.throws(() => assertFollow(stationary));
      const driver = row(); driver.passenger.twin.passenger = false; assert.throws(() => assertFollow(driver));
      const hidden = row(); hidden.passenger.rendered = []; assert.throws(() => assertFollow(hidden));
    });
    it('rejects missing/duplicate native callbacks and late duplicated reliable commands', () => {
      assert.throws(() => assertNativeCallbacks(native.replace('[Info] [exit] 4 vehicle=7\n', ''), 3, 4, 7));
      assert.throws(() => assertNativeCallbacks(native + '[Info] [enter] 4 vehicle=7 passenger=1\n', 3, 4, 7));
      assert.throws(() => assertReliableCommands('[Info] [cmd] /pmcheck one\n[Info] [cmd] /pmcheck one\n', [{ text: '/pmcheck one' }]));
    });
    it('requires actual reordering, actual copies and actual loss on every burst direction', () => {
      assert.throws(() => assertProfileEffects('reorder2', network('reorder2', { selectedHolds: 20 })));
      assert.throws(() => assertProfileEffects('duplicate1', network('duplicate1', { selectedDuplicates: 20 })));
      const burst = network('burstMoving200', { burstLost: 10 }); burst.connections[1].bridgeToClient.burstLost = 0;
      assert.throws(() => assertProfileEffects('burstMoving200', burst));
    });
    it('rejects requested-only or immediate fake jitter and premature actual delivery', () => {
      for (const sample of [
        { kind: 'forwarded', requestedDelayMs: 80 },
        { kind: 'forwarded', requestedDelayMs: 80, receivedMs: 100, scheduledMs: 100, deliveredMs: 100 },
        { kind: 'forwarded', requestedDelayMs: 80, receivedMs: 100, scheduledMs: 180, deliveredMs: 179 },
        { kind: 'forwarded', requestedDelayMs: 80, receivedMs: NaN, scheduledMs: 180, deliveredMs: 180 },
      ]) assert.throws(() => assertProfileEffects('jitter80', network('jitter80', { samples: [sample] })));
    });
    it('rejects wrong direct routing/configuration, unexpected effects and dropped queue admission', () => {
      const wrongRoute = network('direct'); wrongRoute.connections[0].profile = 'loss1';
      assert.throws(() => assertProfileEffects('direct', wrongRoute));
      assert.throws(() => assertProfileEffects('direct', network('direct', { profile: profile('jitter80') })));
      for (const key of ['lost', 'burstLost', 'selectedHolds', 'reorderedDeliveries', 'selectedDuplicates', 'duplicatesForwarded', 'rejected'])
        assert.throws(() => assertProfileEffects('direct', network('direct', { [key]: 1 })));
    });
    it('rejects a keyboard phase with gated, hidden or unfocused input', () => {
      for (const witness of [{ inputAvailable: false, hidden: false, hasFocus: true }, { inputAvailable: true, hidden: true, hasFocus: true }, { inputAvailable: true, hidden: false, hasFocus: false }])
        assert.throws(() => assertActiveInput(witness));
    });
    it('rejects FIFO inversions, peer/timer retention and unsafe burst connection spread', () => {
      assert.throws(() => assertProfileEffects('jitter80', network('jitter80', { reorderedDeliveries: 1 })));
      assert.throws(() => burstPlan([{ openedAtMs: 0 }, { openedAtMs: 3000 }], 60000));
      assert.throws(() => assertClosed({ mode: 'closed', pendingBytes: 0, pendingDatagrams: 0, ownedTimers: 1 }));
    });
  });
  describe('positive cases', () => {
    it('allows delayed motion within a bound then requires tighter convergence without a latest211 assertion', () => {
      const moving = row(); moving.passenger.active.position = [6, 10, 12]; moving.passenger.rider = [6.4, 10, 12.5]; moving.passenger.character.position = [...moving.passenger.rider]; moving.passenger.rendered[0].position = [6, 10, 12];
      assert.equal(assertFollow(moving).bodyGap, 4); assert.throws(() => assertFollow(moving, true));
      assert.equal(assertFollow(row(), true).bodyGap, .5);
    });
    it('parses native prefixed logs and repeated different-player commands exactly once each', () => {
      assertNativeCallbacks(native, 3, 4, 7);
      assertReliableCommands('[Info] [cmd] /voinit\n[Info] [cmd] /voinit\n[Info] [cmd] /pmcheck one\n', [{ text: '/voinit' }, { text: '/voinit' }, { text: '/pmcheck one' }]);
    });
    it('keeps moving custom burst distinct from default burst200 and bounds both connection windows', () => {
      assert.deepEqual(CASES.map((c) => c.name), ['direct', 'loss1', 'reorder2', 'jitter80', 'burstMoving200', 'duplicate1']);
      const custom = CASES[4]; assert.equal(custom.profile, 'burst200'); assert.equal(custom.burstStartMs, 60000);
      const p = burstPlan([{ openedAtMs: 20 }, { openedAtMs: 50 }], 60000);
      assert.ok(p.driveAtMs < 60020 && p.driveAtMs + p.driveForMs > 60250);
    });
    it('allows FIFO clamping and arbitrary timer overshoot while recording actual elapsed jitter', () => {
      const sample = { kind: 'forwarded', requestedDelayMs: 50, receivedMs: 100, scheduledMs: 210, deliveredMs: 650 };
      const observed = assertProfileEffects('jitter80', network('jitter80', { samples: [sample] }));
      assert.equal(observed.jitterTiming.length, 4);
      assert.ok(observed.jitterTiming.every((d) => d.minimumElapsedMs === 550 && d.maximumElapsedMs === 550));
      assertActiveInput({ inputAvailable: true, hidden: false, hasFocus: true });
    });
    it('accepts actual scheduler snapshot fields with late fake-clock timer delivery', () => {
      let now = 0, callback = null;
      const scheduler = new DatagramImpairment({ profile: DATAGRAM_IMPAIRMENT_PROFILES.jitter80, seed: 42,
        clock: { now: () => now, setTimer: (cb) => { callback = cb; return cb; }, clearTimer: () => { callback = null; } }, forward: () => undefined });
      for (let n = 0; n < 150; n++) scheduler.enqueue(Uint8Array.of(n & 255));
      now = 1000; const fire = callback; callback = null; assert.equal(typeof fire, 'function'); fire();
      const snapshot = scheduler.snapshot(); assert.equal(snapshot.forwarded, 150); assert.equal(snapshot.timerActive, false);
      const directions = { ...snapshot, written: snapshot.forwarded, modifiedPayloads: 0, writeFailures: 0 };
      const actual = { connections: [0, 1].map(() => ({ profile: 'jitter80', clientToBridge: directions, bridgeToClient: directions })) };
      assert.ok(assertProfileEffects('jitter80', actual).jitterTiming.every((d) => d.minimumElapsedMs === 1000));
    });
    it('accepts exercised independent profiles and complete zero-resource teardown', () => {
      assertProfileEffects('direct', network('direct')); assertProfileEffects('loss1', network('loss1', { lost: 5 }));
      assertProfileEffects('reorder2', network('reorder2', { reorderedDeliveries: 4 })); assertProfileEffects('duplicate1', network('duplicate1', { duplicatesForwarded: 4 }));
      assertProfileEffects('burstMoving200', network('burstMoving200', { burstLost: 6 }));
      assertProfileEffects('jitter80', network('jitter80', { samples: [{ kind: 'forwarded', requestedDelayMs: 80, receivedMs: 100, scheduledMs: 180, deliveredMs: 180 }] }));
      assertClosed({ mode: 'closed', errors: [], connections: [{ clientClosed: true, upstreamClosed: true }], pendingBytes: 0, pendingDatagrams: 0, ownedTimers: 0, serverClients: 0, activeSocketPeers: 0, incomingTcpSockets: 0, incomingHandshakes: 0 });
    });
  });
});
