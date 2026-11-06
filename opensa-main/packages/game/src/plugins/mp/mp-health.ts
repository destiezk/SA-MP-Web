import { lookupWeapon, type WeaponIndex } from '../../weapons/weapon-info';
import { SAMP_WEAPON_BY_ID } from './class-weapons';

/**
 * Preserve the existing body-damage scale while deriving gun identity from the
 * same native weapon.dat tokens used by grants and outgoing synchronization.
 */
const SAMP_DAMAGE_SCALE = 0.33;

/**
 * Local player health for multiplayer (SA-MP lag compensation: the VICTIM
 * decides). Incoming bullet relays that target us apply their weapon's
 * damage; current absolute health/armour is pushed to the session (whose foot sync
 * carries it and whose RPC 53 reports the death), and reset on respawn.
 */
export class MpHealth {
  private currentArmour = 0;
  private currentHealth = 100;

  constructor(private readonly damageByWeaponId: Readonly<Record<number, number>>) {}

  /**
   * Returns combined armour and health loss. Native AccountForPedArmour (0x4AD550)
   * absorbs damage before health, with overflow; its only weapon bypasses are
   * drowning/fall (53/54). The installed executable never reads bodyPart here.
   * All supported gun zones therefore share armour protection, without multipliers.
   * `damage` optionally replaces the per-shot table value — shotgun aggregation
   * passes perPelletDamage × collidedPelletCount (native ×0.33 player factor applied).
   */
  applyHit(weaponId: number, bodypart = 3, damageOverride?: number): number {
    const damage = damageOverride ?? this.damageByWeaponId[weaponId] ?? 0;
    if (
      this.isDead() ||
      !Number.isFinite(damage) ||
      damage <= 0 ||
      !Number.isInteger(bodypart) ||
      bodypart < 3 ||
      bodypart > 9
    )
      return 0;
    const absorbed = weaponId === 53 || weaponId === 54 ? 0 : Math.min(this.currentArmour, damage);
    this.currentArmour -= absorbed;
    const healthDamage = damage - absorbed;
    // Native lethality (ComputeWillKillPed 0x4B3210): a response that leaves
    // the remainder below one HP is lethal. The fall response (0x4B32E8) keeps
    // its own below-one rule, which coincides. Report the actual loss.
    const remaining = this.currentHealth - healthDamage;
    const healthLoss = remaining < 1 ? this.currentHealth : healthDamage;
    this.currentHealth -= healthLoss;

    return absorbed + healthLoss;
  }

  armour(): number {
    return this.currentArmour;
  }

  /** Current absolute health, including authoritative values above the ordinary 100. */
  health(): number {
    return this.currentHealth;
  }

  /** True at zero health; armour alone cannot revive a dead player. */
  isDead(): boolean {
    return this.currentHealth <= 0;
  }

  /** Respawn: back to full health. */
  respawn(): void {
    this.currentHealth = 100;
    this.currentArmour = 0;
  }

  setArmour(armour: number): void {
    if (Number.isFinite(armour)) this.currentArmour = Math.max(0, armour);
  }

  /** Server RPCs replace current health; a positive authoritative heal can revive it. */
  setHealth(health: number): void {
    if (Number.isFinite(health)) this.currentHealth = Math.max(0, health);
  }
}

/** weapon.dat damage per SA-MP weapon id (unsynced weapons -> 0 = harmless). */
export function sampDamageByWeaponId(index: WeaponIndex): Readonly<Record<number, number>> {
  const damage: Record<number, number> = {};
  for (const [id, name] of Object.entries(SAMP_WEAPON_BY_ID)) {
    const info = lookupWeapon(index, name);
    if (info !== null && info.fireType === 'INSTANT_HIT') {
      damage[Number(id)] = Math.round(info.damage * SAMP_DAMAGE_SCALE * 100) / 100;
    }
  }

  return damage;
}
