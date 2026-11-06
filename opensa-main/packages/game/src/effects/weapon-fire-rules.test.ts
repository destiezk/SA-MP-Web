import { describe, expect, it } from 'vitest';

import {
  AIM_DIRECTION_FRESH_MS,
  gtaFireDirection,
  gtaFirePoint,
  isWeaponFireHeld,
  WEAPON_FIRE_KEYS_BIT,
  weaponFireEffectOf,
  weaponFireEffectWeaponName,
} from './weapon-fire-rules';

/**
 * The weapon -> effects.fxp mapping and the placement math of the weapon-fire FX slice (evidence:
 * `samp-web/docs/NATIVE_EVIDENCE.md#weapon-effects-evidence-2026-10-30` §2). The fire-offset cells are the
 * weapon.dat FIRE OFFSET columns the doc quotes [DATA] — the same cells the class-weapons fixture
 * rows carry verbatim (SPRAYCAN `0.20 0.0 -0.1`, FTHROWER `0.98 0.0 0.40`, EXTINGUISHER
 * `0.45 0.10 0.15`, MOLOTOV/CAMERA `0.0 0.0 0.0`).
 */

describe('weapon -> effect selection', () => {
  it('maps the five evidenced weapon ids to their effects.fxp systems', () => {
    expect(weaponFireEffectOf(18)).toStrictEqual({
      fireOffset: [0, 0, 0],
      handAttached: true,
      mode: 'held-loop',
      system: 'molotov_flame',
      worldMatrix: false,
    });
    expect(weaponFireEffectOf(37)?.system).toBe('flamethrower');
    expect(weaponFireEffectOf(37)?.fireOffset).toStrictEqual([0.98, 0, 0.4]);
    expect(weaponFireEffectOf(41)?.system).toBe('spraycan');
    expect(weaponFireEffectOf(41)?.fireOffset).toStrictEqual([0.2, 0, -0.1]);
    expect(weaponFireEffectOf(42)?.system).toBe('extinguisher');
    expect(weaponFireEffectOf(42)?.fireOffset).toStrictEqual([0.45, 0.1, 0.15]);
    expect(weaponFireEffectOf(43)).toStrictEqual({
      fireOffset: [0, 0, 0.6],
      handAttached: false,
      mode: 'fire-once',
      system: 'camflash',
      worldMatrix: false,
    });
  });

  it('draws nothing for every other weapon id (grenade 16, teargas 17, firearms, goggles, out of range)', () => {
    for (const weaponId of [-1, 0, 16, 17, 22, 34, 38, 39, 44, 45, 46, 47, 1000]) {
      expect(weaponFireEffectOf(weaponId)).toBeNull();
    }
  });

  it('carries the three native trigger modes: held molotov, firing area-effect streams, one-shot camera', () => {
    expect(weaponFireEffectOf(18)?.mode).toBe('held-loop'); // CPed::AddWeaponModel 0x5E5F61 block
    expect(weaponFireEffectOf(37)?.mode).toBe('fire-loop'); // DoWeaponEffect 0x25 + FireAreaEffect
    expect(weaponFireEffectOf(41)?.mode).toBe('fire-loop');
    expect(weaponFireEffectOf(42)?.mode).toBe('fire-loop');
    expect(weaponFireEffectOf(43)?.mode).toBe('fire-once'); // TakePhotograph 0x73C1F0 PlayAndKill
  });

  it('flags only the molotov as hand-attached (SetLocalParticles(true), R_HAND bone matrix)', () => {
    for (const weaponId of [18, 37, 41, 42, 43]) {
      expect(weaponFireEffectOf(weaponId)?.handAttached).toBe(weaponId === 18);
    }
  });

  it('names the mapped weapons from the non-firearm catalog', () => {
    expect(weaponFireEffectWeaponName(18)).toBe('MOLOTOV');
    expect(weaponFireEffectWeaponName(37)).toBe('FTHROWER');
    expect(weaponFireEffectWeaponName(41)).toBe('SPRAYCAN');
    expect(weaponFireEffectWeaponName(42)).toBe('EXTINGUISHER');
    expect(weaponFireEffectWeaponName(43)).toBe('CAMERA');
    expect(weaponFireEffectWeaponName(16)).toBeNull();
  });
});

describe('foot-sync fire bit', () => {
  it('is bit 4 alone (the melee watcher bit)', () => {
    expect(WEAPON_FIRE_KEYS_BIT).toBe(4);
    expect(isWeaponFireHeld(0)).toBe(false);
    expect(isWeaponFireHeld(3)).toBe(false);
    expect(isWeaponFireHeld(4)).toBe(true);
    expect(isWeaponFireHeld(0x40)).toBe(false);
    expect(isWeaponFireHeld(0x44)).toBe(true);
  });
});

describe('GTA heading frame placement', () => {
  it('forward follows headingFromQuat (rotated +Y): 0 -> (0,1,0), +90 deg -> (-1,0,0)', () => {
    expect(gtaFirePoint([10, 20, 30], 0, [1, 0, 0])).toStrictEqual([11, 20, 30]);
    const quarter = gtaFireDirection(Math.PI / 2, null, false);
    expect(quarter[0]).toBeCloseTo(-1);
    expect(quarter[1]).toBeCloseTo(0);
    const half = gtaFireDirection(Math.PI, null, false);
    expect(half[0]).toBeCloseTo(0);
    expect(half[1]).toBeCloseTo(-1);
  });

  it('rotates the weapon.dat fire offset into the world by the heading, z passes through', () => {
    // FTHROWER (0.98, 0, 0.40): straight ahead at heading 0, left (+X inverted) at heading +90 deg.
    expect(gtaFirePoint([10, 20, 30], 0, [0.98, 0, 0.4]).map((v) => Math.round(v * 1000) / 1000)).toStrictEqual([
      10.98, 20, 30.4,
    ]);
    const left = gtaFirePoint([0, 0, 0], Math.PI / 2, [0.98, 0, 0]);
    expect(left[0]).toBeCloseTo(0);
    expect(left[1]).toBeCloseTo(0.98);
    // EXTINGUISHER side offset (0.45, 0.10, 0.15) rotates with the ped.
    const side = gtaFirePoint([100, 100, 50], Math.PI, [0.45, 0.1, 0.15]);
    expect(side[0]).toBeCloseTo(100 - 0.45);
    expect(side[1]).toBeCloseTo(100 - 0.1);
    expect(side[2]).toBeCloseTo(50.15);
  });

  it('uses the fresh aim front vector (normalized), falls back to the heading forward', () => {
    const fresh = gtaFireDirection(0, [0, 0, 5], true);
    expect(fresh[2]).toBeCloseTo(1);
    expect(gtaFireDirection(0.3, [2, 0, 0], true)[0]).toBeCloseTo(1);
    expect(gtaFireDirection(0.3, [2, 0, 0], false)[1]).toBeCloseTo(Math.cos(0.3));
    expect(gtaFireDirection(0.3, null, true)[1]).toBeCloseTo(Math.cos(0.3));
    // A degenerate aim vector cannot produce a direction: the heading fallback applies.
    expect(gtaFireDirection(0.5, [0, 0, 0], true)).toStrictEqual(gtaFireDirection(0.5, null, false));
  });

  it('keeps the remote-player aim freshness convention (AIM_FRESH_MS = 500)', () => {
    expect(AIM_DIRECTION_FRESH_MS).toBe(500);
  });
});
