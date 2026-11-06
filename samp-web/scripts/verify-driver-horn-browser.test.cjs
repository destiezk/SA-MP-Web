'use strict';
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { assertCallbackFixture, assertCallbackEdges, assertHiddenWitness, assertNativeIntent, assertNeutralCallbacks, phaseLog, phaseRows } = require('./verify-driver-horn-predicates.cjs');
function line(tag, overrides = {}) {
  const r = { player: 4, state: 2, vehicle: 9, seat: 0, keys: 2, ud: 0, lr: 0, updates: '12,0,0', ...overrides };
  return `[pmcheck] player=${r.player} tag=${tag} state=${r.state} vehicle=${r.vehicle} seat=${r.seat} interior=0 pos=1,2,3 car=1,2,3 quat=1,0,0,0 velocity=0,0,0 keys=${r.keys} ud=${r.ud} lr=${r.lr} updates=${r.updates} health=100.00000 armour=0.00000 aimMode=4 weapon=0 ammo=0`;
}
const expected = { playerId: 4, vehicleId: 9, keys: 2 };
function log(...lines) { return lines.join('\n'); }
function row(overrides) { return phaseRows(log(line('horn-start-h'), line('received-sync', overrides), line('horn-end-h')), 4, 'h').rows; }
const rise = '[hornkey] player=4 new=2 old=0 state=2 vehicle=9 seat=0';
const fall = '[hornkey] player=4 new=0 old=2 state=2 vehicle=9 seat=0';
describe('driver horn verifier negative cases', () => {
  it('refuses the default callback claim before launch when only native packet getters exist', () => {
    for (const fixture of ['PassengerMotionLog()', 'public OnPlayerKeyStateChange(playerid,newkeys,oldkeys) {}', '[hornkey]'])
      assert.throws(() => assertCallbackFixture(fixture, false));
  });
  it('rejects missing, duplicate, reversed or unrelated native markers', () => {
    for (const rows of [[line('received-sync')], [line('horn-start-h'), line('horn-start-h'), line('horn-end-h')],
      [line('horn-end-h'), line('horn-start-h')], [line('horn-start-h', { player: 5 }), line('horn-end-h', { player: 5 })]])
      assert.throws(() => phaseRows(log(...rows), 4, 'h'));
  });
  it('rejects vacuous observations, stale cached horn, incorrect signed axes and primary mode leaks', () => {
    assert.throws(() => assertNativeIntent([], expected));
    for (const wrong of [{ player: 5 }, { state: 3 }, { vehicle: 10 }, { seat: 1 }, { keys: 0 }, { keys: 6 },
      { ud: -128 }, { lr: 128 }, { updates: '0,0,0' }, { updates: '12,1,0' }, { updates: '12,0,1' }]) {
      // Wrong player must still reach the authority predicate rather than being silently filtered away.
      const parsed = require('./verify-passenger-driveby-predicates.cjs').nativeRows(line('received-sync', wrong));
      assert.throws(() => assertNativeIntent(parsed, expected));
    }
    assert.throws(() => assertNativeIntent(row(), { ...expected, keys: 0 }));
  });
  it('rejects a passenger horn, on-foot native crouch bit and old primary counters', () => {
    assert.throws(() => assertNativeIntent(row({ state: 3, seat: 1, updates: '0,12,0' }), { ...expected, role: 'passenger', keys: 0 }));
    assert.throws(() => assertNativeIntent(row({ state: 1, vehicle: 0, seat: -1, updates: '0,0,12' }), { ...expected, role: 'foot', keys: 0 }));
    assert.throws(() => assertNativeIntent(row({ state: 3, seat: 1, keys: 0, updates: '1,12,0' }), { ...expected, role: 'passenger', keys: 0 }));
  });
  it('cannot call native key getters, a rise only, reversed edges or duplicate callbacks callback acceptance', () => {
    for (const value of [line('received-sync'), rise, log(fall, rise), log(rise, fall, rise), log(rise.replace('vehicle=9', 'vehicle=8'), fall),
      log(rise.replace('state=2', 'state=3'), fall), log(rise.replace('seat=0', 'seat=1'), fall)]) assert.throws(() => assertCallbackEdges(value, expected));
  });
  it('rejects an unchanged key callback echo as a horn edge and brackets callbacks by the correct player', () => {
    assert.throws(() => assertCallbackEdges(log('[hornkey] player=4 new=2 old=2 state=2 vehicle=9 seat=0', fall), expected));
    const raw = log(line('horn-arm-h', { player: 5 }), rise, fall, line('horn-released-h', { player: 5 }));
    assert.throws(() => phaseLog(raw, 4, 'h'));
  });
  it('rejects an independent native callback rise even if stable packet-key getters are neutral', () => {
    assertNativeIntent(row({ keys: 0 }), { ...expected, keys: 0 });
    assert.throws(() => assertNeutralCallbacks(log(rise, fall), expected));
    assert.throws(() => assertNeutralCallbacks(rise.replace('state=2', 'state=3'), { ...expected, allowRelease: true }));
  });
  it('requires actual hidden/worker suspension evidence rather than mere page focus loss', () => {
    const good = { hidden: true, focused: false, inputAvailable: false, events: [{ type: 'visibilitychange', hidden: true, trusted: true }], publications: [{ type: 'inputAvailability', available: false }] };
    for (const modify of [(v) => { v.hidden = false; }, (v) => { v.focused = true; }, (v) => { v.inputAvailable = true; },
      (v) => { v.events[0].trusted = false; }, (v) => { v.publications[0].available = true; }]) {
      const value = structuredClone(good); modify(value); assert.throws(() => assertHiddenWitness(value));
    }
  });
});
describe('driver horn verifier positive cases', () => {
  it('permits an explicit packet-only limit or a fixture containing the independent callback oracle', () => {
    assertCallbackFixture('PassengerMotionLog()', true);
    assertCallbackFixture('public OnPlayerKeyStateChange(playerid,newkeys,oldkeys) { printf("[hornkey]"); }', false);
  });
  it('reads exact H/CapsLock horn2, combined W8/Space128/steering and independent S32 masks', () => {
    assertNativeIntent(row(), expected);
    assertNativeIntent(row({ keys: 138, lr: -128 }), { ...expected, keys: 138, leftRight: -128 });
    assertNativeIntent(row({ keys: 34 }), { ...expected, keys: 34 });
    assertNativeIntent(row({ keys: 10 }), { ...expected, keys: 10 }); // engine0 retains actual W intent, propulsion is separate
  });
  it('accepts neutral passenger211 and foot207 only with the correct native primary authority', () => {
    assertNativeIntent(row({ state: 3, seat: 1, keys: 0, updates: '0,12,0' }), { ...expected, role: 'passenger', keys: 0 });
    assertNativeIntent(row({ state: 1, vehicle: 0, seat: -1, keys: 0, updates: '0,0,12' }), { ...expected, role: 'foot', keys: 0 });
  });
  it('checks a held negative interval before release and permits only a cleanup fall across role retirement', () => {
    const raw = log(line('horn-arm-h'), line('horn-start-h'), line('received-sync', { keys: 0 }), line('horn-end-h'));
    assertNeutralCallbacks(phaseLog(raw, 4, 'h', 'end'), expected);
    assertNeutralCallbacks(fall.replace('state=2', 'state=3'), { ...expected, allowRelease: true });
    assert.throws(() => assertNeutralCallbacks(fall, expected));
  });
  it('brackets native callback rise/fall separately from normal packet-key observations', () => {
    const raw = log(rise.replace('player=4', 'player=5'), line('horn-arm-h'), rise, line('received-sync'), fall, line('horn-released-h'));
    assert.equal(assertCallbackEdges(phaseLog(raw, 4, 'h'), expected).length, 2);
  });
});
