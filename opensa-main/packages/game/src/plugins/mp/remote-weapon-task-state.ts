import type { WeaponInfo } from '../../weapons/weapon-info';

import { isPassengerDriveByWeapon } from '../../weapons/passenger-combat';

export interface RemoteWeaponTaskSnapshot {
  crouching: boolean;
  reloadDurationMs: number;
  reloading: boolean;
  reloadRemainingMs: number;
  weaponState: null | SyncedWeaponState;
}

/** open.mp PlayerAimSync::ZoomWepState, Shared/NetCode/core.hpp: CamZoom:6, WeaponState:2. */
export type SyncedWeaponState = 0 | 1 | 2 | 3;

/** Received state only. A repeated reload packet never restarts or extends the first received deadline. */
export class RemoteWeaponTaskState {
  private crouching = false;
  private onFoot = false;
  private passengerIdentity: null | string = null;
  private reloadDurationMs: null | number = null;
  private reloadStartedAtMs: null | number = null;
  private weaponId = 0;
  private weaponState: null | SyncedWeaponState = null;

  receiveAim(zoomWeaponState: number, nowMs: number): void {
    if ((!this.onFoot && this.passengerIdentity === null) || !Number.isFinite(nowMs)) return;
    const next = decodeWeaponState(zoomWeaponState);
    if (next === 3 && this.weaponState !== 3 && this.weaponId !== 0) {
      this.reloadStartedAtMs = nowMs;
      this.reloadDurationMs = null;
    } else if (next !== 3) {
      this.clearReload();
    }
    this.weaponState = next;
  }

  receiveFoot(weaponId: number, specialAction: number, dead: boolean): void {
    if (dead) {
      this.suspend();

      return;
    }
    if (this.weaponId !== weaponId || this.passengerIdentity !== null) {
      this.clearReload();
      this.weaponState = null;
    }
    this.passengerIdentity = null;
    this.onFoot = true;
    this.weaponId = weaponId;
    this.crouching = specialAction === 1;
  }

  /** Received 211 context, never local authority. Identity includes vehicle generation and seat. */
  receivePassenger(weaponId: number, driveBy: boolean, dead: boolean, identity: string): void {
    if (dead || !driveBy || !isPassengerDriveByWeapon(weaponId) || identity.length === 0) {
      this.suspend();

      return;
    }
    if (this.onFoot || this.passengerIdentity !== identity || this.weaponId !== weaponId) {
      this.clearReload();
      this.weaponState = null;
    }
    this.onFoot = false;
    this.crouching = false;
    this.passengerIdentity = identity;
    this.weaponId = weaponId;
  }

  snapshot(nowMs: number, profile: null | WeaponInfo): RemoteWeaponTaskSnapshot {
    const validProfile = profile !== null && Number.isFinite(profile.reloadMs) && profile.reloadMs > 0;
    if (this.reloadStartedAtMs !== null && this.reloadDurationMs === null && validProfile) {
      this.reloadDurationMs = profile.reloadMs;
    }
    const duration = this.reloadDurationMs ?? 0;
    const remaining = this.reloadStartedAtMs === null ? 0 : this.reloadStartedAtMs + duration - nowMs;
    const reloading =
      (this.onFoot || this.passengerIdentity !== null) &&
      this.weaponState === 3 &&
      this.reloadStartedAtMs !== null &&
      Number.isFinite(nowMs) &&
      nowMs >= this.reloadStartedAtMs &&
      validProfile &&
      remaining > 0;

    return {
      crouching: this.onFoot && this.crouching,
      reloadDurationMs: reloading ? duration : 0,
      reloading,
      reloadRemainingMs: reloading ? remaining : 0,
      weaponState: this.weaponState,
    };
  }

  /** Death, seat/vehicle entry and stream/disconnect disposal invalidate outstanding received tasks. */
  suspend(): void {
    this.onFoot = false;
    this.passengerIdentity = null;
    this.crouching = false;
    this.weaponId = 0;
    this.weaponState = null;
    this.clearReload();
  }

  private clearReload(): void {
    this.reloadStartedAtMs = null;
    this.reloadDurationMs = null;
  }
}

/** Native values: no bullets=0, last bullet=1, more bullets=2, reloading=3. */
export function decodeWeaponState(zoomWeaponState: number): SyncedWeaponState {
  return ((zoomWeaponState >>> 6) & 3) as SyncedWeaponState;
}

/** Preserve the six camera-zoom bits; weapon state describes ammunition, not whether aim is held. */
export function encodeWeaponState(clip: number, reloading: boolean, zoom = 0): number {
  const state: SyncedWeaponState = reloading ? 3 : clip > 1 ? 2 : clip === 1 ? 1 : 0;

  return (state << 6) | (zoom & 0x3f);
}

/** eCamMode.h weapon camera modes; FOLLOWPED (4) explicitly releases aim without ending reload. */
export function isWeaponAimCameraMode(mode: number): boolean {
  return [5, 7, 8, 34, 39, 40, 41, 42, 45, 51, 52, 53, 55, 65].includes(mode);
}
