export interface NativeCollisionHealth {
  /** Nominal native subtraction, before the special crossing-zero replacement with1. */
  calculatedLoss: number;
  healthAfter: number;
}
export interface NativeStaticImpactContact {
  body: number;
  chassisCollider: number;
  fixedStep: number;
  /** Matched world-space solver point/normal; the normal points from obstacle into chassis. */
  normalIntoBody: Vector;
  obstacle: {
    authored: boolean;
    body: null | number;
    /** Immutable/fixed response only; momentarily resting dynamic/kinematic objects are not walls. */
    bodyType: 'dynamic' | 'fixed' | 'kinematic';
    collider: number;
    kind: 'building' | 'object' | 'unsupported' | 'vehicle';
    response: 'hard' | 'soft';
    sensor: boolean;
  };
  ownershipGeneration: number;
  point: Vector;
}

export interface NativeStaticImpactHandling {
  /** Source handling values, without driving defaults or prior runtime conversion. */
  centerOfMass: Vector;
  collisionDamageMultiplier: number;
  mass: number;
  turnMass: number;
}

export interface NativeStaticImpactMotion {
  /** Measured Rapier COM; it can differ from transformed native handling COM. */
  actualWorldCom: Vector;
  angularVelocity: Vector;
  body: number;
  fixedStep: number;
  linearVelocity: Vector;
  ownershipGeneration: number;
  position: Vector;
  rotation: Rotation;
  seconds: number;
}

export interface NativeStaticImpactOwner {
  authoredChassis: boolean;
  body: number;
  canBeDamaged: boolean;
  collisionProof: boolean;
  externallyDriven: boolean;
  handling: NativeStaticImpactHandling | null;
  /** Excludes special models, less-damage/story bonuses, boats/bikes, attached or soft-response branches. */
  nativeBranch: 'ordinary-player-automobile' | 'unsupported';
  ownershipGeneration: number;
  role: 'driver' | 'passenger' | 'remote' | 'unoccupied';
  wrecked: boolean;
}

export interface NativeStaticImpactResult extends NativeCollisionHealth {
  body: number;
  fixedStep: number;
  intensity: number;
  /** The winning contact's obstacle kind (which native record took the strict maximum). */
  obstacleKind: 'building' | 'object' | 'vehicle';
  ownershipGeneration: number;
}

type Rotation = readonly [number, number, number, number];

/** Bounded static-contact bridge. Native source: CPhysical::ApplyCollisionAlt
 * (Physical.cpp:1457), CAutomobile::VehicleDamage (Automobile.cpp:2805),
 * cHandlingDataMgr::ConvertDataToGameUnits (:299), CTimer::TIMESTEP_PER_SECOND.
 * Rapier contacts/pre-state are a bounded bridge, not native solver parity.
 */
type Vector = readonly [number, number, number];

/** Float32 contact/quaternion roundoff tolerance, not a gameplay damage threshold. */
const UNIT_ROUNDOFF = 1e-5;

/** One body/owner/fixed-step batch, one maximum intensity. Caller consumes each batch once
 * and rechecks ownership/current HP at application; no health accumulator or episode cooldown.
 */
export function evaluateNativeStaticImpact(
  owner: Readonly<NativeStaticImpactOwner>,
  motion: Readonly<NativeStaticImpactMotion>,
  contacts: readonly Readonly<NativeStaticImpactContact>[],
  currentHealth: number,
): NativeStaticImpactResult | null {
  const handling = owner.handling;
  if (
    owner.role !== 'driver' ||
    owner.externallyDriven !== false ||
    owner.authoredChassis !== true ||
    owner.nativeBranch !== 'ordinary-player-automobile' ||
    owner.canBeDamaged !== true ||
    owner.collisionProof !== false ||
    owner.wrecked !== false ||
    !handle(owner.body) ||
    !ordinal(owner.ownershipGeneration) ||
    handling === null ||
    !validHandling(handling) ||
    motion.body !== owner.body ||
    motion.ownershipGeneration !== owner.ownershipGeneration ||
    !ordinal(motion.fixedStep) ||
    !Number.isFinite(motion.seconds) ||
    motion.seconds <= 0 ||
    !vector(motion.actualWorldCom) ||
    !vector(motion.position) ||
    !vector(motion.linearVelocity) ||
    !vector(motion.angularVelocity) ||
    !unit(motion.rotation, 4)
  )
    return null;
  const nativeComOffset = rotate(handling.centerOfMass, motion.rotation);
  const nativeCom: Vector = [
    motion.position[0] + nativeComOffset[0],
    motion.position[1] + nativeComOffset[1],
    motion.position[2] + nativeComOffset[2],
  ];
  const up = rotate([0, 0, 1], motion.rotation);
  if (!vector(nativeCom) || !vector(up)) return null;
  if (up[2] <= 0) return null; // flipped/overturned response is outside this ordinary upright slice
  let maximum: null | number = null;
  let winner: null | Readonly<NativeStaticImpactContact> = null;
  // Admitted contacts are exactly building/object/vehicle, so the kind narrows without a cast.
  let winnerKind: NativeStaticImpactResult['obstacleKind'] = 'object';
  for (const contact of contacts) {
    const obstacle = contact.obstacle;
    // CPhysical::ProcessCollision dispatches fixed buildings through
    // ApplyCollisionAlt and movable pairs through ApplyCollision, but both
    // compute this body's damage intensity from THIS body alone (self speed at
    // the point, self mass/turnMass, elasticity+1; Physical.cpp:1008-1012 vs
    // :1614-1620) — the obstacle's mass/velocity never enter the damage term.
    if (
      contact.body !== owner.body ||
      contact.ownershipGeneration !== owner.ownershipGeneration ||
      contact.fixedStep !== motion.fixedStep ||
      !handle(contact.chassisCollider) ||
      !handle(obstacle.collider) ||
      obstacle.collider === contact.chassisCollider ||
      obstacle.body === owner.body ||
      (obstacle.body !== null && !handle(obstacle.body)) ||
      obstacle.authored !== true ||
      !admittedObstacle(obstacle) ||
      obstacle.sensor !== false ||
      obstacle.response !== 'hard' ||
      !vector(contact.point) ||
      !unit(contact.normalIntoBody, 3)
    )
      continue;
    const normal = contact.normalIntoBody;
    const angularSpeed = cross(motion.angularVelocity, subtract(contact.point, motion.actualWorldCom));
    const pointSpeed: Vector = [
      motion.linearVelocity[0] + angularSpeed[0],
      motion.linearVelocity[1] + angularSpeed[1],
      motion.linearVelocity[2] + angularSpeed[2],
    ];
    const lever = cross(subtract(contact.point, nativeCom), normal);
    const effectiveMass = 1 / (1 / handling.mass + dot(lever, lever) / handling.turnMass);
    if (!vector(pointSpeed) || !vector(lever) || !Number.isFinite(effectiveMass) || effectiveMass <= 0) continue;
    const intensity = (1.05 * effectiveMass * Math.max(0, -dot(pointSpeed, normal))) / 50;
    if (Number.isFinite(intensity) && (maximum === null || intensity > maximum)) {
      maximum = intensity;
      winner = contact;
      winnerKind = obstacle.kind === 'building' || obstacle.kind === 'object' ? obstacle.kind : 'vehicle';
    }
  }
  if (maximum === null || winner === null) return null;
  // SetDamagedPieceRecord chooses a strict maximum first; VehicleDamage then
  // exempts its selected upward building record. A weaker wall cannot replace it.
  if (winner.obstacle.kind === 'building' && dot(winner.normalIntoBody, up) > 0.6) return null;
  const health = nativePlayerCollisionHealth(currentHealth, maximum, handling.mass, handling.collisionDamageMultiplier);

  return health === null
    ? null
    : {
        ...health,
        body: owner.body,
        fixedStep: motion.fixedStep,
        intensity: maximum,
        obstacleKind: winnerKind,
        ownershipGeneration: owner.ownershipGeneration,
      };
}

/** Proven ordinary player HP arithmetic only; this does not confer simulation authority.
 * Prior health is bounded to the defined nonnegative uint16 conversion domain.
 */
export function nativePlayerCollisionHealth(
  health: number,
  intensity: number,
  mass: number,
  rawCollisionDamageMultiplier: number,
): NativeCollisionHealth | null {
  if (
    !Number.isFinite(health) ||
    health < 0 ||
    health >= 65536 ||
    !Number.isFinite(intensity) ||
    intensity < 0 ||
    !Number.isFinite(mass) ||
    mass <= 0 ||
    !Number.isFinite(rawCollisionDamageMultiplier) ||
    rawCollisionDamageMultiplier < 0
  )
    return null;
  const threshold = (mass / 1500) * 25;
  const calculatedLoss =
    intensity > threshold ? ((intensity - threshold) * ((rawCollisionDamageMultiplier * 2000) / mass) * 0.6) / 2 : 0;
  const remaining = health - calculatedLoss;
  if (!Number.isFinite(calculatedLoss) || !Number.isFinite(remaining)) return null;

  return {
    calculatedLoss,
    healthAfter: calculatedLoss > 0 && remaining <= 0 && Math.trunc(health) > 0 ? 1 : remaining,
  };
}

/** CPhysical::ProcessCollision dispatches fixed buildings through ApplyCollisionAlt and movable
 * pairs through ApplyCollision (Physical.cpp:4052/4080 vs :4212+); both compute this body's damage
 * intensity from THIS body alone (self speed at the point, self mass/turnMass, elasticity+1;
 * Physical.cpp:1008-1012 vs :1614-1620) — the obstacle's mass/velocity never enter the damage term.
 */
function admittedObstacle(obstacle: Readonly<NativeStaticImpactContact>['obstacle']): boolean {
  if (obstacle.kind === 'vehicle') return obstacle.bodyType === 'dynamic' || obstacle.bodyType === 'kinematic';

  return obstacle.kind === 'building' || obstacle.kind === 'object' ? obstacle.bodyType === 'fixed' : false;
}

function cross(a: Vector, b: Vector): Vector {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: Vector, b: Vector): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function handle(value: number): boolean {
  // Rapier handles encode generations in float64 bits; valid handles need not be integers.
  return Number.isFinite(value) && value >= 0;
}

function ordinal(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function rotate(v: Vector, q: Rotation): Vector {
  const axis: Vector = [q[0], q[1], q[2]];
  const uv = cross(axis, v);
  const uuv = cross(axis, uv);

  return [v[0] + 2 * (q[3] * uv[0] + uuv[0]), v[1] + 2 * (q[3] * uv[1] + uuv[1]), v[2] + 2 * (q[3] * uv[2] + uuv[2])];
}

function subtract(a: Vector, b: Vector): Vector {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function unit(value: unknown, length: number): boolean {
  return (
    Array.isArray(value) &&
    value.length === length &&
    value.every(Number.isFinite) &&
    Math.abs(value.reduce<number>((sum, entry: number) => sum + entry * entry, 0) - 1) <= UNIT_ROUNDOFF
  );
}

function validHandling(handling: NativeStaticImpactHandling): boolean {
  return (
    vector(handling.centerOfMass) &&
    Number.isFinite(handling.mass) &&
    handling.mass > 0 &&
    Number.isFinite(handling.turnMass) &&
    handling.turnMass > 0 &&
    Number.isFinite(handling.collisionDamageMultiplier) &&
    handling.collisionDamageMultiplier >= 0
  );
}

function vector(value: unknown): value is Vector {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}
