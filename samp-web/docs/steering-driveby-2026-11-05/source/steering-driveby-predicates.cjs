"use strict";
/** Pure predicates for the steering + free-aim drive-by gate (PREPARED, never run against a browser).
 *
 * Nothing here is a native gameplay constant. Every number in STEER is an initial, UNCALIBRATED
 * verifier bound ([JUDGEMENT]); the first live run is diagnostic and may change bounds only with
 * the recorded measurements in the dossier, never by relaxing an assertion to make a run pass.
 * Reuses the clock/input discipline of the accepted moving-coast gate without modifying it.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const base = require(path.join(__dirname, '../../moving-driveby-2026-11-03/source/moving-driveby-predicates.cjs'));
const { clock, assertInput } = base;

const STEER = Object.freeze({
  // Packet 200 LeftRight is a signed pad axis * 128 carried as u16 (padAxis in local-player-sync.ts).
  steerAxisMin: 32, steerAxisFull: 128, minSteerSamples: 4, minSteerWindowMs: 300,
  minArcSpeed: 2, maxSpeed: 14, minYawDeg: 10, maxYawDeg: 120, monotoneFraction: .8, yawNoiseDeg: .05,
  minCurvature: .01, minLateralDeviation: .5, maxArcTravel: 40, maxPhaseMs: 6000, maxFrameGapMs: 125,
  maxStatePubAgeMs: 200, maxShotAgeMs: 25, maxCaptureMs: 25, maxFireLagMs: 400,
  originMaxRadius: 3.5, originMinSeparation: .3, originMaxLateral: 2.5, originMaxLongitudinal: 3, originMaxVertical: 2.5,
  spreadDot: .99, aimSyncTolDeg: 5, maxAimSyncAgeMs: 150, camModes: Object.freeze([53, 55]),
  minTurnForFreeAimDeg: 15, minBodyFrameSpreadDeg: 8, minOffAxisDeg: 20, minOffFixedDeg: 15,
  relayTol: 1e-3, sdOriginTol: 2e-4, driveByWeapons: Object.freeze([28, 29, 32]),
  keyFire: 4, keyAim: 128, lookProbePixels: 40, maxAimIterations: 14, aimDoneDeg: 2.5,
  maxAttempts: 3, maxBurstShots: 8,
});
const tuple = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const quat = (q) => Array.isArray(q) && q.length === 4 && q.every(Number.isFinite) && Math.abs(Math.hypot(...q) - 1) < 1e-3;
const sub = (a, b) => a.map((x, i) => x - b[i]);
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const norm = (a) => Math.hypot(...a);
const unit = (a) => { const n = norm(a); assert.ok(n > 0 && Number.isFinite(n), 'Finite non-zero vector required'); return a.map((x) => x / n); };
const distance = (a, b) => norm(sub(a, b));
const planar = (v) => Math.hypot(v[0], v[1]);
const xyz = (v) => [v.x, v.y, v.z];
const deg = (r) => r * 180 / Math.PI;
const wrapDeg = (d) => { let x = d % 360; if (x > 180) x -= 360; if (x <= -180) x += 360; return x; };
const angleDeg = (a, b) => deg(Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b))))));

/** u16 pad axis (as encoded by padAxis) back to the signed native value. */
function padSigned(u16) {
  assert.ok(Number.isInteger(u16) && u16 >= 0 && u16 <= 0xffff, 'u16 pad axis required');
  return u16 >= 0x8000 ? u16 - 0x10000 : u16;
}
/** Car frame basis from the physics quaternion [x,y,z,w] (same math as the accepted gate: forward = +Y column). */
function basisOf(q) {
  assert.ok(quat(q), 'Unit quaternion [x,y,z,w] required');
  const [x, y, z, w] = q;
  return {
    right: [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)],
    forward: [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)],
    up: [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)],
  };
}
const headingDeg = (q) => { const f = basisOf(q).forward; return deg(Math.atan2(f[1], f[0])); };
/** World vector into the car frame [right, forward, up]. */
function toCarFrame(q, v) { const b = basisOf(q); return [dot(v, b.right), dot(v, b.forward), dot(v, b.up)]; }
/** open.mp GetVehicleRotationQuat prints w,x,y,z; only |delta heading| is used from the server, so handedness cannot flip a verdict. */
const wxyzToXyzw = (q) => [q[1], q[2], q[3], q[0]];

function steerRows(publications, { startEpoch, endEpoch, vehicleId }) {
  return publications.filter((p) => p.type === 'vehicleState' && p.state && p.state.vehicleId === vehicleId
    && p.epoch >= startEpoch && p.epoch <= endEpoch).map((p) => {
    clock(p);
    return { epoch: p.epoch, leftRight: padSigned(p.state.leftRight ?? 0), keys: p.state.keys ?? 0, weapon: (p.state.weapon ?? 0) & 0x3f, position: p.state.position, state: p.state };
  });
}
/** Arc, not a straight: real steering axis on the wire, frames that actually curve, bounded. */
function assertSteerArc({ frames, publications, startEpoch, endEpoch, vehicleId }) {
  assert.ok([startEpoch, endEpoch].every(Number.isFinite) && startEpoch < endEpoch && endEpoch - startEpoch <= STEER.maxPhaseMs, 'Bounded arc phase required');
  const active = frames.filter((r) => r.epoch >= startEpoch && r.epoch <= endEpoch);
  assert.ok(active.length >= 6, 'At least six measured driver frames required');
  for (const f of active) {
    clock(f); assertInput(f.input);
    const a = f.active;
    assert.ok(a && a.vehicleId === vehicleId && a.passenger === false && a.seated === true && a.externallyDriven === false, 'Actual local driver body required');
    assert.ok(tuple(a.position) && tuple(a.velocity) && quat(a.quaternion) && a.groundedWheels > 0, 'Current supported driver pose required');
    assert.ok(planar(a.velocity) <= STEER.maxSpeed, 'Bounded arc speed');
  }
  for (let i = 1; i < active.length; i++) assert.ok(active[i].epoch > active[i - 1].epoch && active[i].epoch - active[i - 1].epoch <= STEER.maxFrameGapMs, 'Fresh progressing driver frames');
  const rows = steerRows(publications, { startEpoch, endEpoch, vehicleId });
  const steered = rows.filter((r) => Math.abs(r.leftRight) >= STEER.steerAxisMin);
  assert.ok(steered.length >= STEER.minSteerSamples, 'Published packet-200 steering axis must be non-zero for several samples (steer input != 0)');
  const sign = Math.sign(steered[0].leftRight);
  assert.ok(steered.every((r) => Math.sign(r.leftRight) === sign), 'One steering direction per arc');
  assert.ok(steered.every((r) => Math.abs(r.leftRight) <= STEER.steerAxisFull), 'Steering axis is bounded by the pad range');
  const t0 = steered[0].epoch, t1 = steered.at(-1).epoch;
  assert.ok(t1 - t0 >= STEER.minSteerWindowMs, 'Steering must be held long enough to form an arc');
  const arc = active.filter((r) => r.epoch >= t0 && r.epoch <= t1);
  assert.ok(arc.length >= 4, 'Driver frames inside the steering window required');
  for (const f of arc) assert.ok(planar(f.active.velocity) >= STEER.minArcSpeed, 'Car must be moving during the arc');
  const heading = arc.map((f) => headingDeg(f.active.quaternion));
  let total = 0, along = 0, noisy = 0;
  const steps = heading.slice(1).map((h, i) => wrapDeg(h - heading[i]));
  total = steps.reduce((s, d) => s + d, 0);
  const dir = Math.sign(total);
  for (const d of steps) if (Math.abs(d) > STEER.yawNoiseDeg) { noisy++; if (Math.sign(d) === dir) along++; }
  assert.ok(Math.abs(total) >= STEER.minYawDeg && Math.abs(total) <= STEER.maxYawDeg, 'Heading must change by an arc-sized angle');
  assert.ok(noisy > 0 && along / noisy >= STEER.monotoneFraction, 'Heading must change in one direction (arc, not a zigzag)');
  const p0 = arc[0].active.position, pn = arc.at(-1).active.position;
  let path_ = 0; for (let i = 1; i < arc.length; i++) path_ += distance(arc[i].active.position, arc[i - 1].active.position);
  assert.ok(path_ > 0 && path_ <= STEER.maxArcTravel, 'Bounded arc path length');
  const curvature = Math.abs(total) * Math.PI / 180 / path_;
  assert.ok(curvature >= STEER.minCurvature, 'Path curvature must exceed a straight line');
  const f0 = basisOf(arc[0].active.quaternion).forward, d = sub(pn, p0);
  const lateral = Math.abs(d[0] * f0[1] - d[1] * f0[0]) / Math.hypot(f0[0], f0[1]);
  assert.ok(lateral >= STEER.minLateralDeviation, 'Lateral deviation from the initial heading line required');
  return { steerSign: sign, yawDeltaDeg: total, yawDirection: dir, yawPolarity: dir * sign, path: path_, curvature, lateral, startEpoch: t0, endEpoch: t1,
    steerSamples: steered.length, minSpeed: Math.min(...arc.map((f) => planar(f.active.velocity))), frames: arc.length };
}

/** Real A/D key held across the shot (Playwright keyboard, trusted). */
function assertSteerKeys(keys, { code, shotEpoch }) {
  const ev = keys.filter((k) => k.code === code);
  const down = [...ev].reverse().find((k) => k.type === 'keydown' && k.epoch <= shotEpoch);
  assert.ok(down, 'Real steering keydown before the shot required');
  clock(down); assert.equal(down.trusted, true); assertInput(down.input);
  assert.ok(!ev.some((k) => k.type === 'keyup' && k.epoch > down.epoch && k.epoch <= shotEpoch), 'Steering key must still be held at the shot');
  return { downEpoch: down.epoch };
}
function assertFireChord(capture) {
  for (const [key, button, buttons] of [['fireInput', 0, 3], ['aimInput', 2, 2]]) {
    const e = capture[key]; assert.ok(e, key + ' required'); clock(e); assertInput(e.input);
    assert.equal(e.type, 'pointerdown'); assert.equal(e.button, button); assert.equal(e.buttons, buttons);
    assert.equal(e.pointerType, 'mouse'); assert.equal(e.targetTag, 'CANVAS', 'Canvas-dispatched pointer chord (accepted protocol)');
    assert.ok(e.epoch <= capture.epoch && capture.epoch - e.epoch <= 4000, 'Pointer chord must precede this shot');
  }
}
function shotGeometry(shot) {
  assert.ok(shot && tuple(xyz(shot.origin)) && tuple(xyz(shot.hitPos)), 'Published bullet vectors required');
  const origin = xyz(shot.origin), hit = xyz(shot.hitPos), delta = sub(hit, origin);
  assert.ok(norm(delta) > 0, 'Non-degenerate published shot ray required');
  return { origin, hitPos: hit, direction: unit(delta) };
}
/** Origin must be a muzzle on/at the actual moving car, expressed in the car frame (recorded for calibration). */
function assertOriginOnCar({ origin, carPositions, carQuat }) {
  assert.ok(tuple(origin) && Array.isArray(carPositions) && carPositions.length > 0 && carPositions.every(tuple), 'Origin and car pose required');
  for (const c of carPositions) {
    assert.ok(distance(origin, c) <= STEER.originMaxRadius, 'Shot origin must lie within the car radius of its current pose');
    assert.ok(distance(origin, c) >= STEER.originMinSeparation, 'Shot origin must not collapse onto the car centre');
  }
  const local = toCarFrame(carQuat, sub(origin, carPositions[0]));
  assert.ok(Math.abs(local[0]) <= STEER.originMaxLateral && Math.abs(local[1]) <= STEER.originMaxLongitudinal && Math.abs(local[2]) <= STEER.originMaxVertical, 'Origin must stay inside the car-frame muzzle envelope');
  return { carFrame: local };
}
/** Driver shot while steering: origin/vitals/steer/weapon consistent on the shooter side. */
function assertDriverSteerShot(capture, { vehicleId, weapon, steerSign, steerKeyCode, keys }) {
  assert.ok(capture && !capture.error, 'Same-stack bullet publication witness required');
  clock(capture); assertInput(capture.input); assertFireChord(capture);
  assert.ok(Number.isFinite(capture.finishedEpoch) && capture.finishedEpoch >= capture.epoch && capture.finishedEpoch - capture.epoch <= STEER.maxCaptureMs);
  assert.equal(capture.shot.weapon, weapon); assert.ok(STEER.driveByWeapons.includes(weapon));
  const o = capture.combat?.occupantCombat;
  assert.ok(o && o.role === 'driver' && o.eligible === true, 'Client occupantCombat diagnostic with an eligible driver required (see patch.md DEFECT-1)');
  assert.equal(o.context?.kind, 'driveby'); assert.equal(o.context.vehicleId, vehicleId); assert.equal(o.context.seat, 0);
  const g = shotGeometry(capture.shot);
  assert.ok(tuple(o.context.origin) && distance(g.origin, o.context.origin) < 1e-4, 'Exact accepted occupant context origin');
  assert.ok(dot(g.direction, unit(o.context.direction)) >= STEER.spreadDot, 'Only ordinary spread around the occupant aim direction');
  const pub = capture.lastVehicleState; assert.ok(pub && pub.type === 'vehicleState' && pub.state, 'Last published packet 200 required'); clock(pub);
  assert.ok(pub.epoch <= capture.epoch && capture.epoch - pub.epoch <= STEER.maxStatePubAgeMs, 'Fresh packet 200 before the shot');
  const s = pub.state;
  assert.equal(s.vehicleId, vehicleId); assert.equal((s.weapon ?? 0) & 0x3f, weapon, 'Packet 200 carries the drive-by weapon');
  assert.ok(((s.keys ?? 0) & STEER.keyFire) !== 0, 'Packet 200 Keys must carry KEY_FIRE (4) while the driver shoots [JUDGEMENT: a_samp.inc key layout]');
  const lr = padSigned(s.leftRight ?? 0);
  assert.ok(Math.abs(lr) >= STEER.steerAxisMin && Math.sign(lr) === steerSign, 'Steering axis non-zero at the shot, same direction as the arc');
  const a = capture.physicalVehicle; assert.ok(a && a.vehicleId === vehicleId && a.seated === true && a.passenger === false && quat(a.quaternion) && tuple(a.position));
  assert.ok(planar(a.velocity) >= STEER.minArcSpeed, 'Car must be moving at the shot');
  const car = assertOriginOnCar({ origin: g.origin, carPositions: [a.position, xyz(s.position)], carQuat: a.quaternion });
  const key = assertSteerKeys(keys, { code: steerKeyCode, shotEpoch: capture.epoch });
  return { ...g, carFrame: car.carFrame, steer: lr, statePubAgeMs: capture.epoch - pub.epoch, steerKeyDownEpoch: key.downEpoch, aimSource: o.context.aimSource };
}
/** A relayed 206 on the observer must equal the published bullet (server relays verbatim). */
function assertRelayMatchesShot(relay, shot, { shooterId }) {
  assert.ok(relay && relay.type === 'remoteBullet' && relay.playerId === shooterId, 'Observer remoteBullet from the shooter required');
  const d = relay.data;
  assert.equal(d.WeaponID, shot.weapon); assert.equal(d.HitType, shot.hitType); assert.equal(d.HitID, shot.hitId);
  for (const [r, p] of [[d.Origin, shot.origin], [d.HitPos, shot.hitPos]]) assert.ok(distance(xyz(r), xyz(p)) < STEER.relayTol, 'Relayed vector equals the published vector');
  return true;
}
/** Last relayed 203 before the shot: aim vector (camFront), mode, age. */
function assertAimSyncMatchesShot(aimEvent, shotEpoch, direction, { requireTolerance = true } = {}) {
  assert.ok(aimEvent && aimEvent.type === 'aim', 'Relayed packet 203 required');
  const d = aimEvent.data;
  assert.ok(STEER.camModes.includes(d.CamMode), 'Aim sync camera mode must be a weapon-aim mode accepted by the server (53 or 55)');
  assert.ok(aimEvent.epoch <= shotEpoch + 5 && shotEpoch - aimEvent.epoch <= STEER.maxAimSyncAgeMs, 'Aim sync must be fresh at the shot');
  const front = xyz(d.CamFrontVector); assert.ok(tuple(front) && norm(front) > 0);
  const err = angleDeg(front, direction);
  if (requireTolerance) assert.ok(err <= STEER.aimSyncTolDeg, 'Aim vector (203 camFront) must agree with the shot direction');
  return { camMode: d.CamMode, errDeg: err, ageMs: shotEpoch - aimEvent.epoch };
}
/** [sdshot] lines from the additive fixture command /sdon (see fixture/). */
function parseSdShots(logs) {
  const n = '(-?[\\d.]+)', v = `${n},${n},${n}`;
  const re = new RegExp(`\\[sdshot\\] player=(\\d+) weapon=(\\d+) type=(\\d+) hit=(\\d+) state=(\\d+) vehicle=(\\d+) seat=(-?\\d+) origin=${v} hitpos=${v} offset=${v} camfront=${v} campos=${v} cammode=(\\d+) keys=(\\d+) ud=(-?\\d+) lr=(-?\\d+) car=${v} quat=${n},${n},${n},${n} velocity=${v}`, 'g');
  return [...logs.matchAll(re)].map((m) => { const x = m.slice(1).map(Number); return { playerId: x[0], weapon: x[1], hitType: x[2], hitId: x[3], state: x[4], vehicleId: x[5], seat: x[6],
    origin: x.slice(7, 10), hitPos: x.slice(10, 13), offset: x.slice(13, 16), camFront: x.slice(16, 19), camPos: x.slice(19, 22), camMode: x[22], keys: x[23],
    upDown: x[24], leftRight: x[25], car: x.slice(26, 29), quat: x.slice(29, 33), velocity: x.slice(33, 36) }; });
}
function sdDelta(before, after) {
  assert.ok(Array.isArray(before) && Array.isArray(after) && after.length >= before.length, 'Server shot rows only grow');
  assert.deepEqual(after.slice(0, before.length), before, 'Server shot baseline changed');
  return after.slice(before.length);
}
/** Independent server view of one shot (GetPlayerLastShotVectors + camera + keys) against the browser publication. */
function assertSdShot(row, shot, { shooterId, role, vehicleId, freeAimDirection, steerSign }) {
  assert.ok(row, 'Native [sdshot] row required');
  assert.equal(row.playerId, shooterId); assert.equal(row.weapon, shot.weapon); assert.equal(row.hitType, shot.hitType); assert.equal(row.hitId, shot.hitId);
  assert.equal(row.state, role === 'driver' ? 2 : 3, 'Native player state (2 driver / 3 passenger)');
  assert.equal(row.vehicleId, vehicleId); assert.equal(row.seat, role === 'driver' ? 0 : 1);
  assert.ok(distance(row.origin, xyz(shot.origin)) <= STEER.sdOriginTol, 'Server last-shot origin must equal the published muzzle origin');
  if (shot.hitType === 0) assert.ok(distance(row.offset, xyz(shot.offset)) <= 1e-3, 'Server offset (direction for hitType 0) must equal the published direction');
  assert.ok(STEER.camModes.includes(row.camMode), 'Server camera mode must be a weapon-aim mode (53/55)');
  if (freeAimDirection) assert.ok(angleDeg(row.camFront, freeAimDirection) <= STEER.aimSyncTolDeg, 'Server aim vector (203) must match the free-aim shot direction');
  if (role === 'driver') {
    assert.ok((row.keys & STEER.keyFire) !== 0, 'Server must see KEY_FIRE in the driver keys');
    assert.ok(Math.abs(row.leftRight) >= STEER.steerAxisMin && Math.sign(row.leftRight) === steerSign, 'Server must see the steering axis (lr) at the shot');
  }
  return { camMode: row.camMode, leftRight: row.leftRight, keys: row.keys };
}
/** [pmcheck] driver rows: independent server proof of an arc (lr != 0, heading changes), weapon armed. */
function assertNativeArc(rows, { driverId, vehicleId, weapon, steerSign }) {
  const mine = rows.filter((r) => r.playerId === driverId && r.tag === 'received-sync');
  assert.ok(mine.length >= 3, 'Native received-sync rows for the driver required');
  for (const r of mine) { assert.equal(r.state, 2); assert.equal(r.seat, 0); assert.equal(r.vehicleId, vehicleId); assert.equal(r.weapon, weapon, 'Server sees the drive-by weapon in packet 200'); }
  const steered = mine.filter((r) => Math.abs(r.leftRight) >= STEER.steerAxisMin);
  assert.ok(steered.length >= 2 && steered.every((r) => Math.sign(r.leftRight) === steerSign), 'Native steering axis rows required, same direction');
  const headings = mine.filter((r) => r.quat && r.quat.length === 4).map((r) => headingDeg(wxyzToXyzw(r.quat)));
  const spread = Math.max(...headings.map((h) => Math.abs(wrapDeg(h - headings[0]))));
  assert.ok(spread >= STEER.minYawDeg / 2, 'Native vehicle heading must change across the rows (|delta|, handedness independent)');
  return { rows: mine.length, steered: steered.length, nativeHeadingSpreadDeg: spread };
}

/** Free aim: a body-fixed (authored fixed-side) barrel keeps ONE car-frame direction for the whole seating; camera-driven free aim
 * does not. The car has already turned by `headingChangeDeg` since the phase start (the passenger cannot be steered concurrently:
 * one foreground page owns real input), and the verifier commands two different aim targets, so the car-frame spread is explicit. */
function assertFreeAimShots(shots, { headingChangeDeg }) {
  assert.ok(Array.isArray(shots) && shots.length >= 2, 'At least two shots at two commanded aim targets required');
  assert.ok(Math.abs(headingChangeDeg) >= STEER.minTurnForFreeAimDeg, 'Car must have turned by a minimum angle before the free-aim shots');
  const rows = shots.map((s) => {
    assert.ok(tuple(s.direction) && tuple(s.carForward) && quat(s.carQuat), 'Shot direction and car pose required');
    assert.equal(s.aimSource, 'camera-free', 'Client must report camera-driven free aim (not the authored fixed barrel) [patch.md DEFECT-2]');
    const local = toCarFrame(s.carQuat, unit(s.direction));
    return { local, offAxis: angleDeg(s.direction, s.carForward), offFixed: s.fixedDirection ? angleDeg(s.direction, s.fixedDirection) : null };
  });
  let spread = 0;
  for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) spread = Math.max(spread, angleDeg(rows[i].local, rows[j].local));
  assert.ok(spread >= STEER.minBodyFrameSpreadDeg, 'Car-frame aim direction must vary across shots (not body-fixed)');
  assert.ok(rows.some((r) => r.offAxis >= STEER.minOffAxisDeg), 'At least one shot well off the car axis');
  assert.ok(rows.some((r) => r.offFixed !== null && r.offFixed >= STEER.minOffFixedDeg), 'At least one shot off the authored fixed-side barrel');
  return { bodyFrameSpreadDeg: spread, offAxisDeg: rows.map((r) => r.offAxis), offFixedDeg: rows.map((r) => r.offFixed) };
}
/** World-space convergence: every shot ray passes near the target centre (chest), so free aim tracked it through the turn. */
function assertConvergesOnTarget(shots, target, { toleranceM = 1.2 } = {}) {
  assert.ok(tuple(target) && Array.isArray(shots) && shots.length > 0, 'Target and shots required');
  const miss = shots.map((s) => { const o = s.origin, d = unit(s.direction); const t = Math.max(0, dot(sub(target, o), d)); return distance(target, o.map((x, i) => x + d[i] * t)); });
  assert.ok(miss.every((m) => m <= toleranceM), 'Every free-aim ray must pass within tolerance of the aimed target');
  return { missM: miss };
}

/** Look-delta closed loop: pure helpers (the browser only dispatches PointerEvents). */
function aimError(current, desired) {
  const c = unit(current), d = unit(desired);
  const yaw = wrapDeg(deg(Math.atan2(d[1], d[0])) - deg(Math.atan2(c[1], c[0])));
  const pitch = deg(Math.asin(Math.max(-1, Math.min(1, d[2])))) - deg(Math.asin(Math.max(-1, Math.min(1, c[2]))));
  return { yawDeg: yaw, pitchDeg: pitch, totalDeg: angleDeg(c, d) };
}
/** Secant gain: degrees of aim yaw per pixel from a probe (never assumed). */
function estimateDegPerPixel(beforeDir, afterDir, pixels) {
  assert.ok(Number.isFinite(pixels) && pixels !== 0, 'Probe pixels required');
  const e = aimError(beforeDir, afterDir);
  const gain = e.yawDeg / pixels;
  assert.ok(Number.isFinite(gain) && Math.abs(gain) > 1e-4, 'Look probe must move the aim direction (client reports camera-free aim)');
  return gain;
}
function lookDeltaFromError(error, degPerPixel, pitchDegPerPixel = degPerPixel) {
  assert.ok(Number.isFinite(degPerPixel) && degPerPixel !== 0 && Number.isFinite(pitchDegPerPixel) && pitchDegPerPixel !== 0, 'Finite look gain required');
  const clamp = (v) => Math.max(-200, Math.min(200, Math.round(v)));
  return { movementX: clamp(error.yawDeg / degPerPixel), movementY: clamp(error.pitchDeg / pitchDegPerPixel) };
}

/** Negative control 1: no ADS -> no free aim and no shot. Look input and a bare LMB are allowed to happen; they must change nothing on the wire.
 * `aimSourceAfter` is the client's own occupantCombat.context.aimSource ('none' while the aim button is not held, patch.md). */
function assertNoAdsNoFreeAim({ aimingBefore, aimingAfter, aimSourceAfter, shotsDelta, publicationsDelta, sdDeltaRows, vcDelta, aimRelays }) {
  assert.equal(aimingBefore, false); assert.equal(aimingAfter, false, 'Aim must stay released');
  assert.notEqual(aimSourceAfter, 'camera-free', 'Camera-driven free aim must not be active without ADS');
  assert.equal(shotsDelta, 0, 'No local shot without ADS');
  assert.equal(publicationsDelta.filter((p) => p.type === 'bulletSync').length, 0, 'No bullet publication without ADS');
  assert.equal(publicationsDelta.filter((p) => p.type === 'aimSync' && p.state && STEER.camModes.includes(p.state.camMode)).length, 0, 'No weapon-aim 203 publication without ADS');
  assert.equal(sdDeltaRows.length, 0, 'No native shot callback row without ADS'); assert.equal(vcDelta, 0, 'No native [vcshot] without ADS');
  assert.equal(aimRelays.filter((e) => STEER.camModes.includes(e.data.CamMode)).length, 0, 'No weapon-aim 203 relay without ADS');
  return true;
}
/** Negative control 2: a weapon that has no drive-by slot in an ordinary car never publishes a bullet (client rule: only 28/29/32). */
function assertForbiddenWeaponBlocked({ weapon, weaponName, shotsDelta, publicationsDelta, sdDeltaRows, vcDelta, remoteBullets, eligible }) {
  assert.ok(!STEER.driveByWeapons.includes(weapon), 'Control weapon must be outside the proven drive-by set');
  assert.ok(weaponName && weaponName !== 'MP5', 'Control weapon must actually be the equipped one');
  assert.equal(eligible, false, 'Client must report the occupant as not drive-by eligible with this weapon');
  assert.equal(shotsDelta, 0); assert.equal(publicationsDelta.filter((p) => p.type === 'bulletSync').length, 0, 'No bullet publication');
  assert.equal(sdDeltaRows.length, 0); assert.equal(vcDelta, 0); assert.equal(remoteBullets.length, 0, 'No relayed 206');
  return true;
}
/** Negative control 3: aim held, fire never pressed -> aim relays (203) are allowed, bullets are not. */
function assertAimWithoutFire({ shotsDelta, publicationsDelta, sdDeltaRows, vcDelta, remoteBullets }) {
  assert.equal(shotsDelta, 0); assert.equal(publicationsDelta.filter((p) => p.type === 'bulletSync').length, 0);
  assert.equal(sdDeltaRows.length, 0); assert.equal(vcDelta, 0); assert.equal(remoteBullets.length, 0);
  return true;
}
/** Passenger free-aim origin keeps the seat side (authored muzzle) [JUDGEMENT: lateral sign by seat parity: seat 1 -> +right]. */
function assertPassengerOriginSide(carFrame, { seat }) {
  const wantRight = seat % 2 === 1;
  assert.ok(wantRight ? carFrame[0] > 0 : carFrame[0] < 0, 'Passenger muzzle must sit on the seat side of the car');
  return true;
}
/** Hit/damage for a shot of any weapon (the accepted helper is MP5-only). */
function assertDamage({ before, after, weapon, authoredDamage, bodypart, give, take, networkScale = .33 }) {
  assert.ok(Number.isFinite(authoredDamage) && authoredDamage > 0, 'Authored per-shot damage required');
  assert.ok(Number.isInteger(bodypart) && bodypart >= 3 && bodypart <= 9);
  const damage = Math.round(authoredDamage * networkScale * 100) / 100;
  const absorbed = Math.min(before.armour, damage);
  const expected = { armour: before.armour - absorbed, health: Math.max(0, before.health - (damage - absorbed)) };
  for (const k of ['health', 'armour']) assert.ok(Math.abs(after[k] - expected[k]) < 1e-7, 'Armour-first damage ' + k);
  for (const row of [give, take]) { assert.equal(row?.weapon, weapon); assert.equal(row.bodypart, bodypart); assert.ok(Math.abs(row.amount - damage) <= .051, 'Native damage callback amount'); }
  return { damage, ...expected };
}
function damageRowsFor(logs, shooterId, victimId, taking, weapon) {
  const prefix = taking ? `[dmg] take ${victimId} from ${shooterId} ` : `[dmg] give ${shooterId} to ${victimId} `;
  return logs.split('\n').filter((l) => l.includes(prefix)).flatMap((l) => { const f = /amount=([-\d.]+) weapon=(\d+) bodypart=(\d+)/.exec(l); return f ? [{ amount: +f[1], weapon: +f[2], bodypart: +f[3] }] : []; }).filter((r) => r.weapon === weapon);
}
/** vcshot (existing fixture) rows for one shooter and weapon. */
function vcShotRows(logs, shooterId, weapon) {
  return logs.split('\n').flatMap((l) => { const m = /\[vcshot\] player=(\d+) weapon=(\d+) type=(\d+) hit=(\d+) offset=(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)/.exec(l); return m && +m[1] === shooterId && +m[2] === weapon ? [{ hitType: +m[3], hitId: +m[4], offset: [+m[5], +m[6], +m[7]] }] : []; });
}
/** Pitch gain (degrees of aim elevation per pixel) from a vertical look probe. */
function estimatePitchDegPerPixel(beforeDir, afterDir, pixels) {
  assert.ok(Number.isFinite(pixels) && pixels !== 0, 'Probe pixels required');
  const gain = aimError(beforeDir, afterDir).pitchDeg / pixels;
  assert.ok(Number.isFinite(gain) && Math.abs(gain) > 1e-4, 'Vertical look probe must move the aim elevation');
  return gain;
}
/** Several accepted hits in one burst: armour-first, applied sequentially; every give/take row must carry the weapon damage. */
function assertDamageSequence({ before, after, weapon, authoredDamage, rowsGive, rowsTake, hits, networkScale = .33 }) {
  assert.ok(Number.isInteger(hits) && hits >= 1, 'At least one accepted hit required');
  assert.equal(rowsGive.length, hits, 'One GiveDamage per hit'); assert.equal(rowsTake.length, hits, 'One TakeDamage per hit');
  const damage = Math.round(authoredDamage * networkScale * 100) / 100;
  let h = before.health, a = before.armour;
  for (let i = 0; i < hits; i++) { const absorbed = Math.min(a, damage); a -= absorbed; h = Math.max(0, h - (damage - absorbed)); }
  assert.ok(Math.abs(after.health - h) < 1e-6 && Math.abs(after.armour - a) < 1e-6, 'Sequential armour-first damage');
  for (const row of [...rowsGive, ...rowsTake]) { assert.equal(row.weapon, weapon); assert.ok(row.bodypart >= 3 && row.bodypart <= 9); assert.ok(Math.abs(row.amount - damage) <= .051); }
  return { damage, health: h, armour: a };
}
/** Full [pmcheck] rows including the vehicle quaternion (w,x,y,z). */
function parsePmRows(logs) {
  const n = '(-?[\\d.]+)';
  const re = new RegExp(`\\[pmcheck\\] player=(\\d+) tag=(\\S+) state=(\\d+) vehicle=(\\d+) seat=(-?\\d+) interior=(\\d+) pos=([^ ]+) car=([^ ]+) quat=${n},${n},${n},${n} velocity=([^ ]+) keys=(\\d+) ud=(-?\\d+) lr=(-?\\d+) updates=(\\d+),(\\d+),(\\d+) health=([-\\d.]+) armour=([-\\d.]+) aimMode=(\\d+) weapon=(\\d+) ammo=(\\d+)`, 'g');
  return [...logs.matchAll(re)].map((m) => ({ playerId: +m[1], tag: m[2], state: +m[3], vehicleId: +m[4], seat: +m[5], car: m[8].split(',').map(Number),
    quat: [+m[9], +m[10], +m[11], +m[12]], velocity: m[13].split(',').map(Number), keys: +m[14], upDown: +m[15], leftRight: +m[16], aimMode: +m[22], weapon: +m[23], ammo: +m[24] }));
}
/** Rows strictly between two tags of one player in log order. */
function pmSegment(logs, playerId, startTag, endTag) {
  const rows = parsePmRows(logs).filter((r) => r.playerId === playerId);
  const a = rows.map((r) => r.tag).lastIndexOf(startTag), b = rows.map((r) => r.tag).lastIndexOf(endTag);
  assert.ok(a >= 0 && b > a, 'Native trace boundaries required');
  return rows.slice(a + 1, b);
}
/** Passenger shot with camera-driven free aim: same shooter-side discipline as the driver shot, seat/211 instead of 200. */
function assertPassengerFreeAimShot(capture, { vehicleId, weapon, seat }) {
  assert.ok(capture && !capture.error, 'Same-stack bullet publication witness required');
  clock(capture); assertInput(capture.input); assertFireChord(capture);
  assert.ok(Number.isFinite(capture.finishedEpoch) && capture.finishedEpoch >= capture.epoch && capture.finishedEpoch - capture.epoch <= STEER.maxCaptureMs);
  assert.equal(capture.shot.weapon, weapon); assert.ok(STEER.driveByWeapons.includes(weapon));
  const o = capture.combat?.occupantCombat;
  assert.ok(o && o.role === 'passenger' && o.eligible === true, 'Client occupantCombat diagnostic with an eligible passenger required (patch.md)');
  assert.equal(o.context?.kind, 'driveby'); assert.equal(o.context.vehicleId, vehicleId); assert.equal(o.context.seat, seat);
  assert.equal(o.context.aimSource, 'camera-free', 'Passenger aim must be camera driven, not the authored fixed-side barrel (DEFECT-2)');
  const g = shotGeometry(capture.shot);
  assert.ok(tuple(o.context.origin) && distance(g.origin, o.context.origin) < 1e-4, 'Exact accepted occupant context origin');
  assert.ok(dot(g.direction, unit(o.context.direction)) >= STEER.spreadDot, 'Only ordinary spread around the occupant aim direction');
  const pub = capture.lastPassengerState; assert.ok(pub && pub.type === 'passengerState' && pub.state, 'Last published packet 211 required'); clock(pub);
  assert.ok(pub.epoch <= capture.epoch && capture.epoch - pub.epoch <= STEER.maxStatePubAgeMs, 'Fresh packet 211 before the shot');
  const s = pub.state;
  assert.equal(s.vehicleId, vehicleId); assert.equal(s.seat, seat); assert.equal(s.driveBy, true, '211 driveBy bit set while shooting'); assert.equal((s.weapon ?? 0) & 0x3f, weapon);
  assert.equal(s.keys & (STEER.keyFire | STEER.keyAim), STEER.keyFire | STEER.keyAim, '211 Keys carry fire+aim (132)');
  const a = capture.physicalVehicle; assert.ok(a && a.vehicleId === vehicleId && a.seated === true && a.passenger === true && quat(a.quaternion) && tuple(a.position), 'Actual seated passenger twin pose required');
  assert.ok(distance(g.origin, xyz(s.position)) <= STEER.originMaxRadius, 'Origin near the published seat position');
  const car = assertOriginOnCar({ origin: g.origin, carPositions: [a.position], carQuat: a.quaternion });
  assertPassengerOriginSide(car.carFrame, { seat });
  return { ...g, carFrame: car.carFrame, aimSource: o.context.aimSource, carQuat: a.quaternion, carForward: basisOf(a.quaternion).forward,
    fixedDirection: o.context.fixedDirection ?? null, carSpeed: planar(a.velocity), statePubAgeMs: capture.epoch - pub.epoch };
}
/** Client capability preflight: the gate refuses to drive a browser against a client that cannot do the thing under test. */
function assertClientCapability(snapshot) {
  const o = snapshot?.occupantCombat;
  const missing = [];
  if (!o || typeof o !== 'object') missing.push('occupantCombat diagnostic (DEFECT-1: driver drive-by + role-generic context)');
  else {
    for (const k of ['role', 'eligible', 'context', 'intent']) if (!(k in o)) missing.push('occupantCombat.' + k);
    for (const k of ['kind', 'aimSource', 'origin', 'direction', 'fixedDirection']) if (!o.context || !(k in o.context)) missing.push('occupantCombat.context.' + k + ' (DEFECT-2: camera-driven free aim)');
  }
  assert.deepEqual(missing, [], 'Client capability missing; see patch.md: ' + missing.join('; '));
  return true;
}
/** Per-shot burst accounting: bounded, every shot published once, spread/misses recorded and never retried silently. */
function assertBurst({ shotRows, publications, maxShots = STEER.maxBurstShots }) {
  assert.ok(shotRows.length >= 1 && shotRows.length <= maxShots, 'Bounded burst');
  assert.equal(publications.filter((p) => p.type === 'bulletSync').length, shotRows.length, 'Exactly one bullet publication per local shot row');
  return { shots: shotRows.length };
}
module.exports = { STEER, padSigned, basisOf, headingDeg, toCarFrame, wxyzToXyzw, angleDeg, wrapDeg, assertSteerArc, assertSteerKeys, assertFireChord, shotGeometry,
  assertOriginOnCar, assertDriverSteerShot, assertRelayMatchesShot, assertAimSyncMatchesShot, parseSdShots, sdDelta, assertSdShot, assertNativeArc, assertFreeAimShots,
  assertConvergesOnTarget, aimError, estimateDegPerPixel, estimatePitchDegPerPixel, assertDamageSequence, parsePmRows, pmSegment, assertPassengerFreeAimShot, lookDeltaFromError, assertNoAdsNoFreeAim, assertForbiddenWeaponBlocked, assertAimWithoutFire,
  assertPassengerOriginSide, assertDamage, damageRowsFor, vcShotRows, assertClientCapability, assertBurst, steerRows };
