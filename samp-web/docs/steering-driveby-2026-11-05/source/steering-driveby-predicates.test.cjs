"use strict";
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const P = require('./steering-driveby-predicates.cjs');
const { STEER } = P;

const fg = { available: true, focused: true, hidden: false };
const stamp = (epoch) => ({ epoch, perf: epoch - 1000, timeOrigin: 1000, wallMs: epoch });
const qz = (aDeg) => { const a = aDeg * Math.PI / 360; return [0, 0, Math.sin(a), Math.cos(a)]; };
/** Car arcing at `speed` m/s, heading from h0 changing `rate` deg/s, frames every 50 ms from epoch 1000. */
function arcFrames({ n = 20, rate = 25, speed = 6, h0 = 0, vehicleId = 10 } = {}) {
  const out = []; let x = 0, y = 0;
  for (let i = 0; i < n; i++) {
    const t = i * .05, a = h0 + rate * t, rad = (a + 90) * Math.PI / 180;
    if (i) { x += Math.cos(rad) * speed * .05; y += Math.sin(rad) * speed * .05; }
    out.push({ ...stamp(1000 + i * 50), input: fg, active: { vehicleId, passenger: false, seated: true, externallyDriven: false, authoredCollision: true,
      position: [x, y, 1], velocity: [Math.cos(rad) * speed, Math.sin(rad) * speed, 0], quaternion: qz(a), groundedWheels: 4 } });
  }
  return out;
}
const pad = (v) => v & 0xffff;
const statePub = (epoch, o = {}) => ({ ...stamp(epoch), type: 'vehicleState', input: fg,
  state: { vehicleId: 10, leftRight: pad(-128), keys: 8 | 4, weapon: 29, position: { x: 0, y: 0, z: 1 }, ...o } });
const pubs = (n = 20, o = {}) => Array.from({ length: n }, (_, i) => statePub(1000 + i * 50 + 1, o));
const arcArgs = (extra = {}) => ({ frames: arcFrames(), publications: pubs(), startEpoch: 999, endEpoch: 1960, vehicleId: 10, ...extra });

describe('wire and frame helpers', () => {
  it('decodes the signed pad axis from u16', () => {
    assert.equal(P.padSigned(0xff80), -128); assert.equal(P.padSigned(128), 128); assert.equal(P.padSigned(0), 0);
    assert.throws(() => P.padSigned(-1)); assert.throws(() => P.padSigned(0x10000)); assert.throws(() => P.padSigned(1.5));
  });
  it('quaternion heading and car frame are consistent', () => {
    assert.ok(Math.abs(P.headingDeg(qz(0)) - 90) < 1e-9); assert.ok(Math.abs(P.headingDeg(qz(30)) - 120) < 1e-9);
    const local = P.toCarFrame(qz(90), [-1, 0, 0]); // car turned 90 deg: world -X is now the car's forward? forward = [-sin a, cos a] = [-1, 0]
    assert.ok(Math.abs(local[1] - 1) < 1e-9 && Math.abs(local[0]) < 1e-9);
    assert.throws(() => P.basisOf([0, 0, 0, 2])); assert.throws(() => P.basisOf([0, 0, 1]));
    assert.deepEqual(P.wxyzToXyzw([1, 2, 3, 4]), [2, 3, 4, 1]);
  });
  it('wraps angles', () => { assert.equal(P.wrapDeg(190), -170); assert.equal(P.wrapDeg(-190), 170); assert.equal(P.wrapDeg(360), 0); });
});

describe('steering arc (criterion a: steer != 0, an arc not a straight)', () => {
  it('accepts a real arc with steering on the wire', () => {
    const r = P.assertSteerArc(arcArgs());
    assert.equal(r.steerSign, -1); assert.ok(Math.abs(r.yawDeltaDeg) >= 10 && r.curvature > .01 && r.lateral >= .5);
  });
  it('rejects a straight drive with zero steering axis (old gate shape)', () => {
    assert.throws(() => P.assertSteerArc(arcArgs({ frames: arcFrames({ rate: 0 }), publications: pubs(20, { leftRight: 0 }) })), /steering axis/);
  });
  it('rejects steering on the wire without any physical yaw (stuck wheels)', () => {
    assert.throws(() => P.assertSteerArc(arcArgs({ frames: arcFrames({ rate: 0 }) })), /arc-sized|Lateral|curvature/);
  });
  it('rejects yaw without steering input', () => {
    assert.throws(() => P.assertSteerArc(arcArgs({ publications: pubs(20, { leftRight: 0 }) })), /steer input/);
  });
  it('rejects mixed steering directions, over-full axis and too-short steering', () => {
    const mixed = pubs().map((p, i) => i % 2 ? { ...p, state: { ...p.state, leftRight: pad(128) } } : p);
    assert.throws(() => P.assertSteerArc(arcArgs({ publications: mixed })), /One steering direction/);
    assert.throws(() => P.assertSteerArc(arcArgs({ publications: pubs(20, { leftRight: pad(-300) }) })), /bounded by the pad range/);
    assert.throws(() => P.assertSteerArc(arcArgs({ publications: pubs(3) })), /several samples|long enough/);
  });
  it('rejects slow, too fast, tiny-yaw and over-yaw arcs', () => {
    assert.throws(() => P.assertSteerArc(arcArgs({ frames: arcFrames({ speed: 1 }) })), /moving during the arc/);
    assert.throws(() => P.assertSteerArc(arcArgs({ frames: arcFrames({ speed: 20 }) })), /Bounded arc speed/);
    assert.throws(() => P.assertSteerArc(arcArgs({ frames: arcFrames({ rate: 3 }) })), /arc-sized/);
    assert.throws(() => P.assertSteerArc(arcArgs({ frames: arcFrames({ rate: 400 }) })), /arc-sized/);
  });
  it('rejects a zigzag whose net yaw is arc-sized', () => {
    const f = arcFrames({ rate: 0 }); // heading oscillates with a net drift
    f.forEach((fr, i) => { const a = (i < 10 ? i * 6 : 54 - (i - 10) * 5 + 6); fr.active.quaternion = qz(a); });
    assert.throws(() => P.assertSteerArc(arcArgs({ frames: f })), /one direction|arc-sized|curvature|Lateral/);
  });
  it('rejects stale frames, a gap, a background page, a passenger body and a missing quaternion', () => {
    const gap = arcFrames(); gap.splice(8, 4);
    assert.throws(() => P.assertSteerArc(arcArgs({ frames: gap })), /Fresh progressing|six/);
    const bg = arcFrames(); bg[5].input = { ...fg, focused: false };
    assert.throws(() => P.assertSteerArc(arcArgs({ frames: bg })));
    const ps = arcFrames(); ps[5].active.passenger = true;
    assert.throws(() => P.assertSteerArc(arcArgs({ frames: ps })), /Actual local driver/);
    const nq = arcFrames(); delete nq[5].active.quaternion;
    assert.throws(() => P.assertSteerArc(arcArgs({ frames: nq })), /Current supported/);
  });
  it('rejects an unbounded phase and overlong path', () => {
    assert.throws(() => P.assertSteerArc(arcArgs({ endEpoch: 1000 + 7000 })), /Bounded arc phase/);
    assert.throws(() => P.assertSteerArc(arcArgs({ frames: arcFrames({ speed: 13, n: 80 }), startEpoch: 999, endEpoch: 4999, publications: pubs(80) })), /path length|arc-sized/);
  });
  it('ignores state publications from another vehicle or retired (null) state', () => {
    const other = pubs().map((p) => ({ ...p, state: { ...p.state, vehicleId: 99 } }));
    assert.throws(() => P.assertSteerArc(arcArgs({ publications: other })), /steer input/);
    const retired = [...pubs(), { ...stamp(1500), type: 'vehicleState', state: null, input: fg }];
    assert.doesNotThrow(() => P.assertSteerArc(arcArgs({ publications: retired })));
  });
});

describe('real steering keys and the fire chord', () => {
  const key = (type, epoch, o = {}) => ({ ...stamp(epoch), type, code: 'KeyA', trusted: true, input: fg, ...o });
  it('accepts a held trusted key, rejects release, untrusted and absent', () => {
    assert.ok(P.assertSteerKeys([key('keydown', 1000)], { code: 'KeyA', shotEpoch: 1500 }));
    assert.throws(() => P.assertSteerKeys([key('keydown', 1000), key('keyup', 1200)], { code: 'KeyA', shotEpoch: 1500 }), /still be held/);
    assert.throws(() => P.assertSteerKeys([key('keydown', 1000, { trusted: false })], { code: 'KeyA', shotEpoch: 1500 }));
    assert.throws(() => P.assertSteerKeys([], { code: 'KeyA', shotEpoch: 1500 }), /keydown before/);
    assert.throws(() => P.assertSteerKeys([key('keydown', 2000)], { code: 'KeyA', shotEpoch: 1500 }), /keydown before/);
  });
  const ptr = (epoch, button, buttons, o = {}) => ({ ...stamp(epoch), type: 'pointerdown', button, buttons, pointerType: 'mouse', targetTag: 'CANVAS', trusted: false, input: fg, ...o });
  it('requires the canvas chord 2/2 then 0/3', () => {
    const cap = { ...stamp(2000), fireInput: ptr(1990, 0, 3), aimInput: ptr(1500, 2, 2) };
    assert.ok(P.assertFireChord(cap) === undefined);
    assert.throws(() => P.assertFireChord({ ...cap, fireInput: ptr(1990, 0, 1) }));
    assert.throws(() => P.assertFireChord({ ...cap, aimInput: ptr(1500, 2, 2, { targetTag: 'DIV' }) }));
    assert.throws(() => P.assertFireChord({ ...cap, aimInput: ptr(-3000, 2, 2) }), /precede/);
    assert.throws(() => P.assertFireChord({ ...cap, fireInput: ptr(2500, 0, 3) }), /precede/);
    assert.throws(() => P.assertFireChord({ ...cap, fireInput: undefined }));
  });
});

// ---- driver shot capture ---------------------------------------------------------------------
const frames = arcFrames();
const carNow = frames[10].active; // moving, heading changed
const origin = { x: -1.1, y: carNow.position[1] + 0.3, z: 1.6 };
function capture(o = {}) {
  const c = {
    ...stamp(1520), finishedEpoch: 1521, input: fg,
    fireInput: { ...stamp(1515), type: 'pointerdown', button: 0, buttons: 3, pointerType: 'mouse', targetTag: 'CANVAS', trusted: false, input: fg },
    aimInput: { ...stamp(1300), type: 'pointerdown', button: 2, buttons: 2, pointerType: 'mouse', targetTag: 'CANVAS', trusted: false, input: fg },
    shot: { weapon: 29, hitType: 1, hitId: 3, origin: { ...origin }, hitPos: { x: origin.x - 6, y: origin.y, z: origin.z }, offset: { x: 0, y: 0, z: 0 } },
    combat: { occupantCombat: { role: 'driver', eligible: true, context: { kind: 'driveby', vehicleId: 10, seat: 0, aimSource: 'camera-free',
      origin: [origin.x, origin.y, origin.z], direction: [-1, 0, 0], fixedDirection: [0, 1, 0] } } },
    lastVehicleState: statePub(1500, { position: { x: carNow.position[0], y: carNow.position[1], z: 1 } }),
    physicalVehicle: { ...carNow, vehicleId: 10 },
    ...o,
  };
  return c;
}
const keyA = [{ ...stamp(1100), type: 'keydown', code: 'KeyA', trusted: true, input: fg }];
const dctx = { vehicleId: 10, weapon: 29, steerSign: -1, steerKeyCode: 'KeyA', keys: keyA };
// the physical car is wherever frame 10 puts it; place the origin one metre to its left in the car frame
function placed() {
  const b = P.basisOf(carNow.quaternion), p = carNow.position;
  const o = p.map((v, i) => v - b.right[i] * 1.0 + b.forward[i] * 0.3 + (i === 2 ? .6 : 0));
  const c = capture();
  c.shot.origin = { x: o[0], y: o[1], z: o[2] }; c.shot.hitPos = { x: o[0] + 5, y: o[1], z: o[2] };
  c.combat.occupantCombat.context.origin = [...o]; c.combat.occupantCombat.context.direction = [1, 0, 0];
  c.lastVehicleState = statePub(1500, { position: { x: p[0], y: p[1], z: p[2] } });
  return c;
}
describe('driver shot while steering (criterion a: origin, weapon, steer, key)', () => {
  it('accepts a coherent steering drive-by shot and records the car-frame muzzle', () => {
    const r = P.assertDriverSteerShot(placed(), dctx);
    assert.ok(r.carFrame[0] < 0, 'driver muzzle is on the left'); assert.equal(r.steer, -128);
  });
  it('rejects origin far from the car, at the car centre and outside the muzzle envelope', () => {
    const far = placed(); far.shot.origin = { x: 40, y: 40, z: 1 }; far.combat.occupantCombat.context.origin = [40, 40, 1]; far.shot.hitPos = { x: 41, y: 40, z: 1 };
    assert.throws(() => P.assertDriverSteerShot(far, dctx), /within the car radius/);
    const centre = placed(); const p = carNow.position; centre.shot.origin = { x: p[0], y: p[1], z: p[2] }; centre.shot.hitPos = { x: p[0] + 5, y: p[1], z: p[2] };
    centre.combat.occupantCombat.context.origin = [...p];
    assert.throws(() => P.assertDriverSteerShot(centre, dctx), /car centre/);
    const stale = placed(); stale.lastVehicleState = statePub(1500, { position: { x: 30, y: 0, z: 1 } });
    assert.throws(() => P.assertDriverSteerShot(stale, dctx), /within the car radius/);
  });
  it('rejects a straight shot: zero or wrong-sign steering at the shot, missing fire key, wrong weapon', () => {
    const c0 = placed(); c0.lastVehicleState.state.leftRight = 0;
    assert.throws(() => P.assertDriverSteerShot(c0, dctx), /Steering axis/);
    const c1 = placed(); c1.lastVehicleState.state.leftRight = pad(128);
    assert.throws(() => P.assertDriverSteerShot(c1, dctx), /same direction/);
    const c2 = placed(); c2.lastVehicleState.state.keys = 8;
    assert.throws(() => P.assertDriverSteerShot(c2, dctx), /KEY_FIRE/);
    const c3 = placed(); c3.shot.weapon = 24;
    assert.throws(() => P.assertDriverSteerShot(c3, { ...dctx, weapon: 29 }));
    const c4 = placed(); c4.lastVehicleState.state.weapon = 0;
    assert.throws(() => P.assertDriverSteerShot(c4, dctx), /drive-by weapon/);
  });
  it('rejects stale packet 200, a stopped car, a client without occupantCombat and a non-driveby context', () => {
    const stale = placed(); stale.lastVehicleState = { ...stale.lastVehicleState, ...stamp(1000) };
    assert.throws(() => P.assertDriverSteerShot(stale, dctx), /Fresh packet 200/);
    const stop = placed(); stop.physicalVehicle = { ...stop.physicalVehicle, velocity: [0, 0, 0] };
    assert.throws(() => P.assertDriverSteerShot(stop, dctx), /moving at the shot/);
    const none = placed(); delete none.combat.occupantCombat;
    assert.throws(() => P.assertDriverSteerShot(none, dctx), /DEFECT-1/);
    const blocked = placed(); blocked.combat.occupantCombat.context.kind = 'blocked';
    assert.throws(() => P.assertDriverSteerShot(blocked, dctx));
    const passenger = placed(); passenger.combat.occupantCombat.role = 'passenger';
    assert.throws(() => P.assertDriverSteerShot(passenger, dctx), /DEFECT-1/);
  });
  it('rejects a published direction far from the occupant aim direction and a missing steer key', () => {
    const c = placed(); c.shot.hitPos = { x: c.shot.origin.x, y: c.shot.origin.y + 5, z: c.shot.origin.z };
    assert.throws(() => P.assertDriverSteerShot(c, dctx), /ordinary spread/);
    assert.throws(() => P.assertDriverSteerShot(placed(), { ...dctx, keys: [] }), /keydown before/);
  });
  it('rejects a late capture and a degenerate ray', () => {
    const late = placed(); late.finishedEpoch = late.epoch + 99;
    assert.throws(() => P.assertDriverSteerShot(late, dctx));
    const deg = placed(); deg.shot.hitPos = { ...deg.shot.origin };
    assert.throws(() => P.assertDriverSteerShot(deg, dctx), /ray|Non-degenerate|Finite/);
  });
});

describe('observer relay, aim sync and the server oracle (hit types, origin)', () => {
  const shot = { weapon: 29, hitType: 1, hitId: 3, origin: { x: 1, y: 2, z: 3 }, hitPos: { x: 4, y: 2, z: 3 }, offset: { x: 0, y: 0, z: 0 } };
  const relay = (o = {}) => ({ type: 'remoteBullet', playerId: 1, data: { WeaponID: 29, HitType: 1, HitID: 3, Origin: { x: 1, y: 2, z: 3 }, HitPos: { x: 4, y: 2, z: 3 }, Offset: { x: 0, y: 0, z: 0 }, ...o } });
  it('relay must match the published bullet field by field', () => {
    assert.ok(P.assertRelayMatchesShot(relay(), shot, { shooterId: 1 }));
    assert.throws(() => P.assertRelayMatchesShot(relay({ Origin: { x: 1.1, y: 2, z: 3 } }), shot, { shooterId: 1 }), /Relayed vector/);
    assert.throws(() => P.assertRelayMatchesShot(relay({ HitType: 0 }), shot, { shooterId: 1 }));
    assert.throws(() => P.assertRelayMatchesShot(relay(), shot, { shooterId: 2 }), /from the shooter/);
    assert.throws(() => P.assertRelayMatchesShot({ ...relay(), type: 'incomingBullet' }, shot, { shooterId: 1 }));
  });
  const aim = (o = {}, epoch = 1450) => ({ ...stamp(epoch), type: 'aim', playerId: 1, data: { CamMode: 55, CamFrontVector: { x: 1, y: 0, z: 0 }, CamPos: { x: 0, y: 0, z: 0 }, AimZ: 0, ...o } });
  it('203 aim vector must agree with the shot direction, mode and freshness', () => {
    const r = P.assertAimSyncMatchesShot(aim(), 1520, [1, 0, 0]);
    assert.equal(r.camMode, 55); assert.ok(r.errDeg < 1e-9);
    assert.equal(P.assertAimSyncMatchesShot(aim({ CamMode: 53 }), 1520, [1, 0, 0]).camMode, 53);
    assert.throws(() => P.assertAimSyncMatchesShot(aim({ CamMode: 4 }), 1520, [1, 0, 0]), /camera mode/);
    assert.throws(() => P.assertAimSyncMatchesShot(aim({ CamFrontVector: { x: 0, y: 1, z: 0 } }), 1520, [1, 0, 0]), /agree/);
    assert.throws(() => P.assertAimSyncMatchesShot(aim({}, 1000), 1520, [1, 0, 0]), /fresh/);
    assert.throws(() => P.assertAimSyncMatchesShot(aim({}, 1600), 1520, [1, 0, 0]), /fresh/);
    assert.ok(P.assertAimSyncMatchesShot(aim({ CamFrontVector: { x: 0, y: 1, z: 0 } }), 1520, [1, 0, 0], { requireTolerance: false }).errDeg > 80);
  });
  const sdLine = (o = {}) => {
    const f = { player: 1, weapon: 29, type: 1, hit: 3, state: 2, vehicle: 10, seat: 0, origin: '1.00000,2.00000,3.00000', hitpos: '4.00000,2.00000,3.00000', offset: '0.00000,0.00000,0.00000',
      camfront: '1.00000,0.00000,0.00000', campos: '0.00000,0.00000,0.00000', cammode: 55, keys: 4, ud: -128, lr: -128, car: '0.00000,0.00000,1.00000', quat: '1.00000,0.00000,0.00000,0.00000', velocity: '0.00000,0.10000,0.00000', ...o };
    return `[2026-11-05T10:00:00+0000] [Info] [sdshot] player=${f.player} weapon=${f.weapon} type=${f.type} hit=${f.hit} state=${f.state} vehicle=${f.vehicle} seat=${f.seat} origin=${f.origin} hitpos=${f.hitpos} offset=${f.offset} camfront=${f.camfront} campos=${f.campos} cammode=${f.cammode} keys=${f.keys} ud=${f.ud} lr=${f.lr} car=${f.car} quat=${f.quat} velocity=${f.velocity}`;
  };
  it('parses [sdshot] and compares with the publication', () => {
    const rows = P.parseSdShots([sdLine(), 'noise', sdLine({ player: 2 })].join('\n'));
    assert.equal(rows.length, 2); assert.deepEqual(rows[0].origin, [1, 2, 3]); assert.equal(rows[0].leftRight, -128);
    const ctx = { shooterId: 1, role: 'driver', vehicleId: 10, steerSign: -1 };
    assert.equal(P.assertSdShot(rows[0], shot, ctx).camMode, 55);
    assert.throws(() => P.assertSdShot({ ...rows[0], origin: [1.01, 2, 3] }, shot, ctx), /origin/);
    assert.throws(() => P.assertSdShot({ ...rows[0], state: 1 }, shot, ctx), /player state/);
    assert.throws(() => P.assertSdShot({ ...rows[0], leftRight: 0 }, shot, ctx), /steering axis/);
    assert.throws(() => P.assertSdShot({ ...rows[0], keys: 0 }, shot, ctx), /KEY_FIRE/);
    assert.throws(() => P.assertSdShot({ ...rows[0], camMode: 4 }, shot, ctx), /camera mode/);
    assert.throws(() => P.assertSdShot({ ...rows[0], hitType: 0 }, shot, ctx));
    assert.throws(() => P.assertSdShot(undefined, shot, ctx), /row required/);
    assert.throws(() => P.assertSdShot({ ...rows[0], camFront: [0, 1, 0] }, shot, { ...ctx, freeAimDirection: [1, 0, 0] }), /free-aim/);
    const miss = { ...shot, hitType: 0, hitId: 0, offset: { x: 1, y: 0, z: 0 } };
    assert.ok(P.assertSdShot({ ...rows[0], hitType: 0, hitId: 0, offset: [1, 0, 0] }, miss, ctx));
    assert.throws(() => P.assertSdShot({ ...rows[0], hitType: 0, hitId: 0, offset: [0, 1, 0] }, miss, ctx), /direction/);
    const pass = P.parseSdShots(sdLine({ state: 3, seat: 1, keys: 132, lr: 0 }))[0];
    assert.ok(P.assertSdShot(pass, shot, { shooterId: 1, role: 'passenger', vehicleId: 10 }));
    assert.throws(() => P.assertSdShot(pass, shot, { shooterId: 1, role: 'driver', vehicleId: 10, steerSign: -1 }));
  });
  it('server rows only grow, and the baseline must not change', () => {
    const a = P.parseSdShots(sdLine()), b = P.parseSdShots([sdLine(), sdLine({ player: 2 })].join('\n'));
    assert.equal(P.sdDelta(a, b).length, 1); assert.equal(P.sdDelta(a, a).length, 0);
    assert.throws(() => P.sdDelta(b, a)); assert.throws(() => P.sdDelta(a, P.parseSdShots(sdLine({ weapon: 28 }) + '\n' + sdLine())), /baseline/);
  });
});

describe('native arc rows ([pmcheck])', () => {
  const row = (i, lr, a) => { const q = qz(a); return { playerId: 1, tag: 'received-sync', state: 2, seat: 0, vehicleId: 10, weapon: 29, leftRight: lr, quat: [q[3], q[0], q[1], q[2]] }; };
  it('requires steering rows, armed weapon and a changing heading', () => {
    const rows = [row(0, 0, 0), row(1, -128, 10), row(2, -128, 25), row(3, -128, 40)];
    const r = P.assertNativeArc(rows, { driverId: 1, vehicleId: 10, weapon: 29, steerSign: -1 });
    assert.ok(r.nativeHeadingSpreadDeg >= 40 - 1e-9);
    assert.throws(() => P.assertNativeArc(rows.map((x) => ({ ...x, leftRight: 0 })), { driverId: 1, vehicleId: 10, weapon: 29, steerSign: -1 }), /steering axis/);
    assert.throws(() => P.assertNativeArc(rows.map((x) => ({ ...x, quat: [1, 0, 0, 0] })), { driverId: 1, vehicleId: 10, weapon: 29, steerSign: -1 }), /heading/);
    assert.throws(() => P.assertNativeArc(rows.map((x) => ({ ...x, weapon: 0 })), { driverId: 1, vehicleId: 10, weapon: 29, steerSign: -1 }));
    assert.throws(() => P.assertNativeArc(rows.slice(0, 2), { driverId: 1, vehicleId: 10, weapon: 29, steerSign: -1 }), /rows for the driver/);
    assert.throws(() => P.assertNativeArc(rows, { driverId: 1, vehicleId: 10, weapon: 29, steerSign: 1 }), /same direction/);
  });
});

describe('free aim (criterion b: arbitrary aim vector, not the fixed-side barrel, not along the car axis)', () => {
  const car = qz(40); // car turned 40 degrees since the phase start
  const fwd = P.basisOf(car).forward, right = P.basisOf(car).right;
  const shotAt = (dir, o = {}) => ({ direction: dir, carForward: fwd, carQuat: car, aimSource: 'camera-free', fixedDirection: right, origin: [0, 0, 1.5], ...o });
  const rot = (v, d) => { const a = d * Math.PI / 180; return [v[0] * Math.cos(a) - v[1] * Math.sin(a), v[0] * Math.sin(a) + v[1] * Math.cos(a), v[2]]; };
  it('accepts two commanded aim targets well off the car axis and the fixed barrel', () => {
    const a = rot(right, 30), b = rot(right, 55);
    const r = P.assertFreeAimShots([shotAt(a), shotAt(b)], { headingChangeDeg: 40 });
    assert.ok(r.bodyFrameSpreadDeg >= 24 && r.offAxisDeg[0] >= 20);
  });
  it('rejects a body-fixed barrel: same car-frame direction, authored source, or on the fixed direction', () => {
    assert.throws(() => P.assertFreeAimShots([shotAt(right), shotAt(right)], { headingChangeDeg: 40 }), /vary|off the authored/);
    assert.throws(() => P.assertFreeAimShots([shotAt(rot(right, 30), { aimSource: 'authored-fixed' }), shotAt(rot(right, 55))], { headingChangeDeg: 40 }), /camera-driven/);
    assert.throws(() => P.assertFreeAimShots([shotAt(rot(right, 5)), shotAt(rot(right, 12))], { headingChangeDeg: 40 }), /vary|off the authored/);
  });
  it('rejects shots along the car axis, a car that never turned and a single shot', () => {
    const f = fwd.map((v) => v);
    assert.throws(() => P.assertFreeAimShots([shotAt(rot(f, 3)), shotAt(rot(f, 14))], { headingChangeDeg: 40 }), /off the car axis/);
    assert.throws(() => P.assertFreeAimShots([shotAt(rot(right, 30)), shotAt(rot(right, 55))], { headingChangeDeg: 3 }), /turned by/);
    assert.throws(() => P.assertFreeAimShots([shotAt(rot(right, 30))], { headingChangeDeg: 40 }), /two shots/);
  });
  it('rays must converge on the aimed target', () => {
    const t = [10, 0, 1.5];
    assert.ok(P.assertConvergesOnTarget([{ origin: [0, 0, 1.5], direction: [1, 0, 0] }, { origin: [0, 2, 1.5], direction: [10, -2, 0] }], t));
    assert.throws(() => P.assertConvergesOnTarget([{ origin: [0, 0, 1.5], direction: [0, 1, 0] }], t), /within tolerance/);
    assert.throws(() => P.assertConvergesOnTarget([], t));
  });
  it('passenger muzzle keeps the seat side', () => {
    assert.ok(P.assertPassengerOriginSide([1, 0, 0], { seat: 1 })); assert.ok(P.assertPassengerOriginSide([-1, 0, 0], { seat: 2 }));
    assert.throws(() => P.assertPassengerOriginSide([-1, 0, 0], { seat: 1 })); assert.throws(() => P.assertPassengerOriginSide([0, 1, 0], { seat: 1 }));
  });
});

describe('look closed loop helpers', () => {
  it('measures aim error and recovers the gain from a probe', () => {
    const e = P.aimError([1, 0, 0], [0, 1, 0]); assert.ok(Math.abs(e.yawDeg - 90) < 1e-9 && Math.abs(e.totalDeg - 90) < 1e-9);
    const up = P.aimError([1, 0, 0], [Math.SQRT1_2, 0, Math.SQRT1_2]); assert.ok(Math.abs(up.pitchDeg - 45) < 1e-9);
    const after = [Math.cos(.1), Math.sin(.1), 0];
    const gain = P.estimateDegPerPixel([1, 0, 0], after, 40); assert.ok(Math.abs(gain - (.1 * 180 / Math.PI) / 40) < 1e-9);
    assert.throws(() => P.estimateDegPerPixel([1, 0, 0], [1, 0, 0], 40), /must move/);
    assert.throws(() => P.estimateDegPerPixel([1, 0, 0], after, 0));
    const d = P.lookDeltaFromError({ yawDeg: 10, pitchDeg: -5 }, .25);
    assert.deepEqual(d, { movementX: 40, movementY: -20 });
    assert.equal(P.lookDeltaFromError({ yawDeg: 1e6, pitchDeg: 0 }, .01).movementX, 200);
    assert.throws(() => P.lookDeltaFromError({ yawDeg: 1, pitchDeg: 1 }, 0));
    assert.throws(() => P.aimError([0, 0, 0], [1, 0, 0]));
  });
});

describe('negative controls (c)', () => {
  const ok = { aimingBefore: false, aimingAfter: false, aimSourceAfter: 'none', shotsDelta: 0, publicationsDelta: [{ type: 'vehicleState' }, { type: 'aimSync', state: { camMode: 4 } }], sdDeltaRows: [], vcDelta: 0, aimRelays: [] };
  it('no ADS: look and LMB alone change nothing and publish nothing', () => {
    assert.ok(P.assertNoAdsNoFreeAim(ok));
    assert.throws(() => P.assertNoAdsNoFreeAim({ ...ok, aimSourceAfter: 'camera-free' }), /free aim must not be active/);
    assert.throws(() => P.assertNoAdsNoFreeAim({ ...ok, shotsDelta: 1 }));
    assert.throws(() => P.assertNoAdsNoFreeAim({ ...ok, publicationsDelta: [{ type: 'bulletSync' }] }));
    assert.throws(() => P.assertNoAdsNoFreeAim({ ...ok, publicationsDelta: [{ type: 'aimSync', state: { camMode: 53 } }] }), /203 publication/);
    assert.throws(() => P.assertNoAdsNoFreeAim({ ...ok, sdDeltaRows: [{}] })); assert.throws(() => P.assertNoAdsNoFreeAim({ ...ok, vcDelta: 1 }));
    assert.throws(() => P.assertNoAdsNoFreeAim({ ...ok, aimRelays: [{ data: { CamMode: 55 } }] }), /203 relay/);
    assert.ok(P.assertNoAdsNoFreeAim({ ...ok, aimRelays: [{ data: { CamMode: 4 } }] }));
    assert.throws(() => P.assertNoAdsNoFreeAim({ ...ok, aimingAfter: true }));
    assert.throws(() => P.assertNoAdsNoFreeAim({ ...ok, aimingBefore: true }));
  });
  const fw = { weapon: 24, weaponName: 'DEAGLE', shotsDelta: 0, publicationsDelta: [], sdDeltaRows: [], vcDelta: 0, remoteBullets: [], eligible: false };
  it('forbidden weapon publishes nothing and is reported ineligible', () => {
    assert.ok(P.assertForbiddenWeaponBlocked(fw));
    assert.throws(() => P.assertForbiddenWeaponBlocked({ ...fw, weapon: 29, weaponName: 'MP5' }), /outside the proven/);
    assert.throws(() => P.assertForbiddenWeaponBlocked({ ...fw, eligible: true }), /not drive-by eligible/);
    assert.throws(() => P.assertForbiddenWeaponBlocked({ ...fw, remoteBullets: [{}] }));
    assert.throws(() => P.assertForbiddenWeaponBlocked({ ...fw, publicationsDelta: [{ type: 'bulletSync' }] }));
    assert.throws(() => P.assertForbiddenWeaponBlocked({ ...fw, weaponName: 'MP5' }), /actually be the equipped/);
  });
  it('aim without fire produces no bullets', () => {
    const af = { shotsDelta: 0, publicationsDelta: [], sdDeltaRows: [], vcDelta: 0, remoteBullets: [] };
    assert.ok(P.assertAimWithoutFire(af)); assert.throws(() => P.assertAimWithoutFire({ ...af, remoteBullets: [{}] })); assert.throws(() => P.assertAimWithoutFire({ ...af, shotsDelta: 1 }));
  });
});

describe('passenger free-aim shot, damage sequence, pm rows, pitch gain', () => {
  const car = qz(40), b = P.basisOf(car), p = [5, 5, 1];
  const o = p.map((v, i) => v + b.right[i] * 1 + (i === 2 ? .6 : 0)), dir = [-b.forward[0], -b.forward[1], 0];
  const pcap = (x = {}) => ({ ...stamp(1520), finishedEpoch: 1521, input: fg,
    fireInput: { ...stamp(1515), type: 'pointerdown', button: 0, buttons: 3, pointerType: 'mouse', targetTag: 'CANVAS', trusted: false, input: fg },
    aimInput: { ...stamp(1300), type: 'pointerdown', button: 2, buttons: 2, pointerType: 'mouse', targetTag: 'CANVAS', trusted: false, input: fg },
    shot: { weapon: 29, hitType: 1, hitId: 3, origin: { x: o[0], y: o[1], z: o[2] }, hitPos: { x: o[0] + dir[0] * 5, y: o[1] + dir[1] * 5, z: o[2] }, offset: { x: 0, y: 0, z: 0 } },
    combat: { occupantCombat: { role: 'passenger', eligible: true, context: { kind: 'driveby', vehicleId: 10, seat: 1, aimSource: 'camera-free', origin: [...o], direction: dir, fixedDirection: b.right } } },
    lastPassengerState: { ...stamp(1500), type: 'passengerState', input: fg, state: { vehicleId: 10, seat: 1, driveBy: true, weapon: 29, keys: 132, position: { x: p[0], y: p[1], z: p[2] } } },
    physicalVehicle: { vehicleId: 10, seated: true, passenger: true, quaternion: car, position: p, velocity: [0, 3, 0] }, ...x });
  const pctx = { vehicleId: 10, weapon: 29, seat: 1 };
  it('accepts a coherent camera-free passenger shot and exposes the free-aim row', () => {
    const r = P.assertPassengerFreeAimShot(pcap(), pctx);
    assert.equal(r.aimSource, 'camera-free'); assert.ok(r.carFrame[0] > 0); assert.ok(P.angleDeg(r.direction, r.fixedDirection) > 80);
  });
  it('rejects the authored fixed-side source, wrong side, missing driveBy bit, stale 211, wrong seat and a driver role', () => {
    const fixed = pcap(); fixed.combat.occupantCombat.context.aimSource = 'authored-fixed';
    assert.throws(() => P.assertPassengerFreeAimShot(fixed, pctx), /DEFECT-2/);
    const left = pcap(); const lo = p.map((v, i) => v - b.right[i] * 1 + (i === 2 ? .6 : 0));
    left.shot.origin = { x: lo[0], y: lo[1], z: lo[2] }; left.shot.hitPos = { x: lo[0] + dir[0] * 5, y: lo[1] + dir[1] * 5, z: lo[2] }; left.combat.occupantCombat.context.origin = lo;
    assert.throws(() => P.assertPassengerFreeAimShot(left, pctx), /seat side/);
    const nb = pcap(); nb.lastPassengerState.state.driveBy = false;
    assert.throws(() => P.assertPassengerFreeAimShot(nb, pctx), /driveBy bit/);
    const nk = pcap(); nk.lastPassengerState.state.keys = 4;
    assert.throws(() => P.assertPassengerFreeAimShot(nk, pctx), /132/);
    const st = pcap(); st.lastPassengerState = { ...st.lastPassengerState, ...stamp(1000) };
    assert.throws(() => P.assertPassengerFreeAimShot(st, pctx), /Fresh packet 211/);
    assert.throws(() => P.assertPassengerFreeAimShot(pcap(), { ...pctx, seat: 2 }));
    const dr = pcap(); dr.combat.occupantCombat.role = 'driver';
    assert.throws(() => P.assertPassengerFreeAimShot(dr, pctx), /eligible passenger/);
    const dt = pcap(); dt.physicalVehicle.passenger = false;
    assert.throws(() => P.assertPassengerFreeAimShot(dt, pctx), /seated passenger twin/);
  });
  it('sequential damage across a burst, with the exact armour-first order', () => {
    const rows = (n) => Array.from({ length: n }, () => ({ weapon: 29, bodypart: 3, amount: 8.25 }));
    const r = P.assertDamageSequence({ before: { health: 100, armour: 20 }, after: { health: 100, armour: 20 - 2 * 8.25 }, weapon: 29, authoredDamage: 25, rowsGive: rows(2), rowsTake: rows(2), hits: 2 });
    assert.ok(Math.abs(r.armour - 3.5) < 1e-9);
    assert.throws(() => P.assertDamageSequence({ before: { health: 100, armour: 20 }, after: { health: 100, armour: 20 }, weapon: 29, authoredDamage: 25, rowsGive: rows(2), rowsTake: rows(2), hits: 2 }), /Sequential/);
    assert.throws(() => P.assertDamageSequence({ before: { health: 100, armour: 20 }, after: { health: 100, armour: 11.75 }, weapon: 29, authoredDamage: 25, rowsGive: rows(2), rowsTake: rows(1), hits: 1 }), /One GiveDamage/);
    assert.throws(() => P.assertDamageSequence({ before: { health: 100, armour: 0 }, after: { health: 100, armour: 0 }, weapon: 29, authoredDamage: 25, rowsGive: [], rowsTake: [], hits: 0 }), /At least one/);
    const over = P.assertDamageSequence({ before: { health: 100, armour: 3 }, after: { health: 100 - (8.25 * 2 - 3), armour: 0 }, weapon: 29, authoredDamage: 25, rowsGive: rows(2), rowsTake: rows(2), hits: 2 });
    assert.equal(over.armour, 0);
  });
  it('parses full [pmcheck] rows and a tag segment', () => {
    const ln = (tag, lr, q = '1.00000,0.00000,0.00000,0.00000') => `[pmcheck] player=1 tag=${tag} state=2 vehicle=10 seat=0 interior=0 pos=0,0,1 car=0,0,1 quat=${q} velocity=0,0.1,0 keys=4 ud=0 lr=${lr} updates=1,0,0 health=100.00000 armour=0.00000 aimMode=55 weapon=29 ammo=120`;
    const logs = [ln('sd-start', 0), ln('received-sync', -128, '0.99,0.00000,0.00000,0.14'), ln('received-sync', -128), ln('sd-end', 0)].join('\n');
    const rows = P.parsePmRows(logs);
    assert.equal(rows.length, 4); assert.equal(rows[1].leftRight, -128); assert.deepEqual(rows[1].quat, [0.99, 0, 0, 0.14]); assert.equal(rows[1].aimMode, 55);
    assert.equal(P.pmSegment(logs, 1, 'sd-start', 'sd-end').length, 2);
    assert.throws(() => P.pmSegment(logs, 1, 'sd-start', 'nope'), /boundaries/); assert.throws(() => P.pmSegment(logs, 2, 'sd-start', 'sd-end'));
  });
  it('pitch gain from a vertical probe', () => {
    const up = [Math.cos(.05), 0, Math.sin(.05)];
    assert.ok(Math.abs(P.estimatePitchDegPerPixel([1, 0, 0], up, 40) - (.05 * 180 / Math.PI) / 40) < 1e-9);
    assert.throws(() => P.estimatePitchDegPerPixel([1, 0, 0], [1, 0, 0], 40), /elevation/);
  });
});

describe('damage, logs, capability, burst', () => {
  it('weapon-generic armour-first damage', () => {
    const base = { before: { health: 100, armour: 3 }, after: { health: 100 - (8.25 - 3), armour: 0 }, weapon: 29, authoredDamage: 25, bodypart: 3, give: { weapon: 29, bodypart: 3, amount: 8.25 }, take: { weapon: 29, bodypart: 3, amount: 8.25 } };
    assert.equal(P.assertDamage(base).armour, 0);
    assert.throws(() => P.assertDamage({ ...base, after: { health: 100, armour: 3 } }), /Armour-first/);
    assert.throws(() => P.assertDamage({ ...base, give: { ...base.give, weapon: 28 } }));
    assert.throws(() => P.assertDamage({ ...base, bodypart: 1 })); assert.throws(() => P.assertDamage({ ...base, authoredDamage: NaN }));
    const uzi = { ...base, weapon: 28, authoredDamage: 20, after: { health: 100 - (6.6 - 3), armour: 0 }, give: { weapon: 28, bodypart: 3, amount: 6.6 }, take: { weapon: 28, bodypart: 3, amount: 6.6 } };
    assert.ok(P.assertDamage(uzi));
  });
  it('parses damage and vcshot rows per weapon', () => {
    const logs = ['[dmg] give 1 to 3 amount=8.25 weapon=29 bodypart=3', '[dmg] give 1 to 3 amount=6.60 weapon=28 bodypart=3', '[dmg] take 3 from 1 amount=8.25 weapon=29 bodypart=3',
      '[vcshot] player=1 weapon=29 type=1 hit=3 offset=0.1,0.2,0.3', '[vcshot] player=2 weapon=29 type=0 hit=0 offset=1,0,0'].join('\n');
    assert.equal(P.damageRowsFor(logs, 1, 3, false, 29).length, 1); assert.equal(P.damageRowsFor(logs, 1, 3, true, 29).length, 1); assert.equal(P.damageRowsFor(logs, 1, 3, false, 28).length, 1);
    assert.equal(P.vcShotRows(logs, 1, 29).length, 1); assert.equal(P.vcShotRows(logs, 2, 28).length, 0);
  });
  it('capability preflight reports the exact missing client features', () => {
    assert.throws(() => P.assertClientCapability({}), /DEFECT-1/);
    assert.throws(() => P.assertClientCapability({ occupantCombat: { role: 'driver', eligible: false, intent: {}, context: { kind: 'blocked' } } }), /DEFECT-2/);
    const full = { occupantCombat: { role: 'driver', eligible: true, intent: { aim: false, fire: false }, context: { kind: 'driveby', aimSource: 'camera-free', origin: [0, 0, 0], direction: [1, 0, 0], fixedDirection: null } } };
    assert.ok(P.assertClientCapability(full));
    assert.throws(() => P.assertClientCapability(undefined));
  });
  it('burst accounting is bounded and publication-per-shot', () => {
    assert.ok(P.assertBurst({ shotRows: [1, 2], publications: [{ type: 'bulletSync' }, { type: 'bulletSync' }, { type: 'vehicleState' }] }));
    assert.throws(() => P.assertBurst({ shotRows: [1, 2], publications: [{ type: 'bulletSync' }] }));
    assert.throws(() => P.assertBurst({ shotRows: [], publications: [] }));
    assert.throws(() => P.assertBurst({ shotRows: Array(9).fill(1), publications: Array(9).fill({ type: 'bulletSync' }) }));
  });
  it('bounds are frozen', () => { assert.throws(() => { 'use strict'; STEER.minYawDeg = 0; }); assert.ok(Object.isFrozen(STEER.camModes)); });
});
