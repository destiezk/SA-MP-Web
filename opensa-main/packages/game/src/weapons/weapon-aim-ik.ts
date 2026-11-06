import { type Bone, type Object3D, Quaternion, Vector3 } from 'three';

/** CPedIK::ms_torsoInfo, installed SA 1.0 US executable at 0x8D22E4 (radians). */
export const WEAPON_AIM_LIMITS = Object.freeze({
  maxPitch: 1.0471975803375244,
  maxYaw: 0.8726646304130554,
  minPitch: -0.9599311351776123,
  minYaw: -0.8726646304130554,
});

export interface WeaponAimIKInput {
  /** Native UseGun::AimGun selects torso correction while ducking, including twin pistols. */
  crouching?: boolean;
  /** World coordinates, in the same scene as root.getWorldQuaternion(). */
  direction: Readonly<{ x: number; y: number; z: number }>;
  enabled: boolean;
  /** Native weapon.dat AIMWITHARM and TWIN_PISTOL select the chain; CANAIM is not an IK gate. */
  flags: number;
  mode?: 'aim' | 'fire' | 'idle' | 'missing' | 'reload';
}

export interface WeaponAimIKSnapshot {
  actualDirection: Direction | null;
  applied: boolean;
  branch: 'arm' | 'none' | 'torso';
  desiredDirection: Direction | null;
  leftApplied: boolean;
  limited: boolean;
  limitedDirection: Direction | null;
  pitch: number;
  yaw: number;
}
interface Arm {
  hand: Bone;
  upper: Bone;
}

interface Binding {
  base: Quaternion;
  bone: Bone;
}
type Direction = readonly [number, number, number];
const BARREL_AXIS = new Vector3(1, 0, 0);

/**
 * Bounded firearm aim correction after native upper-body sampling. Native UseGun::AimGun
 * (0x61ED10) selects arm IK for AIMWITHARM, and torso IK otherwise. Rotating the rifle's
 * common upper torso preserves its authored support-hand grip. The native model is attached
 * to the hand without rotation and its major forward axis is local +X. Exact mesh barrel
 * centerlines, including the minigun's tilted child geometry, remain model-specific.
 *
 * This preserves authored limb articulation rather than implementing GTA's complete CCD task
 * solver. The native torso envelope is also a conservative bound for the arm branch.
 * Call restore BEFORE the animation mixers, then apply AFTER their final pose. Dispose before
 * releasing/replacing the rig. Root, pelvis, legs, bone translations and scales stay untouched.
 */
export class WeaponAimIK {
  private readonly actual = new Vector3();
  private readonly bindings: Binding[] = [];
  private readonly boneRotation = new Quaternion();
  private current = emptySnapshot();
  private readonly delta = new Quaternion();
  private readonly desired = new Vector3();
  private readonly handRotation = new Quaternion();
  private readonly left: Arm | null;
  private readonly local = new Vector3();
  private readonly parentRotation = new Quaternion();
  private readonly right: Arm | null;
  private readonly rootRotation = new Quaternion();
  private readonly target = new Vector3();
  private readonly torso: Bone | null;

  constructor(
    private readonly root: Object3D,
    bones: ReadonlyMap<string, Bone>,
  ) {
    const resolve = boneResolver(root, bones);
    this.right = arm(resolve(22, 'rupperarm'), resolve(23, 'rforearm'), resolve(24, 'rhand'));
    this.left = arm(resolve(32, 'lupperarm'), resolve(33, 'lforearm'), resolve(34, 'lhand'));
    this.torso = resolve(3, 'spine1');
  }

  apply(input: null | WeaponAimIKInput): WeaponAimIKSnapshot {
    this.restore();
    this.current = emptySnapshot();
    if (!input?.enabled || !Number.isInteger(input.flags) || input.flags < 0 || input.flags > 0xffffffff)
      return this.snapshot();
    if (input.mode && input.mode !== 'aim' && input.mode !== 'fire') return this.snapshot();
    this.desired.set(input.direction.x, input.direction.y, input.direction.z);
    if (![this.desired.x, this.desired.y, this.desired.z].every(Number.isFinite)) return this.snapshot();
    if (this.desired.lengthSq() < 1e-12 || !this.right) return this.snapshot();
    const branch = !input.crouching && (input.flags & 2) !== 0 ? 'arm' : 'torso';
    const pivot = branch === 'arm' ? this.right.upper : this.torso;
    if (!pivot || !isDescendant(this.right.hand, pivot)) return this.snapshot();

    this.root.updateWorldMatrix(true, true);
    this.root.getWorldQuaternion(this.rootRotation);
    this.desired.normalize();
    this.local.copy(this.desired).applyQuaternion(this.rootRotation.clone().invert());
    const yaw = Math.atan2(-this.local.x, this.local.y);
    const pitch = Math.atan2(this.local.z, Math.hypot(this.local.x, this.local.y));
    const limitedYaw = clamp(yaw, WEAPON_AIM_LIMITS.minYaw, WEAPON_AIM_LIMITS.maxYaw);
    const limitedPitch = clamp(pitch, WEAPON_AIM_LIMITS.minPitch, WEAPON_AIM_LIMITS.maxPitch);
    this.target
      .set(
        -Math.sin(limitedYaw) * Math.cos(limitedPitch),
        Math.cos(limitedYaw) * Math.cos(limitedPitch),
        Math.sin(limitedPitch),
      )
      .applyQuaternion(this.rootRotation);
    this.point(pivot, this.right.hand);
    let leftApplied = false;
    if (branch === 'arm' && (input.flags & 0x800) !== 0 && this.left) {
      this.point(this.left.upper, this.left.hand);
      leftApplied = true;
    }
    this.root.updateWorldMatrix(true, true);
    this.right.hand.getWorldQuaternion(this.handRotation);
    this.actual.copy(BARREL_AXIS).applyQuaternion(this.handRotation).normalize();
    this.current = {
      actualDirection: this.actual.toArray(),
      applied: true,
      branch,
      desiredDirection: this.desired.toArray(),
      leftApplied,
      limited: Math.abs(yaw - limitedYaw) > 1e-7 || Math.abs(pitch - limitedPitch) > 1e-7,
      limitedDirection: this.target.toArray(),
      pitch: limitedPitch,
      yaw: limitedYaw,
    };

    return this.snapshot();
  }

  dispose(): void {
    this.restore();
    this.current = emptySnapshot();
  }

  restore(): void {
    for (const { base, bone } of this.bindings) bone.quaternion.copy(base);
    this.bindings.length = 0;
  }

  snapshot(): WeaponAimIKSnapshot {
    return {
      ...this.current,
      actualDirection: this.current.actualDirection ? [...this.current.actualDirection] : null,
      desiredDirection: this.current.desiredDirection ? [...this.current.desiredDirection] : null,
      limitedDirection: this.current.limitedDirection ? [...this.current.limitedDirection] : null,
    };
  }

  private point(pivot: Bone, hand: Bone): void {
    this.bindings.push({ base: pivot.quaternion.clone(), bone: pivot });
    hand.getWorldQuaternion(this.handRotation);
    this.actual.copy(BARREL_AXIS).applyQuaternion(this.handRotation).normalize();
    this.delta.setFromUnitVectors(this.actual, this.target);
    pivot.getWorldQuaternion(this.boneRotation);
    if (pivot.parent) pivot.parent.getWorldQuaternion(this.parentRotation);
    else this.parentRotation.identity();
    pivot.quaternion.copy(this.parentRotation.invert().multiply(this.delta).multiply(this.boneRotation)).normalize();
    pivot.updateWorldMatrix(false, true);
  }
}

function arm(upper: Bone | null, fore: Bone | null, hand: Bone | null): Arm | null {
  return upper && fore && hand && isDescendant(fore, upper) && isDescendant(hand, fore) ? { hand, upper } : null;
}

function boneResolver(root: Object3D, bones: ReadonlyMap<string, Bone>): (id: number, name: string) => Bone | null {
  const byId = new Map<number, Bone>();
  const byName = new Map<string, Bone>();
  for (const bone of bones.values()) {
    if (!isDescendant(bone, root)) continue;
    if (typeof bone.userData.hanimId === 'number') byId.set(bone.userData.hanimId, bone);
    byName.set(
      bone.name
        .toLowerCase()
        .replace(/^bip01\s*/, '')
        .replace(/\s+/g, ''),
      bone,
    );
  }

  return (id, name) => byId.get(id) ?? byName.get(name) ?? null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function emptySnapshot(): WeaponAimIKSnapshot {
  return {
    actualDirection: null,
    applied: false,
    branch: 'none',
    desiredDirection: null,
    leftApplied: false,
    limited: false,
    limitedDirection: null,
    pitch: 0,
    yaw: 0,
  };
}

function isDescendant(child: Object3D, ancestor: Object3D): boolean {
  for (let node: null | Object3D = child; node; node = node.parent) if (node === ancestor) return true;

  return false;
}
