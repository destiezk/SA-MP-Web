/**
 * Victim-side melee rules recovered from the user's own gta_sa.exe (PC 1.0 US,
 * SHA-256 a559aa77…cbd26; evidence: `samp-web/docs/NATIVE_EVIDENCE.md#melee-victim-native-2026-10-27`
 * and `samp-web/docs/NATIVE_EVIDENCE.md#melee-reactions-native-2026-10-28`).
 * Pure rule functions only — no wire, no animation, no policy beyond what the
 * binary shows. The strike trigger (which move a remote attacker is on) is NOT
 * on the SA-MP wire, so wiring these into live detection stays separate.
 */

/** Native hit level 7 (the table byte at row+0x50+move) never strikes. */
export function meleeStrikeBlocked(hitLevel: null | number): boolean {
  return hitLevel === 7;
}

/**
 * FightStrike (0x6240B0): strike reach = the target model's collision-sphere
 * radius plus the move's authored `radius` column, plus another half radius
 * when the move's hit level is >= 4. Hit level 7 never strikes.
 */
export function meleeStrikeReach(modelRadius: number, rowRadius: number, hitLevel: null | number): number {
  const extra = hitLevel !== null && hitLevel >= 4 ? rowRadius / 2 : 0;

  return modelRadius + rowRadius + extra;
}

/**
 * The native application chain the event pipeline runs (AccountForPedArmour
 * 0x4AD550 → ComputeWillKillPed 0x4B3210): armour absorbs fully first with the
 * remainder overflowing into health, all float, no rounding; death when the
 * remaining health drops below 1.0 (health then reported as 0).
 * `MpHealth.applyHit` implements the same armour order; its lethality rule is
 * aligned with this function (fall 54 keeps its own separate response).
 */
export function nativeDamageOutcome(
  health: number,
  armour: number,
  damage: number,
): { armour: number; died: boolean; health: number } {
  const absorbed = Math.min(armour, damage);
  const nextArmour = armour - absorbed;
  const remaining = health - (damage - absorbed);
  const died = remaining < 1;

  return { armour: nextArmour, died, health: died ? 0 : remaining };
}

/**
 * The roll against {@link victimKnockdownChance}: a 15-bit GetRandomNumber
 * (0x821B1E) masked to 16 bits, scaled by 1/32768 × 100 into percent, then a
 * strict `roll < chance` comparison. `rand01` carries an external [0,1) draw
 * so tests stay deterministic.
 */
export function victimKnockdown(chance: number, rand01: number): boolean {
  return rand01 * 100 < chance;
}

/**
 * FightHitPed's impact-FX roll (0x61CBA0 tail, 0x61CF0E–0x61D068): the chance
 * in percent for the blood-particle burst — grapple-family styles (8..0xC)
 * always bleed, the standard style's moving hit (4, move 4) never does, and
 * every other strike's chance rises as the victim's health falls
 * (chance = 100 − health, all float).
 *
 * 2026-10-28 correction (samp-web/docs/NATIVE_EVIDENCE.md#melee-reactions-native-2026-10-28): this branch gates
 * ONLY the blood FX (particle count 8, or 16 with direction ×1.5 for grapple
 * styles, through the 0x49EB00 impact helper) — the prior slice mislabeled it
 * a knockdown chance. The native knockdown is the KO reaction anim plus an
 * un-stand and an ApplyMoveForce shove; there is no fall task and no roll on
 * it (see {@link victimMeleeReaction}).
 */
export function victimKnockdownChance(health: number, style: number, move: number): number {
  if ((style >= 8 && style <= 0xc) || (style === 4 && move === 4)) {
    return 100;
  }

  return 100 - health;
}

/**
 * GetStrikeDamage player-victim branch (0x61C740): the authored melee.dat
 * damage column (the compiled table byte at row+0x55+move) scaled by a
 * stat-driven multiplier (0x559AF0 case 4) that is NOT recovered — treated as
 * ×1, consistent with the accepted knife gate's authored-damage Give report.
 * Player victims take no victim-weapon multipliers (those are the non-player
 * branch) and the fixed 50.0f path is the scripted special, not melee DM.
 */
export function victimMeleeDamage(authoredDamage: number): number {
  return authoredDamage;
}

/**
 * The reaction the victim presents to an alive melee hit, recovered from the
 * alive anim selector 0x4B3A60 (evidence:
 * `samp-web/docs/NATIVE_EVIDENCE.md#melee-reactions-native-2026-10-28`,
 * Task 4). Both kinds are PARTIAL ped-block anims (AnimAssocDescriptions:
 * FINISH_AUTO_REMOVE | PARTIAL) that blend over locomotion and auto-remove.
 */
export interface VictimMeleeReaction {
  /** Lowercased ped.ifp clip name (the served block carries these names). */
  readonly clip: string;
  /** The native BlendAnimation blend rate (16.0 front combo, 4.0 fallbacks). */
  readonly blend: number;
  /** Native ped-block anim id (gta-reversed AnimationEnums matches byte-exact). */
  readonly animId: number;
  /**
   * The recovered ApplyMoveForce scale (direction2D × param × −5.0, z +5.0,
   * after `&= ~3` un-stand) — recorded, NOT applied: the local character has
   * no external-impulse seam (the hita flinch's own root-motion push is
   * likewise unimplemented: CAN_EXTRACT_VELOCITY).
   */
  readonly forceParam: number;
  readonly kind: 'flinch' | 'ko';
}

/**
 * FightHitPed's hit-direction quarter (0x5F13F0): the sector of `atan2(−dx,dy)
 * − heading + π/4` after one negative wrap, floored by 2/π — 0 = attacker
 * within ±45° of the victim's facing. `dx/dy` = attacker − victim. Quarters
 * 1/3 chirality (left/right) is the report's documented unknown; only the
 * front quarter (0) gates the combo reaction.
 */
export function meleeReactionQuarter(dx: number, dy: number, victimHeading: number): number {
  const angle = Math.atan2(-dx, dy) - victimHeading + Math.PI / 4;
  const wrapped = angle < 0 ? angle + Math.PI * 2 : angle;

  return Math.trunc(wrapped * (2 / Math.PI));
}

/**
 * Melee weaponType → alive-selector case (byte map 0x4B3F3C rows 0..9; cases
 * 3+ are non-melee weapons the melee watcher never sees). Case force params
 * (case table 0x4B3F08): 0 → 0.5, 1 → 1.5, 2 (knife) → 0.
 */
const MELEE_WEAPON_CASES: readonly (0 | 1 | 2)[] = [0, 0, 1, 0, 2, 1, 1, 1, 1, 0];
const MELEE_CASE_FORCE: readonly number[] = [0.5, 1.5, 0];
const KO_CLIPS_BY_QUARTER = ['ko_skid_front', 'ko_spin_r', 'ko_skid_back', 'ko_spin_l'] as const;

/**
 * The alive melee reaction selector (0x4B3A60; melee-relevant subset):
 *
 * - Front quarter + the attacker mid-combo (the watcher's inferred swing is
 *   the native fight-task stand-in) + the row authors the move's hit reaction
 *   (`flags & 0x10<<move` — melee.dat's FALL_1/2/3 bits) + move ≤ 2:
 *   BlendAnimation(clump, row.animGroup, 219+move, 16.0) — the combo's own
 *   hita_N reaction (219+move = HITA_1..3; gta-reversed AnimationEnums).
 * - Otherwise the melee weapon cases blend a KO stagger (24+quarter =
 *   KO_SKID_FRONT/SPIN_R/SKID_BACK/SPIN_L, blend 4.0); a quarter outside
 *   0..3 (the native dir if-chains have no else) and non-melee weapons keep
 *   the selector's default (id 15 — not playable from the repacked ped.ifp)
 *   and return null here.
 *
 * `comboFlags` is the melee.dat FLAGS column (null = unparsed). Death-route
 * reactions (forceDeath → id 19) stay with the existing death flow.
 */
export function victimMeleeReaction(
  quarter: number,
  move: number,
  comboFlags: null | number,
  weaponId: number,
): null | VictimMeleeReaction {
  if (quarter === 0 && comboFlags !== null && (comboFlags & (0x10 << move)) !== 0 && move >= 0 && move <= 2) {
    return { animId: 219 + move, blend: 16, clip: `hita_${move + 1}`, forceParam: 1, kind: 'flinch' };
  }

  const weaponCase = MELEE_WEAPON_CASES[weaponId];
  if (weaponCase === undefined || quarter < 0 || quarter > 3) {
    return null;
  }

  return {
    animId: 24 + quarter,
    blend: 4,
    clip: KO_CLIPS_BY_QUARTER[quarter],
    forceParam: MELEE_CASE_FORCE[weaponCase],
    kind: 'ko',
  };
}
