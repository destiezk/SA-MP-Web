/** Verifier search limits, never gameplay/native constants. No actor or ray is changed here. */
'use strict';
const assert = require('node:assert/strict');
const LIMITS = Object.freeze({ maxWalk: 8, maxRay: 12, minRay: .2, maxSteps: 64, maxTravel: 9,
  maxPulseMs: 100, minPulseMs: 30, previewDistance: .35, xyTolerance: .07, supportDelta: .10, peerCoherence: .18 });
const tuple = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const distanceXY = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function candidates({ origin, direction, zones, peerRoot, character, world }, limits = LIMITS) {
  const rejected = [];
  if (!tuple(origin) || !tuple(direction) || Math.abs(Math.hypot(...direction) - 1) > 1e-6 ||
    !tuple(peerRoot) || !tuple(character?.bodyPosition) || !character.grounded || !Array.isArray(zones))
    return { proposals: [], rejected: ['invalid-or-ungrounded-live-input'] };
  const planar = direction[0] ** 2 + direction[1] ** 2;
  if (planar < 1e-6) return { proposals: [], rejected: ['vertical-barrel'] };
  if (distanceXY(peerRoot, character.bodyPosition) > limits.peerCoherence || Math.abs(peerRoot[2] - character.bodyPosition[2]) > limits.peerCoherence)
    return { proposals: [], rejected: ['unsettled-rendered-peer-root'] };
  if (world !== null && (!Number.isFinite(world?.toi) || world.toi < 0))
    return { proposals: [], rejected: ['invalid-live-world-ray'] };
  const proposals = [];
  zones.forEach((zone, zoneIndex) => {
    if (!tuple(zone.center) || !Number.isFinite(zone.radius) || zone.radius <= 0 || !Number.isInteger(zone.bodypart)) return;
    // Search only the inner half of the actual sphere's vertical extent; no enlarged zones.
    const inset = zone.radius / 2;
    let min = limits.minRay, max = Math.min(limits.maxRay, world === null ? Infinity : world.toi - .025);
    if (Math.abs(direction[2]) < 1e-6) {
      if (Math.abs(origin[2] - zone.center[2]) > inset) { rejected.push({ zoneIndex, reason: 'height-unreachable' }); return; }
    } else {
      const a = (zone.center[2] - inset - origin[2]) / direction[2];
      const b = (zone.center[2] + inset - origin[2]) / direction[2];
      min = Math.max(min, Math.min(a, b)); max = Math.min(max, Math.max(a, b));
    }
    if (min > max) { rejected.push({ zoneIndex, reason: 'behind-out-of-range-or-solid' }); return; }
    const offset = zone.center.map((value, axis) => value - peerRoot[axis]);
    const projected = ((character.bodyPosition[0] + offset[0] - origin[0]) * direction[0] +
      (character.bodyPosition[1] + offset[1] - origin[1]) * direction[1]) / planar;
    const t = Math.max(min, Math.min(max, projected));
    const point = origin.map((value, axis) => value + t * direction[axis]);
    const body = [point[0] - offset[0], point[1] - offset[1], character.bodyPosition[2]];
    const walk = distanceXY(body, character.bodyPosition);
    if (walk > limits.maxWalk) { rejected.push({ zoneIndex, reason: 'walk-budget' }); return; }
    proposals.push({ body, zoneIndex, bodypart: zone.bodypart, boneId: zone.boneId, observedZone: zone,
      observedPeerRoot: peerRoot, observedBody: character.bodyPosition, offset, t, point, walk });
  });
  proposals.sort((a, b) => a.walk - b.walk || a.t - b.t);
  return { proposals, rejected };
}
function movement(body, goal, cameraDirection, measuredSpeed = 0, limits = LIMITS) {
  assert.ok(Number.isFinite(measuredSpeed) && measuredSpeed >= 0, 'Finite observed speed required');
  assert.ok(tuple(body) && tuple(goal) && tuple(cameraDirection), 'Finite observed movement/camera tuple required');
  const cameraLength = Math.hypot(cameraDirection[0], cameraDirection[1]);
  assert.ok(cameraLength > 1e-6, 'Actual camera must have a planar direction');
  const forward = [cameraDirection[0] / cameraLength, cameraDirection[1] / cameraLength];
  const right = [forward[1], -forward[0]];
  const delta = [goal[0] - body[0], goal[1] - body[1]], distance = Math.hypot(...delta);
  if (distance <= limits.xyTolerance) return null;
  const options = [];
  for (const [f, r] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]) {
    const length = Math.hypot(f, r), direction = [(forward[0]*f+right[0]*r)/length, (forward[1]*f+right[1]*r)/length];
    options.push({ direction, alignment: (direction[0]*delta[0]+direction[1]*delta[1])/distance,
      keys: [...(f > 0 ? ['KeyW'] : f < 0 ? ['KeyS'] : []), ...(r > 0 ? ['KeyD'] : r < 0 ? ['KeyA'] : [])] });
  }
  options.sort((a,b) => b.alignment-a.alignment);
  const best = options[0];
  const pulseMs = Math.max(limits.minPulseMs, Math.min(limits.maxPulseMs, Math.round(distance / Math.max(1, measuredSpeed) * 500)));
  const reach = Math.min(distance, limits.previewDistance);
  return { ...best, forward, right, distance, pulseMs, preview: [body[0]+best.direction[0]*reach, body[1]+best.direction[1]*reach, body[2]] };
}
function capsuleQuery(body, halfExtents) {
  assert.ok(tuple(body) && tuple(halfExtents) && halfExtents.every((v) => v > 0));
  const radius = Math.min(halfExtents[0], halfExtents[1]), cylinderHalf = halfExtents[2] - radius;
  // setupCharacter clamps radius/cylinderHalf to0.1; refuse smaller profiles rather than understating the physical volume.
  assert.ok(radius >= .1 && cylinderHalf >= .1, 'Observed character must use the ordinary unclamped upright capsule');
  return { origin: [body[0], body[1], body[2]-cylinderHalf], direction: [0,0,1], radius, distance: 2*cylinderHalf };
}
function assertSafety(value, limits = LIMITS) {
  assert.equal(value.character?.grounded, true); assert.equal(value.enter?.busy, false); assert.equal(value.twin, null);
  assert.ok(value.vitals?.health > 0 && !value.cameraScript, 'Living ordinary on-foot camera required');
  assert.ok(value.car?.authored && value.car.enabled && Number.isFinite(value.car.body), 'Actual retained car COL required');
  assert.ok(Array.isArray(value.cameraCollisionAudit), 'Observe all server-object camera exclusions');
  assert.ok(value.cameraCollisionAudit.every((row) => row.body === null || row.cameraCollision === true),
    'Camera sweep cannot stand in for physical clearance when another authored solid is camera-excluded');
  for (const key of ['current', 'candidate', 'preview']) {
    const check = value.checks[key]; assert.ok(check?.query && tuple(check.query.origin), 'Recorded actual capsule query required');
    assert.equal(check.sweep, null, 'Any authored car/world capsule intersection refuses movement');
    assert.ok(tuple(check.floor?.point), 'Actual authored support required; no invented ground');
    assert.notEqual(check.floor.body, value.car.body, 'Never stand on the carrying car to create a hit');
    assert.ok(Math.abs(check.floor.point[2] - value.checks.current.floor.point[2]) <= limits.supportDelta,
      'Bounded ordinary walking plane only; no invented height adjustment');
  }
}
module.exports = { LIMITS, assertSafety, candidates, capsuleQuery, distanceXY, movement };
