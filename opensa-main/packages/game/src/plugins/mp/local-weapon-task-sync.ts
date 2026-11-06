import { encodeWeaponState } from './remote-weapon-task-state';

export interface LocalWeaponTaskInput {
  aiming: boolean;
  clip: number;
  enabled: boolean;
  /** Seated drive-by aim reports MODE_AIMWEAPON_FROMCAR (55); on foot keeps 53. */
  inVehicle?: boolean;
  reloading: boolean;
  weaponId: number;
}

export interface LocalWeaponTaskSyncState {
  camMode: number;
  zoomWeaponState: number;
}

/** Native eCamMode: FOLLOWPED=4, AIMWEAPON=53, AIMWEAPON_FROMCAR=55. AimSync's high bits describe ammo. */
export class LocalWeaponTaskSync {
  private active = false;
  private lastAtMs = -Infinity;
  private signature = '';

  /** Send reloads even without aim; send one explicit completion/release instead of leaving state3 latched. */
  update(input: LocalWeaponTaskInput, nowMs: number): LocalWeaponTaskSyncState | null {
    if (!Number.isFinite(nowMs)) return null;
    const active = input.enabled && input.weaponId > 0 && (input.aiming || input.reloading);
    const state = {
      camMode: active && input.aiming ? (input.inVehicle ? 55 : 53) : 4,
      zoomWeaponState: encodeWeaponState(input.clip, active && input.reloading),
    };
    const signature = `${input.weaponId}:${state.camMode}:${state.zoomWeaponState}`;
    const send = active ? !this.active || signature !== this.signature || nowMs - this.lastAtMs >= 30 : this.active;
    this.active = active;
    if (!send) return null;
    this.lastAtMs = nowMs;
    this.signature = signature;

    return state;
  }
}
