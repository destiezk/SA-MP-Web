import { NON_FIREARM_WEAPONS } from './non-firearm-weapons';

export interface HeldWeaponEntry {
  modelId: number;
  modelName: string;
  weaponName: string;
}

/** Native weapon.dat model IDs cross-checked against default.ide's `weap` section.
 * The fourteen SA-MP firearms; their presentation additionally needs a matching weapon.dat profile. */
export const HELD_FIREARMS: ReadonlyMap<number, HeldWeaponEntry> = new Map([
  [22, { modelId: 346, modelName: 'colt45', weaponName: 'PISTOL' }],
  [23, { modelId: 347, modelName: 'silenced', weaponName: 'PISTOL_SILENCED' }],
  [24, { modelId: 348, modelName: 'desert_eagle', weaponName: 'DESERT_EAGLE' }],
  [25, { modelId: 349, modelName: 'chromegun', weaponName: 'SHOTGUN' }],
  [26, { modelId: 350, modelName: 'sawnoff', weaponName: 'SAWNOFF' }],
  [27, { modelId: 351, modelName: 'shotgspa', weaponName: 'SPAS12' }],
  [28, { modelId: 352, modelName: 'micro_uzi', weaponName: 'MICRO_UZI' }],
  [29, { modelId: 353, modelName: 'mp5lng', weaponName: 'MP5' }],
  [30, { modelId: 355, modelName: 'ak47', weaponName: 'AK47' }],
  [31, { modelId: 356, modelName: 'm4', weaponName: 'M4' }],
  [32, { modelId: 372, modelName: 'tec9', weaponName: 'TEC9' }],
  [33, { modelId: 357, modelName: 'cuntgun', weaponName: 'COUNTRYRIFLE' }],
  [34, { modelId: 358, modelName: 'sniper', weaponName: 'SNIPERRIFLE' }],
  [38, { modelId: 362, modelName: 'minigun', weaponName: 'MINIGUN' }],
]);

/** The one weapon type RenderWeaponPedsForPC (0x732F30) draws on SPINE1 instead of R_HAND: 46 PARACHUTE (the pack).
 * Its translate/rotate lives in held-weapon-presentation.ts; evidence: samp-web/docs/NATIVE_EVIDENCE.md#held-parachute-2026-10-30. */
export const HELD_SPINE_WEAPON_ID = 46;

/** Melee, gift, thrown, heavy, area-effect, camera, goggle and parachute weapons: model ids come from weapon.dat via
 * NON_FIREARM_WEAPONS, bone = R_HAND with an identity binding (RenderWeaponPedsForPC 0x732F30), except
 * {@link HELD_SPINE_WEAPON_ID}. */
export const HELD_NON_FIREARMS: ReadonlyMap<number, HeldWeaponEntry> = new Map(
  NON_FIREARM_WEAPONS.map(({ id, modelId, modelName, name }) => [id, { modelId, modelName, weaponName: name }]),
);

/** Every weapon id that can currently have a held model. */
export const HELD_WEAPON_MODELS: ReadonlyMap<number, HeldWeaponEntry> = new Map([
  ...HELD_FIREARMS,
  ...HELD_NON_FIREARMS,
]);

export function isHeldNonFirearm(weaponId: number): boolean {
  return HELD_NON_FIREARMS.has(weaponId);
}
