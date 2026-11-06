import type { Vec3 } from '../interfaces/world-adapter.interface';

export type ShotgunPelletInput = Readonly<{
  accuracy: number;
  /** Unit outward normal from the coarse entity collision. */
  normal: Vec3;
  origin: Vec3;
  /** Required for near-vertical shots fired by a ped. */
  ownerForward?: Vec3;
  point: Vec3;
  /** Native rand()/32767 includes both endpoints. Called angle first, radius second. */
  random: () => number;
  weapon: string;
}>;

export type ShotgunPelletLine = Readonly<{ from: Vec3; to: Vec3 }>;

export type ShotgunPelletPattern = Readonly<{
  depth: number;
  lines: readonly ShotgunPelletLine[];
  spreadRate: number;
}>;

const PELLET_COUNTS: ReadonlyMap<string, number> = new Map([
  ['SAWNOFF', 15],
  ['SHOTGUN', 15],
  ['SPAS12', 8],
]);

/** Executable pellet count per weapon.dat name (0x8D6120/0x8D6124); null for non-shotguns. */
export function shotgunPelletCount(weapon: string): null | number {
  return PELLET_COUNTS.get(weapon) ?? null;
}

/**
 * Entity-target branch of SA 1.0 US CWeapon::SetUpPelletCol (0x73C710), after coarse LOS.
 * These are parallel collision segments around that hit, not muzzle rays or network packets.
 * Executable data at 0x8D6124 gives SPAS eight pellets; the unused reversed-source constant
 * says four. Likewise 0x73C835–0x73C8B7 samples radius in [0.2*depth, depth].
 * Building-normal alignment and selection of the coarse collision are outside this helper.
 */
export function createShotgunPelletPattern(input: ShotgunPelletInput): null | ShotgunPelletPattern {
  const count = PELLET_COUNTS.get(input.weapon);
  if (
    count === undefined ||
    !Number.isFinite(input.accuracy) ||
    input.accuracy <= 0 ||
    !finite(input.origin) ||
    !finite(input.point) ||
    !finite(input.normal) ||
    Math.abs(length(input.normal) - 1) > 0.0001
  )
    return null;

  const delta = subtract(input.point, input.origin);
  const distance = length(delta);
  const spreadRate = 0.05 / input.accuracy;
  const depth = distance * spreadRate * 1.3;
  if (distance <= 0 || !Number.isFinite(depth) || depth <= 0) return null;
  const forward = scale(delta, 1 / distance);
  const axis: undefined | Vec3 = Math.abs(forward[2]) <= 0.9 ? [0, 0, 1] : input.ownerForward;
  if (axis === undefined || !finite(axis)) return null;
  const rightRaw = cross(axis, forward);
  const rightLength = length(rightRaw);
  if (!Number.isFinite(rightLength) || rightLength <= 0) return null;
  const right = scale(rightRaw, 1 / rightLength);
  const up = cross(right, forward);
  const center = subtract(input.point, scale(forward, dot(input.normal, forward) * depth));
  const lines: ShotgunPelletLine[] = [line(center, forward, depth)];
  for (let index = 1; index < count; index++) {
    const angleSample = input.random();
    const radiusSample = input.random();
    if (!sampleInRange(angleSample) || !sampleInRange(radiusSample)) return null;
    const angle = angleSample * Math.PI * 2 - Math.PI;
    const radius = depth * (0.2 + radiusSample * 0.8);
    const offset = add(scale(right, Math.cos(angle) * radius), scale(up, Math.sin(angle) * radius));
    lines.push(line(add(center, offset), forward, depth * 2));
  }
  if (lines.some((pellet) => !finite(pellet.from) || !finite(pellet.to))) return null;

  return { depth, lines, spreadRate };
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function finite(vector: Vec3): boolean {
  return vector.every(Number.isFinite);
}

function length(vector: Vec3): number {
  return Math.hypot(...vector);
}

function line(center: Vec3, forward: Vec3, halfLength: number): ShotgunPelletLine {
  const offset = scale(forward, halfLength);

  return { from: subtract(center, offset), to: add(center, offset) };
}

function sampleInRange(sample: number): boolean {
  return Number.isFinite(sample) && sample >= 0 && sample <= 1;
}

function scale(vector: Vec3, scalar: number): Vec3 {
  return [vector[0] * scalar, vector[1] * scalar, vector[2] * scalar];
}

function subtract(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
