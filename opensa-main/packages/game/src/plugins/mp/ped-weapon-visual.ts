import type { Vector3 } from 'three';

import { type AnimationClip, Bone, type Object3D } from 'three';

import type { Vec3 } from '../../interfaces/world-adapter.interface';
import type { DriveBySide } from '../../weapons/passenger-combat';
import type { WeaponInfo } from '../../weapons/weapon-info';

import { retargetClip } from '../../character/animation-controller';
import { type HeldWeaponModelLoader, HeldWeaponPresentation } from '../../weapons/held-weapon-presentation';
import { NON_FIREARM_WEAPONS } from '../../weapons/non-firearm-weapons';
import { isPassengerDriveByWeapon } from '../../weapons/passenger-combat';
import { WeaponAimIK } from '../../weapons/weapon-aim-ik';
import { WeaponAnimationPresentation, type WeaponAnimationSnapshot } from '../../weapons/weapon-animation';
import { weaponUpperBodyClip } from '../../weapons/weapon-animation-layer';
import { WeaponAnimationPose } from '../../weapons/weapon-animation-pose';

/** Supplied pinned SA image: GangDriveBy ProcessPed (0x62D3B0), floats at 0x8D2E7C/84/80.
 * These observed pose markers do not implement native emission scheduling or the aiming solver. */
const DRIVE_BY_READY_TIME = 0.26669999957084656;
const DRIVE_BY_FIRE_TIME = 0.30000001192092896;
const DRIVE_BY_REPEAT_TIME = 0.4332999885082245;

export interface PedWeaponVisualInput {
  aiming: boolean;
  crouching?: boolean;
  direction: Vector3;
  driveByIdentity?: string;
  driveBySide?: DriveBySide | null;
  driveBySinceMs?: number;
  lastShotMs: null | number;
  mode?: WeaponAnimationSnapshot['mode'];
  nowMs: number;
  profile: null | WeaponInfo;
  reloadDurationMs?: number;
  reloading?: boolean;
  reloadRemainingMs?: number;
  seatRole?: 'driver' | 'passenger' | null;
  shotSequence: number;
  visible: boolean;
  weaponId: number;
}

/** The same actual native skeleton supports local and received multiplayer weapon presentation. */
export class PedWeaponVisual {
  private readonly bones = new Map<string, Bone>();
  private driveByKey: null | string = null;
  private driveBySequence = 0;
  private driveByShotAt: null | number = null;
  private readonly held: HeldWeaponPresentation;
  private readonly ik: WeaponAimIK;
  private passengerDriveBy: null | { clip: string; side: DriveBySide; time: number } = null;
  private readonly partialClips = new Map<AnimationClip, AnimationClip>();
  private readonly presentation = new WeaponAnimationPresentation();
  private remotePose: null | WeaponAnimationPose = null;
  private weaponAnimation: null | WeaponAnimationSnapshot = null;

  constructor(
    readonly ped: Object3D,
    parent: Object3D,
    loader: HeldWeaponModelLoader,
    private readonly clips: ReadonlyMap<string, AnimationClip>,
  ) {
    ped.traverse((node) => {
      if (node instanceof Bone) this.bones.set(node.name, node as Bone);
    });
    this.held = new HeldWeaponPresentation(parent, loader);
    this.ik = new WeaponAimIK(ped, this.bones);
  }

  dispose(): void {
    this.restore();
    this.remotePose?.dispose();
    this.ik.dispose();
    this.held.dispose();
    this.passengerDriveBy = null;
  }

  /** Reverse the previous overlays before cached animation properties are evaluated. */
  restore(): void {
    this.ik.restore();
    this.remotePose?.restore();
  }

  muzzlePosition(): null | Vec3 {
    return this.held.muzzlePosition();
  }

  muzzlePose(): ReturnType<HeldWeaponPresentation['muzzlePose']> {
    return this.held.muzzlePose();
  }

  snapshot(): {
    aimIK: ReturnType<WeaponAimIK['snapshot']>;
    heldWeapon: ReturnType<HeldWeaponPresentation['snapshot']>;
    passengerDriveBy: null | { clip: string; side: DriveBySide; time: number };
    pedUuid: string;
    weaponAnimation: null | WeaponAnimationSnapshot;
  } {
    return {
      aimIK: this.ik.snapshot(),
      heldWeapon: this.held.snapshot(),
      passengerDriveBy: this.passengerDriveBy ? { ...this.passengerDriveBy } : null,
      pedUuid: this.ped.uuid,
      weaponAnimation: this.weaponAnimation,
    };
  }

  update(input: PedWeaponVisualInput, remote = false): void {
    const seated = input.seatRole !== undefined && input.seatRole !== null;
    const driveByClip = this.driveByClipOf(input);
    const visible = input.visible && (!seated || driveByClip !== null);
    this.passengerDriveBy = null;
    let mode = input.mode ?? 'idle';
    if (driveByClip !== null) {
      this.sampleDriveBy(input, driveByClip);
      mode = 'aim';
      this.weaponAnimation = null;
    } else {
      this.driveByKey = null;
      this.driveByShotAt = null;
    }
    if (driveByClip === null && remote && !seated) {
      const pose = this.presentation.update(
        {
          acceptedShotSequence: input.shotSequence,
          aiming: input.aiming,
          crouching: input.crouching ?? false,
          enabled: input.visible,
          info: input.profile,
          lastAcceptedShotMs: input.lastShotMs,
          nowMs: input.nowMs,
          reloadDurationMs: input.reloadDurationMs ?? 0,
          reloading: input.reloading ?? false,
          reloadRemainingMs: input.reloadRemainingMs ?? 0,
          weaponName: input.profile?.name ?? null,
        },
        (name) => this.clips.get(name)?.duration ?? 0,
      );
      this.weaponAnimation = pose;
      mode = pose.mode;
      if (pose.loaded && pose.clip) {
        const source = this.clips.get(pose.clip);
        if (source) {
          this.sampleUpperBody(source, pose.time);
        }
      }
    }
    this.ik.apply({
      crouching: input.crouching ?? false,
      direction: input.direction,
      // Gang-driveby authored side associations own the arms; standing IK clamps to a different envelope.
      enabled:
        driveByClip === null &&
        visible &&
        (input.aiming || mode === 'fire') &&
        weaponUsesAimIK(input.profile, input.weaponId),
      flags: input.profile?.flags ?? 0,
      mode,
    });
    this.held.update({ ped: this.ped, profile: input.profile, visible, weaponId: input.weaponId });
  }

  private driveByClipOf(input: PedWeaponVisualInput): AnimationClip | null {
    return input.seatRole === 'passenger' &&
      input.driveBySide &&
      input.driveByIdentity &&
      Number.isFinite(input.driveBySinceMs) &&
      Number.isFinite(input.nowMs) &&
      input.visible &&
      isPassengerDriveByWeapon(input.weaponId) &&
      input.profile?.name &&
      isPassengerDriveByWeapon(input.profile.name)
      ? passengerDriveByClip(input.driveBySide, this.clips)
      : null;
  }

  private sampleDriveBy(input: PedWeaponVisualInput, driveByClip: AnimationClip): void {
    const key = `${input.driveByIdentity}:${input.driveBySinceMs}:${input.weaponId}:${input.driveBySide}`;
    if (key !== this.driveByKey || input.shotSequence !== this.driveBySequence) {
      this.driveByShotAt =
        input.lastShotMs !== null &&
        Number.isFinite(input.lastShotMs) &&
        input.lastShotMs >= input.driveBySinceMs! &&
        input.lastShotMs <= input.nowMs &&
        input.shotSequence > 0
          ? input.lastShotMs
          : null;
    }
    this.driveByKey = key;
    this.driveBySequence = input.shotSequence;
    const elapsed = this.driveByShotAt === null ? -1 : (input.nowMs - this.driveByShotAt) / 1000;
    const time =
      elapsed >= 0 && elapsed < DRIVE_BY_REPEAT_TIME - DRIVE_BY_FIRE_TIME
        ? DRIVE_BY_FIRE_TIME + elapsed
        : DRIVE_BY_READY_TIME;
    this.sampleUpperBody(driveByClip, time);
    this.passengerDriveBy = { clip: driveByClip.name, side: input.driveBySide!, time };
  }

  private sampleUpperBody(source: AnimationClip, time: number): void {
    let partial = this.partialClips.get(source);
    if (!partial) {
      partial = weaponUpperBodyClip(retargetClip(source, this.bones), this.bones);
      this.partialClips.set(source, partial);
    }
    this.remotePose ??= new WeaponAnimationPose(this.bones);
    this.remotePose.sample(partial, time);
  }
}

/** Native DRIVEBYS association group 72, clips 231/235. Base rig retains car_sitp. */
export function passengerDriveByClip(
  side: DriveBySide,
  clips: ReadonlyMap<string, AnimationClip>,
): AnimationClip | null {
  const clip = clips.get(side === 'left' ? 'gang_drivebylhs' : 'gang_drivebyrhs');

  return clip && Number.isFinite(clip.duration) && clip.duration >= DRIVE_BY_REPEAT_TIME ? clip : null;
}

/**
 * Native aim IK is CTaskSimpleUseGun::AimGun (0x61ED10); its only caller, ProcessPed (0x62A380), ends the task at
 * once for fire type MELEE or the weapon.dat THROW flag, and ProcessPlayerWeapon (0x6859A0) never starts it for
 * USE or (unlocked) PROJECTILE. The native task also exists for AREA_EFFECT, CAMERA and the rocket launchers, but
 * the client has no aim pose for those yet and a torso-only twist would contort them, so only INSTANT_HIT drives it.
 * A received non-firearm has no profile: its SA-MP id decides, and fists (0) never aim.
 */
export function weaponUsesAimIK(profile: null | WeaponInfo, weaponId: number): boolean {
  if (profile !== null) return profile.fireType === 'INSTANT_HIT';

  return weaponId !== 0 && !NON_FIREARM_WEAPONS.some((weapon) => weapon.id === weaponId);
}
