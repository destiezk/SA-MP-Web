'use strict';
const assert = require('node:assert/strict');
const { nativeRows } = require('./verify-passenger-driveby-predicates.cjs');

/** Reuse the normal native /pmcheck parser. Markers must be unique for this player/run. */
function phaseRows(logs, playerId, tag) {
  const rows = nativeRows(logs).filter((row) => row.playerId === playerId);
  const start = rows.flatMap((row, index) => row.tag === 'horn-start-' + tag ? [index] : []);
  const end = rows.flatMap((row, index) => row.tag === 'horn-end-' + tag ? [index] : []);
  assert.equal(start.length, 1, 'One native horn start marker required: ' + tag);
  assert.equal(end.length, 1, 'One native horn end marker required: ' + tag);
  assert.ok(end[0] > start[0], 'Native horn markers must be ordered');
  return { rows: rows.slice(start[0] + 1, end[0]).filter((row) => row.tag === 'received-sync'), end: rows[end[0]] };
}

function assertNativeIntent(rows, { playerId, vehicleId, role = 'driver', keys = 0, leftRight = 0, upDown = 0 }) {
  assert.ok(rows.length > 0, 'Non-vacuous actual native sync observations required');
  const state = { driver: 2, passenger: 3, foot: 1 }[role];
  assert.ok(state, 'Explicit supported role required');
  for (const row of rows) {
    assert.equal(row.playerId, playerId); assert.equal(row.state, state);
    if (role !== 'foot') { assert.equal(row.vehicleId, vehicleId); assert.equal(row.seat, role === 'driver' ? 0 : 1); }
    else {
      assert.ok(row.vehicleId === 0 || row.vehicleId === 65535, 'On-foot native vehicle must be cleared');
      assert.equal(row.seat, -1, 'On-foot native seat must be cleared');
    }
    assert.equal(row.keys, keys, 'Exact native key mask, not merely a matching horn bit');
    assert.equal(row.leftRight, leftRight); assert.equal(row.upDown, upDown);
    assert.ok(row[role === 'driver' ? 'driverUpdates' : role === 'passenger' ? 'passengerUpdates' : 'footUpdates'] > 0);
    for (const [name, value] of [['driver', row.driverUpdates], ['passenger', row.passengerUpdates], ['foot', row.footUpdates]])
      if (name !== role) assert.equal(value, 0, 'No unintended primary authority: ' + name);
  }
}

function callbacks(logs) {
  return [...logs.matchAll(/\[hornkey\] player=(\d+) new=(\d+) old=(\d+) state=(\d+) vehicle=(\d+) seat=(-?\d+)/g)]
    .map((m) => ({ playerId: +m[1], keys: +m[2], oldKeys: +m[3], state: +m[4], vehicleId: +m[5], seat: +m[6] }));
}

/** This is independent callback evidence. Native key getters alone cannot satisfy it. */
function assertCallbackEdges(logs, { playerId, vehicleId }) {
  const edges = callbacks(logs).filter((row) => row.playerId === playerId && ((row.keys ^ row.oldKeys) & 2));
  assert.equal(edges.length, 2, 'Exactly one native key2 rise and fall for this ordinary press');
  const [rise, fall] = edges;
  assert.equal(rise.oldKeys & 2, 0); assert.equal(rise.keys & 2, 2);
  assert.equal(fall.oldKeys & 2, 2); assert.equal(fall.keys & 2, 0);
  for (const row of edges) { assert.equal(row.state, 2); assert.equal(row.vehicleId, vehicleId); assert.equal(row.seat, 0); }
  return edges;
}

function assertNeutralCallbacks(logs, { playerId, allowRelease = false }) {
  const edges = callbacks(logs).filter((row) => row.playerId === playerId && ((row.keys ^ row.oldKeys) & 2));
  for (const row of edges) {
    assert.ok(allowRelease && !(row.keys & 2), 'Ineligible input cannot create a native horn press');
  }
  return edges;
}

function phaseLog(logs, playerId, tag, terminal = 'released') {
  assert.ok(['end', 'released'].includes(terminal));
  const lines = logs.split('\n');
  const match = (line, kind) => line.includes(`[pmcheck] player=${playerId} tag=horn-${kind}-${tag} `);
  const starts = lines.flatMap((line, index) => match(line, 'arm') ? [index] : []);
  const ends = lines.flatMap((line, index) => match(line, terminal) ? [index] : []);
  assert.equal(starts.length, 1); assert.equal(ends.length, 1); assert.ok(ends[0] > starts[0]);
  return lines.slice(starts[0] + 1, ends[0]).join('\n');
}

function assertHiddenWitness(witness) {
  assert.equal(witness.hidden, true); assert.equal(witness.focused, false); assert.equal(witness.inputAvailable, false);
  const hidden = witness.events.filter((row) => row.type === 'visibilitychange' && row.hidden && row.trusted);
  assert.ok(hidden.length > 0, 'Actual trusted hidden event required, not synthetic visibility injection');
  const boundary = witness.publications.filter((row) => row.type === 'inputAvailability').pop();
  assert.equal(boundary?.available, false, 'Worker unavailable boundary required');
  return hidden[hidden.length - 1];
}
function assertCallbackFixture(source, packetOnly) {
  if (!packetOnly) assert.ok(/public\s+OnPlayerKeyStateChange\s*\(/.test(source) && source.includes('[hornkey]'),
    'Native callback logger missing. Request exclusive proof-owner additive oracle first, or explicitly use --packet-only (no callback acceptance).');
}
module.exports = { assertCallbackFixture, assertCallbackEdges, assertHiddenWitness, assertNativeIntent, assertNeutralCallbacks, callbacks, phaseLog, phaseRows };
