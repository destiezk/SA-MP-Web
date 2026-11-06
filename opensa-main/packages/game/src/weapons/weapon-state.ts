import type { WeaponInfo } from './weapon-info';

import { weaponNeedsNoAmmo } from './non-firearm-weapons';

/** +1 = native RIGHT (E / next), -1 = native LEFT (Q / previous). */
export type CycleDirection = -1 | 1;

/** Highest weapon.dat slot the native cycle walks (13 slots, 0 = fists). */
const LAST_SLOT = 12;
/** weapon.dat slot of the gifts (dildos, vibrators, flowers, cane): `CPed::GiveWeapon` gives them no repeat ammo. */
const GIFT_SLOT = 10;

/** Why a fire request was refused (tests + HUD can branch on it). */
export type FireResult = 'clipEmpty' | 'fired' | 'rateLimited' | 'reloading';

/**
 * AREA_EFFECT cadence. Native `CWeapon::Fire` (arm 0x742757) clears `delayNextShot` after `FireAreaEffect`, so the
 * weapon timer is set to "now" (0x7429E9) and no anim-loop delay applies; the per-frame call rate of the use-gun task
 * is not in the pinned bytes. [JUDGEMENT] one shot per 1/30 s tick (the stock SA frame cap), so a 144 Hz browser does
 * not drain the can 5x faster than the original.
 */
export const AREA_EFFECT_SHOT_INTERVAL_MS = 1000 / 30;

/**
 * Spaces shots to the weapon's fire delay (ms). Mirrors the game's `m_TimeForNextShotMs`:
 * a shot locks the limiter until `now + delay`; `reloadMs`-long reloads unlock it early only
 * via {@link reset} (the reload itself outlasts the delay anyway).
 */
export class FireRateLimiter {
  private nextShotMs = Number.NEGATIVE_INFINITY;

  constructor(private delayMs: number) {}

  /** Whether a shot may go at `nowMs`. Does not consume — {@link fire} does. */
  canFire(nowMs: number): boolean {
    return nowMs >= this.nextShotMs;
  }

  /** Consume the next shot slot (locks again for the delay). */
  fire(nowMs: number): void {
    this.nextShotMs = nowMs + this.delayMs;
  }

  lockUntil(deadlineMs: number): void {
    this.nextShotMs = Math.max(this.nextShotMs, deadlineMs);
  }

  /** Clear the lock (weapon switch). */
  reset(): void {
    this.nextShotMs = Number.NEGATIVE_INFINITY;
  }

  setDelay(delayMs: number): void {
    this.delayMs = delayMs;
  }
}

/**
 * One weapon's ammo + reload state machine (clip semantics): firing spends the clip, `R` (or an
 * last clip shot with reserve left) starts a reload that transfers reserve → clip after
 * the weapon's reload duration. Times are caller-supplied ms so tests are deterministic.
 */
export class WeaponSlotState {
  get clip(): number {
    return this.clipCount;
  }
  get info(): WeaponInfo {
    return this.profile;
  }
  get reserve(): number {
    return this.reserveCount;
  }
  private activeReloadDurationMs = 0;
  private clipCount: number;
  private lastShotDeadlineMs = Number.NEGATIVE_INFINITY;
  private readonly limiter: FireRateLimiter;
  private profile: WeaponInfo;
  private reloadEndsMs: null | number = null;

  private reloadStartedMs: null | number = null;

  private reserveCount: number;

  constructor(info: WeaponInfo) {
    this.profile = info;
    this.clipCount = 0;
    this.reserveCount = 0;
    this.limiter = new FireRateLimiter(shotDelayMs(info));
  }

  /** Try to fire at `nowMs`; on success spends one clip round. */
  fire(nowMs: number): FireResult {
    this.update(nowMs);
    if (this.isReloading(nowMs)) {
      return 'reloading';
    }
    if (!this.limiter.canFire(nowMs)) {
      return 'rateLimited';
    }
    if (this.clipCount <= 0) {
      if (this.reserveCount > 0) {
        this.startReload(nowMs); // SA auto-reloads on an empty trigger pull
      }

      return 'clipEmpty';
    }
    this.clipCount -= 1;
    this.lastShotDeadlineMs = nowMs + shotDelayMs(this.info);
    if (this.clipCount === 0 && this.reserveCount > 0) {
      // CWeapon::Fire enters RELOADING on the final shot, without another trigger pull.
      this.startReload(nowMs);
    } else {
      this.limiter.fire(nowMs);
    }

    return 'fired';
  }

  /**
   * Add `rounds` to the reserve and top the clip up to capacity (like picking the weapon up with
   * ammo: total ammo is one pool, the clip fills from it). First grant also loads the weapon.
   */
  grant(rounds: number): void {
    this.reserveCount += Math.max(0, Math.round(rounds));
    this.fillClip();
    // CPed::GiveWeapon reloads a repeated grant and returns the weapon to READY.
    this.reloadEndsMs = null;
    this.reloadStartedMs = null;
    this.limiter.lockUntil(this.lastShotDeadlineMs);
  }

  /** Whether a reload is in flight at `nowMs` ({@link update} completes it). */
  isReloading(nowMs: number): boolean {
    return this.reloadEndsMs !== null && nowMs < this.reloadEndsMs;
  }

  reloadState(
    nowMs: number,
  ): null | { durationMs: number; endsAtMs: number; remainingMs: number; startedAtMs: number } {
    return this.isReloading(nowMs) && this.reloadEndsMs !== null && this.reloadStartedMs !== null
      ? {
          durationMs: this.activeReloadDurationMs,
          endsAtMs: this.reloadEndsMs,
          remainingMs: Math.max(0, this.reloadEndsMs - nowMs),
          startedAtMs: this.reloadStartedMs,
        }
      : null;
  }

  /**
   * Set the TOTAL ammo (SA-MP SetPlayerAmmo semantics — the server's single count): fills
   * the clip first, the rest is reserve; any reload in flight is cancelled.
   */
  setAmmo(total: number): void {
    const rounds = Math.max(0, Math.trunc(total));
    this.clipCount = Math.min(rounds, this.info.clip);
    this.reserveCount = rounds - this.clipCount;
    this.reloadEndsMs = null;
    this.reloadStartedMs = null;
  }

  /** Change only the data profile: never refill a larger clip or restart a committed reload/cooldown. */
  setInfo(info: WeaponInfo, nowMs: number): void {
    this.update(nowMs);
    const overflow = Math.max(0, this.clipCount - info.clip);
    this.clipCount -= overflow;
    this.reserveCount += overflow;
    this.profile = info;
    this.limiter.setDelay(shotDelayMs(info));
  }

  /** Begin a reload (no-op while reloading, full, or dry). */
  startReload(nowMs: number): boolean {
    this.update(nowMs);
    if (this.isReloading(nowMs) || this.clipCount >= this.info.clip || this.reserveCount <= 0) {
      return false;
    }
    this.reloadEndsMs = nowMs + this.info.reloadMs;
    this.reloadStartedMs = nowMs;
    this.activeReloadDurationMs = this.info.reloadMs;
    this.limiter.reset();

    return true;
  }

  /** Complete any due reload; call once per frame. */
  update(nowMs: number): void {
    if (this.reloadEndsMs !== null && nowMs >= this.reloadEndsMs) {
      this.reloadEndsMs = null;
      this.reloadStartedMs = null;
      this.fillClip();
    }
  }

  /** Move reserve rounds into the clip until it is full (or the reserve runs dry). */
  private fillClip(): void {
    const wanted = this.info.clip - this.clipCount;
    if (wanted <= 0 || this.reserveCount <= 0) {
      return;
    }
    const taken = Math.min(wanted, this.reserveCount);
    this.clipCount += taken;
    this.reserveCount -= taken;
  }
}

/** The equipped set (one weapon per weapon.dat slot) + the current one; the cycle follows slot order. */
export class WeaponInventory {
  get current(): null | WeaponSlotState {
    return this.currentName === null ? null : (this.slots.get(this.currentName) ?? null);
  }
  /** Granted names in grant order (read-only snapshot; the cycle itself walks slot order). */
  get names(): readonly string[] {
    return [...this.slots.keys()];
  }

  private currentName: null | string = null;
  /** The current weapon was chosen by a grant (nothing was selected), not by select/cycle/RPC 67. */
  private grantSelected = false;

  private readonly slots = new Map<string, WeaponSlotState>();

  /** Drop every weapon (SA-MP ResetPlayerWeapons) — nothing stays selected. */
  clear(): void {
    this.slots.clear();
    this.currentName = null;
    this.grantSelected = false;
  }

  /**
   * Native weapon cycle (CPlayerPed::ProcessWeaponSwitch 0x60D850): select {@link cycleTarget} and
   * return the newly current slot (null = fists / nothing granted).
   */
  cycle(direction: CycleDirection): null | WeaponSlotState {
    const target = this.cycleTarget(direction);
    if (target === null) {
      this.deselect();
    } else {
      this.select(target);
    }

    return this.current;
  }

  /**
   * Where the native cycle lands, without selecting it (null = fists). Slots are walked in weapon.dat slot
   * order from the active slot (fists = 0), never grant order; slots with no weapon or no ammo are skipped.
   * RIGHT (+1) scans active+1..12 and wraps to fists; LEFT (-1) scans active-1..1 (fists start at 12) and
   * lands on fists when nothing usable is left. Usable = has ammo, or one of the always-usable melee types
   * (CWeapon::HasWeaponAmmoToBeUsed); a granted slot-0 weapon (brass knuckles) is the stop instead of fists.
   */
  cycleTarget(direction: CycleDirection): null | string {
    const active = this.current?.info.slot ?? 0;
    const bySlot = new Map<number, string>();
    for (const [name, state] of this.slots) {
      if (weaponNeedsNoAmmo(name) || state.clip + state.reserve > 0) {
        bySlot.set(state.info.slot, name);
      }
    }
    const first = direction === 1 ? active + 1 : active === 0 ? LAST_SLOT : active - 1;
    for (let slot = first; slot >= 1 && slot <= LAST_SLOT; slot += direction) {
      const name = bySlot.get(slot);
      if (name !== undefined) {
        return name;
      }
    }

    // Slot 0 is the unconditional stop: whatever m_aWeapons[0] holds (brass knuckles when granted, else fists).
    return this.weaponInSlotZero();
  }

  /** Holster: nothing selected (SA-MP SetPlayerArmedWeapon 0 = fists); the grants stay. */
  deselect(): void {
    this.currentName = null;
    this.grantSelected = false;
  }

  /** Remove one grant, preserving all unrelated slots. */
  remove(name: string): boolean {
    if (!this.slots.delete(name)) return false;
    if (this.currentName === name) this.deselect();

    return true;
  }

  /** Native GiveWeapon: one weapon per weapon.dat slot; repeat grants top up. */
  grant(info: WeaponInfo, rounds: number, nowMs = 0): WeaponSlotState {
    let slot = this.slots.get(info.name);
    if (slot === undefined) {
      // CPed::GiveWeapon (0x5E6080): shotgun/SMG/rifle replacement retains
      // total ammunition; pistols and the remaining slots do not share it.
      let carriedAmmo = 0;
      for (const [name, previous] of this.slots) {
        if (previous.info.slot !== info.slot) {
          continue;
        }
        if (info.slot === 3 || info.slot === 4 || info.slot === 5) {
          carriedAmmo += previous.clip + previous.reserve;
        }
        this.slots.delete(name);
        if (this.currentName === name) {
          this.currentName = info.name;
        }
      }
      slot = new WeaponSlotState(info);
      slot.grant(carriedAmmo);
      this.slots.set(info.name, slot);
    } else {
      slot.setInfo(info, nowMs);
      if (info.slot === GIFT_SLOT) {
        return slot; // CPed::GiveWeapon: a repeated gift grant returns before touching ammo
      }
    }
    slot.grant(rounds);
    if (this.currentName === null) {
      this.currentName = info.name;
      this.grantSelected = true;
    } else if (this.grantSelected && info.fireType === 'INSTANT_HIT' && this.current?.info.fireType !== 'INSTANT_HIT') {
      // Judgement (real SA-MP behaviour U): a gun granted while only a grant-selected non-firearm is out takes
      // over, so a leading melee/utility grant never leaves a following firearm unarmed (the pre-2026-10-23 result).
      this.currentName = info.name;
    }

    return slot;
  }

  /**
   * Select an already-granted weapon by name (the Q cycle's programmatic twin —
   * spawning with class weapons equips the first one, like vanilla). False when
   * the name is not in the cycle; the current selection then stays untouched.
   */
  select(name: string): boolean {
    if (!this.slots.has(name)) {
      return false;
    }
    this.currentName = name;
    this.grantSelected = false;

    return true;
  }

  /** The granted slot by name (null when not granted). */
  slotOf(name: string): null | WeaponSlotState {
    return this.slots.get(name) ?? null;
  }

  /** The weapon granted in weapon.dat slot 0 (brass knuckles), or null while that slot holds plain fists. */
  private weaponInSlotZero(): null | string {
    for (const [name, state] of this.slots) {
      if (state.info.slot === 0) return name;
    }

    return null;
  }
}

/** Minimum ms between accepted shots of a weapon row (`AREA_EFFECT` ignores the anim loop). */
function shotDelayMs(info: WeaponInfo): number {
  return info.fireType === 'AREA_EFFECT' ? AREA_EFFECT_SHOT_INTERVAL_MS : info.fireDelayMs;
}
