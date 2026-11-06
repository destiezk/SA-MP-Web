import type { WeaponInfo } from './weapon-info';

/**
 * The 29 SA-MP weapon ids (`eWeaponType`) that are neither fists nor one of the fourteen modelled
 * firearms: melee, gifts, thrown, heavy, area-effect, utility and parachute. Every value below is a
 * weapon.dat / default.ide cell of the user's own `GTA San Andreas/data` (the served copy is
 * byte-identical), not a guess. Evidence table: `weapon-inventory-2026-10-23 (historical report, removed)`.
 *
 * Inventory only: nothing here fires, swings, throws, sprays or damages. `WeaponSystem` gates every
 * fire/aim effect on `fireType === 'INSTANT_HIT'`, which none of these rows has.
 */
export interface NonFirearmWeapon {
  /** weapon.dat fire type column B: the `£` melee rows say MELEE, the `$` rows keep their own. */
  readonly fireType: 'AREA_EFFECT' | 'CAMERA' | 'MELEE' | 'PROJECTILE' | 'USE';
  /** `eWeaponType` id = the SA-MP weapon id carried by RPC 22/67 and the on-foot sync byte. */
  readonly id: number;
  /** weapon.dat column E (model id 1). */
  readonly modelId: number;
  /** default.ide `weap` model name (DFF and the `<modelName>icon` HUD texture live under it). */
  readonly modelName: string;
  /** weapon.dat token (`£`/`$` column A) — what {@link WeaponSystem.grant} and the HUD carry. */
  readonly name: string;
  /** weapon.dat weapon slot (column I). */
  readonly slot: number;
  /** default.ide `weap` txd name (`<txd>.txd` holds `<modelName>icon`). */
  readonly txd: string;
}

/** weapon.dat `£` melee row, verbatim apart from the columns the engine reads. */
interface MeleeRow {
  /** Hex `flags` column L (`1`, chainsaw `201`). */
  readonly flags: number;
  readonly name: string;
}

const entry = (
  id: number,
  name: string,
  fireType: NonFirearmWeapon['fireType'],
  slot: number,
  modelId: number,
  modelName: string,
  txd: string = modelName,
): NonFirearmWeapon => ({ fireType, id, modelId, modelName, name, slot, txd });

/**
 * `GTA San Andreas/data/weapon.dat` rows x `data/default.ide` `weap` section, in id order. The id of a
 * row is its `eWeaponType` (`gta-reversed-master/source/game_sa/Enums/eWeaponType.h:10-63`). Ids 0
 * (fists) and 19-21 (ROCKET/ROCKET_HS/FREEFALL_BOMB: projectile bookkeeping rows around model 345)
 * and the fourteen firearms are deliberately absent.
 */
export const NON_FIREARM_WEAPONS: readonly NonFirearmWeapon[] = [
  entry(1, 'BRASSKNUCKLE', 'MELEE', 0, 331, 'brassknuckle'),
  entry(2, 'GOLFCLUB', 'MELEE', 1, 333, 'golfclub'),
  entry(3, 'NIGHTSTICK', 'MELEE', 1, 334, 'nitestick'),
  entry(4, 'KNIFE', 'MELEE', 1, 335, 'knifecur'),
  entry(5, 'BASEBALLBAT', 'MELEE', 1, 336, 'bat'),
  entry(6, 'SHOVEL', 'MELEE', 1, 337, 'shovel'),
  entry(7, 'POOLCUE', 'MELEE', 1, 338, 'poolcue'),
  entry(8, 'KATANA', 'MELEE', 1, 339, 'katana'),
  entry(9, 'CHAINSAW', 'MELEE', 1, 341, 'chnsaw'),
  entry(10, 'DILDO1', 'MELEE', 10, 321, 'gun_dildo1'),
  entry(11, 'DILDO2', 'MELEE', 10, 322, 'gun_dildo2'),
  entry(12, 'VIBE1', 'MELEE', 10, 323, 'gun_vibe1'),
  entry(13, 'VIBE2', 'MELEE', 10, 324, 'gun_vibe2'),
  entry(14, 'FLOWERS', 'MELEE', 10, 325, 'flowera'),
  entry(15, 'CANE', 'MELEE', 10, 326, 'gun_cane'),
  entry(16, 'GRENADE', 'PROJECTILE', 8, 342, 'grenade'),
  entry(17, 'TEARGAS', 'PROJECTILE', 8, 343, 'teargas'),
  entry(18, 'MOLOTOV', 'PROJECTILE', 8, 344, 'molotov'),
  entry(35, 'RLAUNCHER', 'PROJECTILE', 7, 359, 'rocketla'),
  entry(36, 'RLAUNCHER_HS', 'PROJECTILE', 7, 360, 'heatseek'),
  entry(37, 'FTHROWER', 'AREA_EFFECT', 7, 361, 'flame'),
  entry(39, 'SATCHEL_CHARGE', 'PROJECTILE', 8, 363, 'satchel'),
  entry(40, 'DETONATOR', 'USE', 12, 364, 'bomb'),
  entry(41, 'SPRAYCAN', 'AREA_EFFECT', 9, 365, 'spraycan'),
  entry(42, 'EXTINGUISHER', 'AREA_EFFECT', 9, 366, 'fire_ex'),
  entry(43, 'CAMERA', 'CAMERA', 9, 367, 'camera'),
  entry(44, 'NIGHTVISION', 'USE', 11, 368, 'nvgoggles'),
  entry(45, 'INFRARED', 'USE', 11, 369, 'irgoggles'),
  entry(46, 'PARACHUTE', 'MELEE', 11, 371, 'gun_para'),
];

/** `£` melee rows of weapon.dat (the loader's `%x` flags column). Gun rows come from the parsed index. */
const MELEE_ROWS: readonly MeleeRow[] = [
  { flags: 0x1, name: 'BRASSKNUCKLE' },
  { flags: 0x1, name: 'GOLFCLUB' },
  { flags: 0x1, name: 'NIGHTSTICK' },
  { flags: 0x1, name: 'KNIFE' },
  { flags: 0x1, name: 'BASEBALLBAT' },
  { flags: 0x1, name: 'SHOVEL' },
  { flags: 0x1, name: 'POOLCUE' },
  { flags: 0x1, name: 'KATANA' },
  { flags: 0x201, name: 'CHAINSAW' },
  { flags: 0x1, name: 'DILDO1' },
  { flags: 0x1, name: 'DILDO2' },
  { flags: 0x1, name: 'VIBE1' },
  { flags: 0x1, name: 'VIBE2' },
  { flags: 0x1, name: 'FLOWERS' },
  { flags: 0x1, name: 'CANE' },
  { flags: 0x1, name: 'PARACHUTE' },
];

/**
 * CWeapon::HasWeaponAmmoToBeUsed (0x73B2A0; exe jump table: types 0-5, 8-14, 46 return true, the rest
 * `m_TotalAmmo != 0`). The native cycle skips every other weapon at zero ammo, so SHOVEL, POOLCUE, CANE
 * and all thrown/special weapons need ammo while these thirteen (plus fists) never do.
 */
const AMMO_OPTIONAL = new Set([
  'BASEBALLBAT',
  'BRASSKNUCKLE',
  'CHAINSAW',
  'DILDO1',
  'DILDO2',
  'FLOWERS',
  'GOLFCLUB',
  'KATANA',
  'KNIFE',
  'NIGHTSTICK',
  'PARACHUTE',
  'VIBE1',
  'VIBE2',
]);

/** CHud::DrawAmmo (Hud.cpp:1440-1449) prints nothing for these types, for `USE` fire types and for slot <= 1. */
const HUD_AMMO_HIDDEN = new Set(['CANE', 'DETONATOR', 'DILDO1', 'DILDO2', 'FLOWERS', 'PARACHUTE', 'VIBE1', 'VIBE2']);

/** The weapon.dat `£` melee row as a {@link WeaponInfo}; null for names that have no `£` row. */
export function meleeWeaponInfo(name: string): null | WeaponInfo {
  const row = MELEE_ROWS.find((candidate) => candidate.name === name);
  const weapon = NON_FIREARM_WEAPONS.find((candidate) => candidate.name === name);
  if (row === undefined || weapon === undefined) return null;

  // Every other field is CWeaponInfo::Initialise's default (clip 0, damage 0, accuracy/moveSpeed 1, no anim
  // loops); the `£` loader (0x5BE670) only overwrites fire type, ranges 10.0/1.6, models, slot and flags.
  return {
    accuracy: 1,
    animGroup: 'null',
    clip: 0,
    crouchFireSeconds: 0,
    crouchLoopEndSeconds: 0,
    crouchLoopStartSeconds: 0,
    damage: 0,
    fireDelayMs: 0,
    fireSeconds: 0,
    fireType: weapon.fireType,
    flags: row.flags,
    loopEndSeconds: 0,
    loopStartSeconds: 0,
    modelId: weapon.modelId,
    moveSpeed: 1,
    name,
    range: 1.6,
    reloadMs: 0,
    requiredStat: 0,
    skill: 'std',
    slot: weapon.slot,
    targetRange: 10,
  };
}

/** {@link weaponShowsHudAmmo} by weapon.dat token: firearms (not in the catalog) always draw their counter. */
export function weaponNameShowsHudAmmo(name: string): boolean {
  const weapon = NON_FIREARM_WEAPONS.find((candidate) => candidate.name === name);

  return weapon === undefined || weaponShowsHudAmmo(weapon);
}

/** True when the weapon is usable at zero ammo (the cycle and out-of-ammo rules, see {@link AMMO_OPTIONAL}). */
export function weaponNeedsNoAmmo(name: string): boolean {
  return AMMO_OPTIONAL.has(name);
}

/**
 * Whether the native HUD draws an ammo counter for the weapon (Hud.cpp:1440-1449): not for the types in
 * {@link HUD_AMMO_HIDDEN}, not for `USE` fire types (detonator, goggles), not for weapon slots 0-1 (fists,
 * brass knuckles and every melee weapon).
 */
export function weaponShowsHudAmmo(info: Pick<WeaponInfo, 'fireType' | 'name' | 'slot'>): boolean {
  return !HUD_AMMO_HIDDEN.has(info.name) && info.fireType !== 'USE' && info.slot > 1;
}
