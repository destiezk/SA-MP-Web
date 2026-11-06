import { describe, expect, it } from 'vitest';

import {
  meleeReactionQuarter,
  meleeStrikeBlocked,
  meleeStrikeReach,
  nativeDamageOutcome,
  victimKnockdown,
  victimKnockdownChance,
  victimMeleeDamage,
  victimMeleeReaction,
} from './victim-melee';

describe('victim melee native rules', () => {
  describe('negative cases', () => {
    it('refuses strikes at native hit level 7 only', () => {
      expect(meleeStrikeBlocked(7)).toBe(true);
      for (const level of [null, 0, 1, 4, 6, 8]) expect(meleeStrikeBlocked(level)).toBe(false);
    });

    it('does not roll blood when the roll reaches the impact-FX chance', () => {
      expect(victimKnockdown(50, 0.5)).toBe(false);
      expect(victimKnockdown(100 - 40, 0.6)).toBe(false);
    });

    it('keeps a sub-one-HP survivor dead under the native chain, not barely alive', () => {
      const outcome = nativeDamageOutcome(1.5, 0, 1);
      expect(outcome.died).toBe(true);
      expect(outcome.health).toBe(0);
    });

    it('never applies damage that outlives armour and health combined', () => {
      const outcome = nativeDamageOutcome(10, 5, 100);
      expect(outcome).toEqual({ armour: 0, died: true, health: 0 });
    });

    it('gives no front-combo reaction when the row authors no FALL flag for the move', () => {
      // UNARMED_1 FLAGS 0x60f: FALL_2/FALL_3 set, FALL_1 (0x10) clear.
      expect(victimMeleeReaction(0, 0, 0x60f, 0)).toEqual({
        animId: 24,
        blend: 4,
        clip: 'ko_skid_front',
        forceParam: 0.5,
        kind: 'ko',
      });
      expect(victimMeleeReaction(0, 0, null, 0)).toEqual({
        animId: 24,
        blend: 4,
        clip: 'ko_skid_front',
        forceParam: 0.5,
        kind: 'ko',
      });
    });

    it('keeps non-melee weapons and off-table quarters without a reaction', () => {
      expect(victimMeleeReaction(0, 0, 0x64f, 22)).toBeNull(); // pistol: case 5+, out of the melee subset
      expect(victimMeleeReaction(-1, 0, 0x60f, 0)).toBeNull(); // native dir if-chains have no else
      expect(victimMeleeReaction(4, 0, 0x60f, 0)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('reaches model radius plus the authored move radius, extended for high hit levels', () => {
      expect(meleeStrikeReach(0.3, 0.4, 1)).toBeCloseTo(0.7, 12);
      expect(meleeStrikeReach(0.3, 0.4, 4)).toBeCloseTo(0.9, 12);
      expect(meleeStrikeReach(0.3, 0.4, null)).toBeCloseTo(0.7, 12);
    });

    it('keeps the authored melee.dat damage for player victims (stat multiplier unrecovered)', () => {
      for (const damage of [6, 9, 15, 10]) expect(victimMeleeDamage(damage)).toBe(damage);
    });

    it('applies armour fully first with overflow, the native float chain without rounding', () => {
      expect(nativeDamageOutcome(100, 50, 30)).toEqual({ armour: 20, died: false, health: 100 });
      expect(nativeDamageOutcome(100, 50, 60)).toEqual({ armour: 0, died: false, health: 90 });
      expect(nativeDamageOutcome(10, 0, 8)).toEqual({ armour: 0, died: false, health: 2 });
    });

    it('always rolls blood for grapple styles and the standard moving hit, otherwise by lost health', () => {
      expect(victimKnockdownChance(90, 8, 0)).toBe(100);
      expect(victimKnockdownChance(90, 0xc, 2)).toBe(100);
      expect(victimKnockdownChance(90, 4, 4)).toBe(100);
      expect(victimKnockdownChance(62.5, 4, 0)).toBeCloseTo(37.5, 12);
      expect(victimKnockdownChance(100, 5, 1)).toBe(0);
      expect(victimKnockdown(37.5, 0.3)).toBe(true);
    });

    it('picks the front quarter around the straight-ahead sector with the half-sector shift', () => {
      expect(meleeReactionQuarter(0, 5, 0)).toBe(0); // attacker north, victim facing north
      expect(meleeReactionQuarter(5, 0, -Math.PI / 2)).toBe(0); // attacker east, victim facing east
      expect(meleeReactionQuarter(0, 5, Math.PI)).toBe(2); // attacker behind
      expect(meleeReactionQuarter(5, 0, 0)).toBe(3); // attacker east of a north-facing victim
    });

    it('blends the combo hita reaction only where a FALL flag is authored, at 16.0', () => {
      // knife_1 FLAGS 0x64f authors FALL_3 (bit 6): a front ATTACK3 hit plays the combo's hita_3.
      expect(victimMeleeReaction(0, 2, 0x64f, 4)).toEqual({
        animId: 221,
        blend: 16,
        clip: 'hita_3',
        forceParam: 1,
        kind: 'flinch',
      });
      // Mask-logic coverage with synthetic flags (no melee.dat row authors FALL_1/FALL_2).
      expect(victimMeleeReaction(0, 0, 0x30, 0)?.clip).toBe('hita_1');
      expect(victimMeleeReaction(0, 1, 0x30, 0)?.clip).toBe('hita_2');
    });

    it('falls back to the KO stagger by direction with the weapon-case force', () => {
      expect(victimMeleeReaction(1, 0, 0x60f, 0)).toEqual({
        animId: 25,
        blend: 4,
        clip: 'ko_spin_r',
        forceParam: 0.5,
        kind: 'ko',
      });
      expect(victimMeleeReaction(2, 1, 0x64f, 5)).toEqual({
        animId: 26,
        blend: 4,
        clip: 'ko_skid_back',
        forceParam: 1.5,
        kind: 'ko',
      });
      expect(victimMeleeReaction(3, 2, 0x64f, 4)).toEqual({
        animId: 27,
        blend: 4,
        clip: 'ko_spin_l',
        forceParam: 0,
        kind: 'ko',
      });
    });
  });
});
