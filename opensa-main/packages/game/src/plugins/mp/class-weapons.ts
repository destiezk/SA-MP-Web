import type { ClassInfo } from '@samp-web/client/samp-session.js';

import type { WeaponSystem } from '../../weapons/weapon-system';

import { NON_FIREARM_WEAPONS } from '../../weapons/non-firearm-weapons';

/** One grantable class weapon: the weapon.dat row name + the class's ammo for it. */
export interface ClassWeaponGrant {
  ammo: number;
  name: string;
}

/**
 * SA-MP weapon id (the open.mp `WEAPON_*` enum — what RPCs 128/22 carry) →
 * `weapon.dat` weaponType token (what `WeaponSystem.grant` looks up) for the fourteen
 * firearms the engine fully models (hitscan, damage, held model, remote presentation).
 * Verified against the user's own SA 1.0 `data/weapon.dat`: the model-id column maps
 * 1:1 onto the SA-MP ids for 22–29 (346 colt45 … 353 mp5) and by name beyond
 * (AK47 355, M4 356, TEC9 372, COUNTRYRIFLE 357, SNIPERRIFLE 358, MINIGUN 362).
 *
 * Every consumer that implies firearm behaviour (victim damage, skill profiles, remote
 * visuals, HUD icon lookup) reads THIS map and stays firearm-only on purpose. Melee, gift,
 * thrown, heavy, area-effect, utility and parachute ids live in {@link SAMP_NON_FIREARM_BY_ID}:
 * they are accepted into the inventory by {@link sampWeaponName} / {@link classWeaponGrants},
 * never fire (`WeaponSystem` only fires INSTANT_HIT rows) and carry no damage. Ids 0 (fists)
 * and 19-21 (ROCKET/ROCKET_HS/FREEFALL_BOMB projectile bookkeeping rows) are in neither map.
 * Evidence: `weapon-inventory-2026-10-23 (historical report, removed)` (and the earlier id table in
 * `weapon-catalog-expansion-2026-10-23 (historical report, removed)`).
 */
export const SAMP_WEAPON_BY_ID: Readonly<Record<number, string>> = {
  22: 'PISTOL',
  23: 'PISTOL_SILENCED',
  24: 'DESERT_EAGLE',
  25: 'SHOTGUN',
  26: 'SAWNOFF',
  27: 'SPAS12',
  28: 'MICRO_UZI',
  29: 'MP5',
  30: 'AK47',
  31: 'M4',
  32: 'TEC9',
  33: 'COUNTRYRIFLE',
  34: 'SNIPERRIFLE',
  38: 'MINIGUN',
};

/**
 * SA-MP weapon id → weapon.dat token for the 29 non-firearm weapons (inventory only: held, listed,
 * synced, never fired). Built from the weapon.dat/default.ide catalog in `weapons/non-firearm-weapons.ts`.
 */
export const SAMP_NON_FIREARM_BY_ID: Readonly<Record<number, string>> = Object.fromEntries(
  NON_FIREARM_WEAPONS.map((weapon) => [weapon.id, weapon.name]),
);

const FIREARM_NAMES: ReadonlySet<string> = new Set(Object.values(SAMP_WEAPON_BY_ID));

const WEAPON_ID_BY_NAME = new Map(
  [...Object.entries(SAMP_WEAPON_BY_ID), ...Object.entries(SAMP_NON_FIREARM_BY_ID)].map(([id, name]) => [
    name,
    Number(id),
  ]),
);

/**
 * The open.mp spawn handshake ends with RPC 67 SetPlayerArmedWeapon 0: the server's
 * PlayerSpawnRPCHandler grants the class weapons, then calls `setArmedWeapon(0)`
 * BEFORE OnPlayerSpawn scripts run (`Server/Source/player_pool.hpp`), so the first
 * armedWeapon of every life is a 0 that must not holster the class weapon the
 * vanilla client spawns holding. This gate swallows exactly that one; any later
 * RPC 67 — a script's `SetPlayerArmedWeapon(..., WEAPON_FIST)` or a known-id
 * selection — acts normally.
 */
export class SpawnArmedWeaponGate {
  private awaitingHandshakeReset = false;

  /** Whether an incoming RPC 67 `weapon` may act: the one handshake 0 per life may not. */
  allowsEffect(weapon: number): boolean {
    const swallow = weapon === 0 && this.awaitingHandshakeReset;
    this.awaitingHandshakeReset = false; // any armedWeapon ends the handshake window

    return !swallow;
  }

  /** A new life began, armed with `weapon` (null = the class grants no gun; nothing to protect). */
  beginLife(weapon: null | string): void {
    this.awaitingHandshakeReset = weapon !== null;
  }
}

/**
 * The grantable weapons of a class-selection reply (RPC 128): the non-zero
 * `Weapons` slots mapped to weapon.dat rows with their `Ammos` — the vanilla
 * client arms the player with exactly these on every spawn. Zero slots (fists) and
 * ids this build does not know yield nothing for that slot.
 */
export function classWeaponGrants(info: Pick<ClassInfo, 'Ammos' | 'Weapons'>): ClassWeaponGrant[] {
  const grants: ClassWeaponGrant[] = [];
  for (let slot = 0; slot < info.Weapons.length; slot++) {
    const id = info.Weapons[slot] ?? 0;
    if (id === 0) {
      continue; // WEAPON_FIST — the empty slot
    }
    const name = sampWeaponName(id);
    if (name === undefined) {
      continue; // an id this build doesn't know (19-21, > 46)
    }
    grants.push({ ammo: info.Ammos[slot] ?? 0, name });
  }

  return grants;
}

/**
 * Apply inside the ordered spawn event, before the server's subsequent RPC22 grants.
 * Returns the newly armed weapon's name (null when the class grants nothing the inventory accepts)
 * so the caller can arm the {@link SpawnArmedWeaponGate} for this life.
 *
 * Which class weapon the vanilla client spawns holding is U (not shown in any local source). The
 * rule kept here is the one browser-accepted before non-firearms existed: the first accepted FIREARM
 * is armed; a class with only non-firearms arms its first accepted one.
 */
export function resetClassWeapons(
  weapons: Pick<WeaponSystem, 'clearWeapons' | 'equip' | 'grant'>,
  info: null | Pick<ClassInfo, 'Ammos' | 'Weapons'>,
): null | string {
  weapons.clearWeapons();
  if (info === null) return null;
  const granted = classWeaponGrants(info).filter((grant) => weapons.grant(grant.name, grant.ammo));
  if (granted.length === 0) return null;
  const armed = granted.find((grant) => FIREARM_NAMES.has(grant.name)) ?? granted[0];
  weapons.equip(armed.name);

  return armed.name;
}

/** weapon.dat slot (= the native `m_aWeapons` index packet 204 reports) of a non-firearm id. */
export function sampNonFirearmSlot(id: number): number | undefined {
  return NON_FIREARM_WEAPONS.find((weapon) => weapon.id === id)?.slot;
}

/** The canonical weapon identity used by grants, foot sync (the weapon byte), bullet sync, damage reports and audio. */
export function sampWeaponId(name: string): number | undefined {
  return WEAPON_ID_BY_NAME.get(name);
}

/** The inventory token for a SA-MP weapon id (firearm or non-firearm); undefined for fists/unknown ids. */
export function sampWeaponName(id: number): string | undefined {
  return Object.prototype.hasOwnProperty.call(SAMP_WEAPON_BY_ID, id)
    ? SAMP_WEAPON_BY_ID[id]
    : Object.prototype.hasOwnProperty.call(SAMP_NON_FIREARM_BY_ID, id)
      ? SAMP_NON_FIREARM_BY_ID[id]
      : undefined;
}
