import { type Bone, type Matrix4, type Object3D, SkinnedMesh, Vector3 } from 'three';

import type { Vec3 } from '../../interfaces/world-adapter.interface';
import type { SampBodyPart, WeaponTargetRayHit } from '../../weapons/hit-events';

export type { SampBodyPart } from '../../weapons/hit-events';

export const PED_BODY_PART = {
  Groin: 4,
  Head: 9,
  LeftArm: 5,
  LeftLeg: 7,
  RightArm: 6,
  RightLeg: 8,
  Torso: 3,
} as const;

export interface PedHitRay extends WeaponTargetRayHit {
  readonly bodypart: SampBodyPart;
  /** Unit outward sphere normal at the entry point (the coarse collision normal native
   * shotgun pellet setup consumes). */
  readonly normal: Vec3;
}

export interface PedHitZone {
  readonly bodypart: SampBodyPart;
  readonly boneId: number;
  /** Immutable native GTA Z-up world center, already including the authored local bone offset. */
  readonly center: readonly [number, number, number];
  readonly radius: number;
}

/** CPedModelInfo::m_pColNodeInfos, GTA SA 1.0 US VA 0x8A6308, twelve 28-byte tPedColNodeInfo rows.
 * PedModelInfo.cpp AnimatePedColModelSkinnedWorld transforms these offsets through current HAnim bones.
 * Radii/offsets were read from the supplied executable; they are not fitted to rendered AABBs.
 */
export const PED_HIT_PROFILE = Object.freeze(
  [
    { bodypart: 9, boneId: 5, offset: 0.05, radius: 0.15 },
    { bodypart: 3, boneId: 3, offset: 0.2, radius: 0.2 },
    { bodypart: 3, boneId: 3, offset: 0, radius: 0.2 },
    { bodypart: 4, boneId: 2, offset: -0.1, radius: 0.2 },
    { bodypart: 5, boneId: 32, offset: 0.06, radius: 0.14 },
    { bodypart: 6, boneId: 22, offset: 0.06, radius: 0.14 },
    { bodypart: 5, boneId: 33, offset: 0.05, radius: 0.14 },
    { bodypart: 6, boneId: 23, offset: 0.05, radius: 0.14 },
    { bodypart: 7, boneId: 42, offset: -0.1, radius: 0.18 },
    { bodypart: 8, boneId: 52, offset: -0.1, radius: 0.18 },
    { bodypart: 7, boneId: 43, offset: -0.18, radius: 0.16 },
    { bodypart: 8, boneId: 53, offset: -0.18, radius: 0.16 },
  ].map((row) => Object.freeze({ ...row, bodypart: row.bodypart as SampBodyPart })),
);

/** Classifies an already resolved native hit point. Overlap uses nearest normalized sphere center;
 * use raycastPedHitZones when ray entry/occlusion matters. Tolerance is an explicit world-unit margin.
 */
export function classifyPedHitPoint(point: Readonly<Vec3>, zones: readonly PedHitZone[], tolerance = 0): null | SampBodyPart {
  if (!point.every(Number.isFinite) || !Number.isFinite(tolerance) || tolerance < 0) return null;
  let bodypart: null | SampBodyPart = null;
  let best = Infinity;
  for (const zone of zones) {
    if (!validZone(zone)) continue;
    const distance = Math.hypot(point[0] - zone.center[0], point[1] - zone.center[1], point[2] - zone.center[2]);
    const normalized = distance / zone.radius;
    if (distance <= zone.radius + tolerance && normalized < best) {
      best = normalized;
      bodypart = zone.bodypart;
    }
  }

  return bodypart;
}

/** Nearest native authored sphere intersection. Normalized direction and finite maximum distance. */
export function raycastPedHitZones(
  origin: Readonly<Vec3>,
  direction: Readonly<Vec3>,
  maxDistance: number,
  zones: readonly PedHitZone[],
): null | PedHitRay {
  if (
    !origin.every(Number.isFinite) ||
    !direction.every(Number.isFinite) ||
    !Number.isFinite(maxDistance) ||
    maxDistance < 0
  )
    return null;
  if (Math.abs(direction.reduce((sum, value) => sum + value * value, 0) - 1) > 1e-6) return null;
  let result: null | PedHitRay = null;
  for (const zone of zones) {
    if (!validZone(zone)) continue;
    const x = origin[0] - zone.center[0];
    const y = origin[1] - zone.center[1];
    const z = origin[2] - zone.center[2];
    const distanceSq = x * x + y * y + z * z - zone.radius * zone.radius;
    const projected = x * direction[0] + y * direction[1] + z * direction[2];
    const discriminant = projected * projected - distanceSq;
    if (distanceSq > 0 && discriminant < 0) continue;
    const toi = distanceSq <= 0 ? 0 : -projected - Math.sqrt(Math.max(0, discriminant));
    if (toi < 0 || toi > maxDistance || (result !== null && toi >= result.toi)) continue;
    const point: Vec3 = [origin[0] + direction[0] * toi, origin[1] + direction[1] * toi, origin[2] + direction[2] * toi];
    const outward: Vec3 = [point[0] - zone.center[0], point[1] - zone.center[1], point[2] - zone.center[2]];
    const outwardLength = Math.hypot(outward[0], outward[1], outward[2]);
    const normal: Vec3 =
      outwardLength <= 1e-6 ? [-direction[0], -direction[1], -direction[2]] : outward.map((v) => v / outwardLength) as Vec3;
    result = { bodypart: zone.bodypart, normal, point, toi };
  }

  return result;
}

/** Samples the actual rendered skeleton without advancing its animation. The supplied root lives in
 * Three scene-world space, like bone attachments. Convert scene (x,y,z) to GTA (x,-z,y) exactly once.
 * Unsupported/missing bones contribute no sphere; hidden or unskinned models contribute none.
 */
export function samplePedHitZones(root: null | Object3D): readonly PedHitZone[] {
  if (!root || !visibleUnder(root)) return Object.freeze([]);
  let bones: null | readonly Bone[] = null;
  root.traverse((node) => {
    if (bones === null && node instanceof SkinnedMesh) bones = (node as SkinnedMesh).skeleton?.bones ?? null;
  });
  if (bones === null) return Object.freeze([]);
  root.updateWorldMatrix(true, true);
  const byId = new Map<number, Bone>();
  for (const bone of bones as readonly Bone[]) {
    const id: unknown = bone.userData.hanimId;
    if (typeof id === 'number' && Number.isInteger(id) && visibleUnder(bone, root)) byId.set(id, bone);
  }
  const zones: PedHitZone[] = [];
  const center = new Vector3();
  for (const profile of PED_HIT_PROFILE) {
    const bone = byId.get(profile.boneId);
    if (!bone || !bone.matrixWorld.elements.every(Number.isFinite)) continue;
    const scale = enclosingScale(bone.matrixWorld);
    if (scale <= 0 || !Number.isFinite(scale)) continue;
    center.set(profile.offset, 0, 0).applyMatrix4(bone.matrixWorld);
    zones.push(
      Object.freeze({
        bodypart: profile.bodypart,
        boneId: profile.boneId,
        center: Object.freeze([center.x, -center.z, center.y] as const),
        radius: profile.radius * scale,
      }),
    );
  }

  return Object.freeze(zones);
}

/** Gershgorin bound on the largest eigenvalue of AᵀA. Exact for rigid/uniform-scale bone matrices,
 * conservative for nonuniform scale/shear, without inflating ordinary radius by sqrt(3).
 */
function enclosingScale(matrix: Matrix4): number {
  const e = matrix.elements;
  const columns = [
    [e[0], e[1], e[2]],
    [e[4], e[5], e[6]],
    [e[8], e[9], e[10]],
  ];

  return Math.sqrt(
    Math.max(
      ...columns.map((a) => columns.reduce((sum, b) => sum + Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]), 0)),
    ),
  );
}

function validZone(zone: PedHitZone): boolean {
  return zone.center.every(Number.isFinite) && Number.isFinite(zone.radius) && zone.radius > 0;
}

function visibleUnder(node: Object3D, root?: Object3D): boolean {
  for (let current: null | Object3D = node; current; current = current.parent) {
    if (!current.visible) return false;
    if (current === root) return true;
  }

  return root === undefined;
}
