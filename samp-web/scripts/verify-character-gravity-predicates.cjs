'use strict';
const assert = require('node:assert/strict');
const finiteVector = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const close = (actual, expected, tolerance, label) => assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance, `${label}: ${actual} != ${expected}`);

function assertGravityWitness(row, wire, offline = false) {
  assert.ok(row.gravity && Number.isFinite(row.gravity.accelerationZ), 'Integrated read-only gravity diagnostic required');
  if (offline) assert.equal(row.gravity.wire, null, 'Disconnected root gravity ownership must reset');
  else {
    close(row.receivedGravity, wire, 1e-7, 'Independent received gravity');
    close(row.gravity.wire, wire, 1e-7, 'Integrated wire gravity');
  }
  close(row.gravity.accelerationZ, offline ? -9.81 : -9.81 * wire / .008, 1e-5, 'Explicit relative engine gravity policy');
  assert.equal(row.input.available, true); assert.equal(row.input.hidden, false); assert.equal(row.input.focused, true);
  assert.equal(row.enter.busy, false); assert.equal(row.twin, null);
  assert.ok(finiteVector(row.character.bodyPosition) && finiteVector(row.character.bodyVelocity));
}

/** Fit completed physical velocity against the existing fixed simulation clock; retain observed wall timing independently. */
function assertTrajectory(rows, { wire, offline = false, minimumMs = 500 }) {
  assert.ok(rows.length >= 10, 'At least ten actual physical samples required');
  for (const row of rows) { assertGravityWitness(row, wire, offline); assert.equal(row.character.grounded, false, 'Trajectory samples must be airborne'); }
  const wallDuration = (rows.at(-1).atMs - rows[0].atMs) / 1000;
  assert.ok(wallDuration * 1000 >= minimumMs && wallDuration <= 4, 'Bounded observed wall time required');
  for (let i = 0; i < rows.length; i++) {
    assert.ok(Number.isFinite(rows[i].simulationSeconds), 'Existing fixed simulation clock required');
    if (i) {
      assert.ok(rows[i].atMs > rows[i - 1].atMs && rows[i].atMs - rows[i - 1].atMs <= 1000, 'Monotonic observed sampling with bounded gaps');
      assert.ok(rows[i].simulationSeconds >= rows[i - 1].simulationSeconds, 'Simulation clock cannot rewind');
    }
  }
  rows = rows.filter((row, i) => i === 0 || row.simulationSeconds > rows[i - 1].simulationSeconds);
  assert.ok(rows.length >= 10, 'Distinct advancing physical samples required');
  const duration = rows.at(-1).simulationSeconds - rows[0].simulationSeconds;
  assert.ok(duration * 1000 >= minimumMs && duration <= 4, 'Sufficient actual physical integration required');
  const times = rows.map((row) => row.simulationSeconds - rows[0].simulationSeconds), velocity = rows.map((row) => row.character.bodyVelocity[2]);
  let integral = rows[0].character.bodyPosition[2], maxPositionResidual = 0;
  for (let i = 1; i < rows.length; i++) {
    const dt = times[i] - times[i - 1]; assert.ok(dt > 0 && dt <= 1, 'Bounded advancing physical integration samples');
    integral += (velocity[i - 1] + velocity[i]) * .5 * dt;
    maxPositionResidual = Math.max(maxPositionResidual, Math.abs(rows[i].character.bodyPosition[2] - integral));
  }
  const meanT = times.reduce((a, b) => a + b, 0) / times.length, meanV = velocity.reduce((a, b) => a + b, 0) / velocity.length;
  const divisor = times.reduce((sum, t) => sum + (t - meanT) ** 2, 0);
  const acceleration = times.reduce((sum, t, i) => sum + (t - meanT) * (velocity[i] - meanV), 0) / divisor;
  const expected = offline ? -9.81 : -9.81 * wire / .008;
  const tolerance = Math.max(.35, Math.abs(expected) * .15);
  close(acceleration, expected, tolerance, 'Measured physical acceleration');
  const maxVelocityResidual = Math.max(...velocity.map((v, i) => Math.abs(v - (meanV + acceleration * (times[i] - meanT)))));
  assert.ok(maxVelocityResidual < .7, 'No unexplained velocity reset/impulse within a constant-gravity trace');
  assert.ok(maxPositionResidual < .35, 'Physical displacement must agree with measured velocity, not a forged trajectory');
  return { duration, wallDuration, clockBasis: 'existing play fixed-step water clock', samples: rows.length, expected, acceleration, tolerance, maxPositionResidual, maxVelocityResidual,
    firstPosition: rows[0].character.bodyPosition, lastPosition: rows.at(-1).character.bodyPosition,
    firstVelocity: velocity[0], lastVelocity: velocity.at(-1) };
}

function assertMomentumTransition(before, event, after, nextWire) {
  assert.ok(event && event.kind === 'gravity' && Number.isFinite(event.atMs));
  close(event.gravity, nextWire, 1e-7, 'Actual received gravity event');
  assert.ok(finiteVector(event.velocity) && finiteVector(event.position));
  assert.ok(event.atMs >= before.atMs && after.atMs >= event.atMs && after.atMs - before.atMs <= 300, 'Bounded samples around actual RPC receipt');
  assert.ok(Math.abs(before.character.bodyVelocity[2]) > 2, 'Nontrivial committed falling momentum required');
  assert.ok(Number.isFinite(event.simulationSeconds) && event.simulationSeconds >= before.simulationSeconds && after.simulationSeconds >= event.simulationSeconds);
  const dtBefore = event.simulationSeconds - before.simulationSeconds, dtAfter = after.simulationSeconds - event.simulationSeconds;
  close(event.velocity[2], before.character.bodyVelocity[2] + before.gravity.accelerationZ * dtBefore, .6, 'RPC receipt cannot zero committed velocity');
  close(after.character.bodyVelocity[2], event.velocity[2] + (-9.81 * nextWire / .008) * dtAfter, .6, 'New acceleration preserves existing momentum');
  const predictedDelta = (event.velocity[2] + after.character.bodyVelocity[2]) * .5 * dtAfter;
  close(after.character.bodyPosition[2] - event.position[2], predictedDelta, .25, 'RPC change cannot teleport the capsule');
}

function assertScriptFrozen(rows, wire) {
  assert.ok(rows.length >= 10); const origin = rows[0].character.bodyPosition;
  for (const row of rows) {
    assertGravityWitness(row, wire); assert.equal(row.controlsEnabled, false);
    for (let axis = 0; axis < 3; axis++) { close(row.character.bodyPosition[axis], origin[axis], .003, 'Existing RPC15 physical freeze'); close(row.character.bodyVelocity[axis], 0, .003, 'Frozen actual body velocity'); }
    assert.equal(row.wire.keys ?? 0, 0); assert.equal(row.wire.upDown ?? 0, 0); assert.equal(row.wire.leftRight ?? 0, 0);
  }
}

function assertSupported(row) {
  assert.equal(row.character.grounded, true); assert.ok(row.floor && Number.isFinite(row.floor.body) && finiteVector(row.floor.point));
  const gap = row.character.bodyPosition[2] - row.floor.point[2] - row.character.halfExtents[2];
  assert.ok(gap >= -.005 && gap <= .06, 'Real full-height capsule support required');
  return { body: row.floor.body, point: row.floor.point, gap };
}
function assertCeiling(rows, ceiling) {
  assert.ok(rows.length >= 10 && ceiling && finiteVector(ceiling.point) && Number.isFinite(ceiling.body));
  const first = rows[0], last = rows.at(-1), top = (row) => row.character.bodyPosition[2] + row.character.halfExtents[2];
  assert.ok(ceiling.point[2] - top(first) > .2, 'Actual initial headroom and upward travel required');
  for (const row of rows) assert.ok(top(row) <= ceiling.point[2] + .04, 'Real ceiling must prevent capsule penetration');
  assert.ok(last.character.bodyPosition[2] - first.character.bodyPosition[2] > .2);
  close(top(last), ceiling.point[2] - .02, .08, 'Capsule must reach actual ceiling clearance');
  for (const row of rows.slice(-5)) close(row.character.bodyPosition[2], last.character.bodyPosition[2], .025, 'Actual ceiling contact must stop displacement');
  return { body: ceiling.body, point: ceiling.point, top: top(last) };
}

/** One initial real flight followed by an observed landing; never filter grounded gaps. */
function assertOfflineJump(rows, settled) {
  assert.ok(rows.length >= 10 && rows[0].character.grounded === false, 'Confirmed initial offline jump required');
  const landingIndex = rows.findIndex((row) => row.character.grounded);
  assert.ok(landingIndex >= 10, 'Initial airborne prefix and observed landing tail required');
  const flight = rows.slice(0, landingIndex), landing = rows.slice(landingIndex);
  assert.ok(landing.every((row) => row.character.grounded), 'Grounded gap/re-entry cannot be filtered into one flight');
  for (const row of [...rows, settled]) assertGravityWitness(row, null, true);
  const trajectory = assertTrajectory(flight, { wire: null, offline: true, minimumMs: 500 });
  assert.ok(settled.atMs >= rows.at(-1).atMs, 'Final settled support follows the complete observed jump');
  const support = assertSupported(settled);
  close(settled.character.bodyVelocity[2], 0, .02, 'Actual offline landing must settle vertically');
  return { trajectory, airborneSamples: flight.length, landingSamples: landing.length, support,
    landedAtMs: landing[0].atMs, settledAtMs: settled.atMs };
}

function nativeRows(text) {
  return [...text.matchAll(/\[gproofcheck\] player=(\d+) tag=(\S+) gravity=([-\d.e+]+) state=(\d+) interior=(\d+) controllable=(\d+) pos=([-\d.e+]+),([-\d.e+]+),([-\d.e+]+) velocity=([-\d.e+]+),([-\d.e+]+),([-\d.e+]+) keys=(\d+) ud=(-?\d+) lr=(-?\d+)/gi)].map((m) => ({ playerId: +m[1], tag: m[2], gravity: +m[3], state: +m[4], interior: +m[5], controllable: !!+m[6], position: m.slice(7, 10).map(Number), velocity: m.slice(10, 13).map(Number), keys: +m[13], upDown: +m[14], leftRight: +m[15] }));
}
function assertNative(row, { playerId, wire, before, after, controllable = true, interior = 0 }) {
  assert.ok(row, 'Independent native gravity/getter observation required');
  assert.equal(row.playerId, playerId); assert.equal(row.state, 1); assert.equal(row.interior, interior);
  assert.equal(row.controllable, controllable); close(row.gravity, wire, 1e-7, 'Native GetPlayerGravity');
  assert.equal(row.keys, 0); assert.equal(row.upDown, 0); assert.equal(row.leftRight, 0);
  assert.ok(finiteVector(row.position) && finiteVector(row.velocity));
  for (let axis = 0; axis < 3; axis++) {
    const lo = Math.min(before.character.bodyPosition[axis], after.character.bodyPosition[axis]) - .75;
    const hi = Math.max(before.character.bodyPosition[axis], after.character.bodyPosition[axis]) + .75;
    assert.ok(row.position[axis] >= lo && row.position[axis] <= hi, 'Native primary position must track actual capsule');
    const velocity = row.velocity[axis] * 50;
    const vLo = Math.min(before.character.bodyVelocity[axis], after.character.bodyVelocity[axis]) - 1;
    const vHi = Math.max(before.character.bodyVelocity[axis], after.character.bodyVelocity[axis]) + 1;
    assert.ok(velocity >= vLo && velocity <= vHi, 'Native velocity must preserve existing50Hz conversion');
  }
}
module.exports = { assertOfflineJump, assertCeiling, assertGravityWitness, assertMomentumTransition, assertNative, assertScriptFrozen, assertSupported, assertTrajectory, nativeRows };
