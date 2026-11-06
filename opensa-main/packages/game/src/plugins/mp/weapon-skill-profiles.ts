import type { WeaponIndex, WeaponInfo } from '../../weapons/weapon-info';

import { shotgunPelletCount } from '../../weapons/shotgun-pellets';
import { lookupWeaponForSkillLevel, weaponSkillType } from '../../weapons/weapon-skills';
import { SAMP_WEAPON_BY_ID } from './class-weapons';

/** Server skill state is player-specific; stream-in arrays replace older observations. */
export class WeaponSkillProfiles {
  private readonly players = new Map<number, Map<number, number>>();

  constructor(private readonly index: WeaponIndex) {}

  clear(): void {
    this.players.clear();
  }

  damage(playerId: number, weaponId: number): number | undefined {
    const info = this.info(playerId, weaponId);

    return info?.fireType === 'INSTANT_HIT' ? Math.round(info.damage * 33) / 100 : undefined;
  }

  /** R5 network reset seeds 999; later explicit server values always take precedence. */
  ensureDefaults(playerId: number, level: number): void {
    for (let skillType = 0; skillType < 11; skillType++) {
      if (!this.players.get(playerId)?.has(skillType)) this.set(playerId, skillType, level);
    }
  }

  info(playerId: number, weaponId: number): null | WeaponInfo {
    const name = SAMP_WEAPON_BY_ID[weaponId];
    if (name === undefined) return null;
    const skillType = weaponSkillType(name);
    const level = skillType === null ? undefined : this.players.get(playerId)?.get(skillType);

    return lookupWeaponForSkillLevel(this.index, name, level);
  }

  remove(playerId: number): void {
    this.players.delete(playerId);
  }

  seed(playerId: number, levels: readonly number[]): void {
    this.remove(playerId);
    levels.slice(0, 11).forEach((level, skillType) => this.set(playerId, skillType, level));
  }

  set(playerId: number, skillType: number, level: number): boolean {
    if (
      !Number.isInteger(playerId) ||
      playerId < 0 ||
      playerId >= 65535 ||
      !Number.isInteger(skillType) ||
      skillType < 0 ||
      skillType > 10 ||
      !Number.isInteger(level) ||
      level < 0 ||
      level > 65535
    )
      return false;
    let skills = this.players.get(playerId);
    if (!skills) {
      skills = new Map();
      this.players.set(playerId, skills);
    }
    skills.set(skillType, level);

    return true;
  }

  shotgun(playerId: number, weaponId: number): undefined | { accuracy: number; name: string; perPellet: number } {
    const info = this.info(playerId, weaponId);
    if (!info || info.fireType !== 'INSTANT_HIT' || shotgunPelletCount(info.name) === null) return undefined;

    return { accuracy: info.accuracy, name: info.name, perPellet: info.damage * 0.33 };
  }

  snapshot(): readonly { level: number; playerId: number; skillType: number }[] {
    return [...this.players].flatMap(([playerId, skills]) =>
      [...skills].map(([skillType, level]) => ({ level, playerId, skillType })),
    );
  }
}
