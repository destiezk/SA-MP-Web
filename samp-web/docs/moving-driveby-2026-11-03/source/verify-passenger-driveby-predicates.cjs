'use strict';
const assert = require('node:assert/strict');

/** Claiming retires the remote wrapper; the same lifetime's actual physical twin owns COL. */
function carryingSource(registry, active, vehicleId) {
  assert.ok(registry && registry.vehicleId === vehicleId && registry.status === 'ready' && registry.authored === true,
    'Actual carrying-car authored registry lifetime required');
  if (registry.claimed) {
    assert.equal(registry.enabled, false, 'Claimed remote wrapper must yield to the physical twin');
    assert.ok(active && active.vehicleId === vehicleId && active.passenger === true && active.seated === true
      && active.authoredCollision === true && Number.isFinite(active.body) && active.body === registry.twinBody,
    'Claimed carrying car requires its matching actual seated authored passenger physical twin');
    return { owner: 'local-passenger-twin', body: active.body, wrapperBody: registry.body };
  }
  assert.equal(registry.enabled, true, 'Unclaimed carrying wrapper must retain enabled COL');
  assert.ok(Number.isFinite(registry.body));
  return { owner: 'remote-wrapper', body: registry.body, wrapperBody: registry.body };
}


/** Diagnostic only: compare the actual authored barrel ray with published real HAnim zones
 * and an actual PhysicsWorld.raycast result. Never rotates/teleports a ped or ignores COL. */
function fixedSideGeometry({ origin, direction, zones, world, carryingBody, range = 45 }) {
  const valid = (tuple) => Array.isArray(tuple) && tuple.length === 3 && tuple.every(Number.isFinite);
  if (!valid(origin) || !valid(direction) || Math.abs(Math.hypot(...direction) - 1) > 1e-6 ||
    !Number.isFinite(range) || range <= 0) return { exposed: false, reason: 'invalid-pose' };
  const hits = zones.flatMap((zone) => {
    if (!valid(zone.center) || !Number.isFinite(zone.radius) || zone.radius <= 0) return [];
    const offset = origin.map((value, index) => value - zone.center[index]);
    const c = offset.reduce((sum, value) => sum + value * value, 0) - zone.radius ** 2;
    const projected = offset.reduce((sum, value, index) => sum + value * direction[index], 0);
    const disc = projected ** 2 - c;
    if (disc < 0 && c > 0) return [];
    const toi = c <= 0 ? 0 : -projected - Math.sqrt(Math.max(0, disc));
    return toi >= 0 && toi <= range ? [{ bodypart: zone.bodypart, toi, zone }] : [];
  }).sort((a, b) => a.toi - b.toi);
  const ped = hits[0] ?? null;
  if (!ped) return { exposed: false, ped, world, reason: 'no-ped' };
  if (world !== null && (!Number.isFinite(world.toi) || world.toi < 0))
    return { exposed: false, ped, world, reason: 'invalid-world-hit' };
  if (world && world.toi <= ped.toi + .025)
    return { exposed: false, ped, world, reason: world.body === carryingBody ? 'carrying-col' : 'world-col' };
  return { exposed: true, ped, world, reason: 'exposed' };
}

function nativeRows(logs) {
  return [...logs.matchAll(/\[pmcheck\] player=(\d+) tag=(\S+) state=(\d+) vehicle=(\d+) seat=(-?\d+) interior=(\d+) pos=([^ ]+) car=([^ ]+) quat=([^ ]+) velocity=([^ ]+) keys=(\d+) ud=(-?\d+) lr=(-?\d+) updates=(\d+),(\d+),(\d+) health=([-\d.]+) armour=([-\d.]+) aimMode=(\d+) weapon=(\d+) ammo=(\d+)/g)]
    .map((m) => ({ playerId: +m[1], tag: m[2], state: +m[3], vehicleId: +m[4], seat: +m[5],
      position: m[7].split(',').map(Number), car: m[8].split(',').map(Number), velocity: m[10].split(',').map(Number),
      keys: +m[11], upDown: +m[12], leftRight: +m[13], driverUpdates: +m[14], passengerUpdates: +m[15],
      footUpdates: +m[16], health: +m[17], armour: +m[18], aimMode: +m[19], weapon: +m[20], ammo: +m[21] }));
}

function assertPassengerAuthority(rows, { playerId, vehicleId, seat = 1, keys }) {
  assert.ok(rows.length > 0, 'Actual received native passenger observations required');
  for (const row of rows) {
    assert.equal(row.playerId, playerId); assert.equal(row.state, 3); assert.equal(row.vehicleId, vehicleId);
    assert.equal(row.seat, seat); assert.equal(row.driverUpdates, 0, 'No native200 authority');
    assert.equal(row.footUpdates, 0, 'No native207 authority');
    assert.ok(row.passengerUpdates > 0, 'Actual native211 required');
    assert.equal(row.leftRight, 0); assert.equal(row.upDown, 0);
    if (keys !== undefined) assert.equal(row.keys, keys);
    assert.equal(row.weapon, 29, 'Actual MP5 armed native state');
  }
}

function assertPeerPassenger(events, { playerId, vehicleId, keys, driveBy }) {
  const relevant = events.filter((event) => event.playerId === playerId);
  assert.equal(relevant.some((event) => ['foot', 'vehicle', 'unoccupied'].includes(event.type)), false,
    'Actual peer must not receive passenger as foot/driver/unoccupied authority');
  const packets = relevant.filter((event) => event.type === 'passenger');
  assert.ok(packets.length > 0, 'Actual peer211 required');
  assert.ok(packets.some((event) => event.data.VehicleID === vehicleId && event.data.Keys === keys &&
    Boolean(event.data.DriveBySeatAdditionalKeyWeapon & 64) === driveBy &&
    (event.data.DriveBySeatAdditionalKeyWeapon & 63) === 1 &&
    ((event.data.DriveBySeatAdditionalKeyWeapon >>> 8) & 63) === 29), 'Actual211 seat/MP5/keys/driveBy fields required');
}

function assertNoAuthorityPublication(events, since) {
  assert.ok(Number.isFinite(since),'Finite actual authority publication boundary required');
  const active = events.filter((event) => event.at >= since && event.state !== null);
  assert.equal(active.some((event) => ['vehicleState', 'unoccupiedState'].includes(event.type)), false,
    'No passenger driver/unoccupied cache publication; explicit null retirement remains legal');
}

/** RPC115 GiveDamage is independent of native WeaponShot veto; it is a report, not victim loss. */
function assertBlockedDamage(expectation, { giveDelta, takeDelta }) {
  assert.equal(takeDelta, 0, 'Blocked/vetoed shot must not cause victim TakeDamage');
  if (expectation === 'veto') {
    assert.ok(Number.isInteger(giveDelta) && giveDelta >= 0 && giveDelta <= 1,
      'Record independent shooter GiveDamage without interpreting it as accepted victim damage');
  } else assert.equal(giveDelta, 0, 'A real geometry miss must not report shooter GiveDamage');
  return { giveDelta, takeDelta };
}

/** Actual publication + native callback must identify the intended ped even when veto prevents relay. */
function assertPedBullet({ shot, callback, victimId, bodypart, geometry }) {
  assert.equal(shot?.weapon, 29); assert.equal(shot.hitType, 1); assert.equal(shot.hitId, victimId);
  const native = /\[vcshot\] player=(\d+) weapon=(\d+) type=(\d+) hit=(\d+) /.exec(callback ?? '');
  assert.ok(native, 'Concrete native shot callback required');
  assert.equal(+native[2], 29); assert.equal(+native[3], 1); assert.equal(+native[4], victimId);
  assert.equal(geometry?.exposed, true, 'Actual published ray must precede carrying/world solids');
  assert.equal(geometry.ped.bodypart, bodypart, 'Actual published ray and shot bodypart must agree');
}

/** A recorded real spread miss is diagnostic only; it never satisfies a ped/wall acceptance gate. */
function assertSpreadMiss({ shooterId, shot, callback, geometry, before, after, giveDelta, takeDelta, acceptedCount, wall }) {
  assert.equal(shot?.weapon,29); assert.equal(shot.hitType,0); assert.equal(shot.hitId,0);
  const native = /\[vcshot\] player=(\d+) weapon=29 type=0 hit=0 /.exec(callback ?? '');
  assert.ok(native, 'Actual native world/miss callback required'); assert.equal(+native[1],shooterId);
  assert.equal(geometry?.exposed,false); assert.equal(geometry.reason,'no-ped'); assert.equal(geometry.ped,null);
  for (const key of ['health','armour']) { assert.ok(Number.isFinite(before[key])); assert.equal(after[key],before[key]); }
  assert.equal(giveDelta,0); assert.equal(takeDelta,0); assert.equal(acceptedCount,0);
  if (wall) {
    assert.equal(wall.modelId,3055); assert.equal(wall.collision?.status,'ready'); assert.equal(wall.collision.bodies,1);
    assert.ok(Number.isFinite(wall.body)); assert.equal(geometry.world?.body,wall.body);
  } else assert.equal(geometry.world,null,'Ordinary unblocked spread miss must have no intervening solid');
  return { reason:'actual-published-spread-miss', accepted:false };
}

function assertWallPreserved(logs, { playerId, objectId, position }) {
  const rows = [...logs.matchAll(/\[playwallkeep\] player=(\d+) object=(\d+) model=3055 state=(\d+) before=([^ ]+) after=([^\r\n ]+)/g)]
    .filter((row) => +row[1] === playerId && +row[2] === objectId);
  assert.equal(rows.length, 1, 'Exactly one current native wall-only creation marker required');
  const row = rows[0]; assert.equal(+row[3], 1, 'Victim must remain native on foot');
  const before = row[4].split(',').map(Number), after = row[5].split(',').map(Number);
  for (const tuple of [position, before, after])
    assert.ok(Array.isArray(tuple) && tuple.length === 3 && tuple.every(Number.isFinite));
  assert.ok(Math.hypot(...before.map((value, index) => value - position[index])) < .05,
    'Native wall creation must retain the actual keyboard-positioned victim');
  assert.deepEqual(after, before, 'Wall-only fixture must not relocate the native victim');
  return { playerId, objectId, before, after };
}

function assertWallGeometry(view) {
  const wall = view.wall;
  assert.equal(wall?.modelId, 3055, 'Exact native3055 model required');
  assert.equal(wall.collision?.status, 'ready'); assert.equal(wall.collision.bodies, 1);
  assert.ok(Number.isFinite(wall.body), 'Actual current object collider handle required');
  assert.equal(view.decision.reason, 'world-col');
  assert.equal(view.world?.body, wall.body, 'First actual ray hit must be that3055 collider');
}

/** Current authored MP5 tiers all use25 damage; network player scale is0.33, no zone multiplier. */
function assertMp5Damage({ before, after, bodypart, authoredDamage, accepted, give, take }) {
  assert.equal(authoredDamage, 25, 'Current authored MP5 damage profile required');
  assert.ok(Number.isInteger(bodypart) && bodypart >= 3 && bodypart <= 9);
  const damage = Math.round(authoredDamage * 33) / 100;
  const absorbed = Math.min(before.armour, damage);
  const expected = { armour: before.armour - absorbed, health: Math.max(0, before.health - (damage - absorbed)) };
  for (const key of ['health', 'armour']) {
    assert.ok(Number.isFinite(before[key]) && Number.isFinite(after[key]));
    assert.ok(Math.abs(after[key] - expected[key]) < 1e-7, 'Exact armour-first MP5 ' + key);
    assert.ok(Math.abs(accepted[key + 'After'] - expected[key]) < 1e-7, 'Accepted victim event ' + key);
    assert.equal(accepted[key + 'Before'], before[key]);
  }
  assert.equal(accepted.bodypart, bodypart); assert.equal(accepted.weapon, 29);
  for (const row of [give, take]) {
    assert.equal(row?.bodypart, bodypart); assert.equal(row.weapon, 29);
    assert.ok(Math.abs(row.amount - damage) <= .051, 'Native one-decimal damage callback amount');
  }
  return { damage, ...expected, primaryHealth: Math.trunc(expected.health), primaryArmour: Math.trunc(expected.armour) };
}

/** On-foot peer relay uses compressed nibbles; own primary/native getters use raw bytes. */
function assertPeerFootVitals(events, { playerId, primaryHealth, primaryArmour }) {
  for (const raw of [primaryHealth, primaryArmour]) assert.ok(Number.isInteger(raw) && raw >= 0 && raw <= 100);
  // incoming-foot.ts percentToNibble/percentFromNibble and native compressed pair.
  const percent = (raw) => Math.min(100, Math.ceil(raw / 7) * 7);
  const expected = { health: percent(primaryHealth), armour: percent(primaryArmour) };
  const matches = events.filter((event) => event.type === 'foot' && event.playerId === playerId
    && event.data.HealthArmour?.x === expected.health && event.data.HealthArmour?.y === expected.armour);
  assert.ok(matches.length > 0, 'Actual peer207 must carry documented compressed victim vitals');
  return { ...expected, observations: matches.length };
}

function damageRows(logs, shooterId, victimId, taking) {
  const prefix = taking ? `[dmg] take ${victimId} from ${shooterId} ` : `[dmg] give ${shooterId} to ${victimId} `;
  return logs.split('\n').filter((line) => line.includes(prefix)).flatMap((line) => {
    const fields = /amount=([-\d.]+) weapon=(\d+) bodypart=(\d+)/.exec(line);
    return fields ? [{ amount: +fields[1], weapon: +fields[2], bodypart: +fields[3] }] : [];
  }).filter((row) => row.weapon === 29);
}

function damageCount(logs, shooterId, victimId, taking) {
  return logs.split('\n').filter((line) => line.includes(taking ? `[dmg] take ${victimId} from ${shooterId} `
    : `[dmg] give ${shooterId} to ${victimId} `) && line.includes('weapon=29 ')).length;
}
module.exports = { assertSpreadMiss, assertWallPreserved, assertPeerFootVitals, carryingSource, assertPedBullet, assertWallGeometry, assertMp5Damage, damageRows, assertBlockedDamage, assertNoAuthorityPublication, assertPassengerAuthority, assertPeerPassenger, damageCount, fixedSideGeometry, nativeRows };
