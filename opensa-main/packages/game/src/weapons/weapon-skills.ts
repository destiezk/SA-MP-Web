import type { WeaponIndex, WeaponInfo, WeaponSkill } from './weapon-info';

import { lookupWeapon } from './weapon-info';

/** open.mp PlayerWeaponSkill order; TEC9 shares machine-pistol stats, both rifles share sniper stats. */
const WEAPON_SKILL_TYPES: Readonly<Record<string, number>> = {
  AK47: 8,
  COUNTRYRIFLE: 10,
  DESERT_EAGLE: 2,
  M4: 9,
  MICRO_UZI: 6,
  MP5: 7,
  PISTOL: 0,
  PISTOL_SILENCED: 1,
  SAWNOFF: 4,
  SHOTGUN: 3,
  SNIPERRIFLE: 10,
  SPAS12: 5,
  TEC9: 6,
};

export function weaponSkillType(name: string): null | number {
  return Object.prototype.hasOwnProperty.call(WEAPON_SKILL_TYPES, name) ? WEAPON_SKILL_TYPES[name] : null;
}
export const skillTypeForWeapon = weaponSkillType;

export function lookupWeaponForSkillLevel(index: WeaponIndex, name: string, level?: number): null | WeaponInfo {
  return lookupWeapon(index, name, selectWeaponSkill(index, name, level)) ?? lookupWeapon(index, name);
}

/** CPed::GetWeaponSkill 0x5E3B60: PRO first, then POOR; STD row's required stat is not a threshold. */
export function selectWeaponSkill(index: WeaponIndex, name: string, level?: number): WeaponSkill {
  const type = weaponSkillType(name);
  if (type === null || type === 10 || level === undefined || !Number.isFinite(level) || level < 0) return 'std';
  const pro = lookupWeapon(index, name, 'pro');
  if (pro && level >= pro.requiredStat) return 'pro';
  const poor = lookupWeapon(index, name, 'poor');
  if (poor && level <= poor.requiredStat) return 'poor';

  return 'std';
}
