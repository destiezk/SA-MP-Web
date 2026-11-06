import { describe, expect, it } from 'vitest';

import {
  combatContextKey,
  isPassengerDriveByWeapon,
  type PassengerCombatCandidate,
  passengerCombatContext,
  passengerDriveByEligible,
} from './passenger-combat';

function candidate(overrides: Partial<PassengerCombatCandidate> = {}): PassengerCombatCandidate {
  return {
    direction: [0, 2, 0],
    enabled: true,
    excludedTargetIds: [1001, 2],
    generation: 3,
    origin: [1, 2, 3],
    phase: 'seated',
    role: 'passenger',
    seat: 1,
    side: 'right',
    vehicleId: 12,
    weaponName: 'MP5',
    ...overrides,
  };
}

describe('passenger combat context', () => {
  describe('negative cases', () => {
    it.each([
      { enabled: false },
      { role: 'driver' as const },
      { phase: 'leaving' },
      { phase: 'entering' },
      { seat: 0 },
      { seat: 64 },
      { seat: 1.5 },
      { generation: -1 },
      { vehicleId: 0 },
      { vehicleId: 2000 },
      { weaponName: 'PISTOL' },
      { weaponName: 'M4' },
      { weaponName: null },
      { origin: null },
      { origin: [NaN, 2, 3] as const },
      { direction: [0, 0, 0] as const },
      { direction: [0, Infinity, 0] as const },
    ])('blocks invalid/ineligible context %o', (patch) => {
      expect(passengerCombatContext(candidate(patch))).toEqual({ kind: 'blocked' });
    });

    it('does not advertise scripted driveby gun exceptions as ordinary supported weapons', () => {
      for (const weapon of [22, 24, 30, 31, 0, 'PISTOL', 'AK47', 'MINIGUN'])
        expect(isPassengerDriveByWeapon(weapon)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('normalizes actual aim direction and copies moving pose without changing the identity boundary', () => {
      const a = passengerCombatContext(candidate());
      const b = passengerCombatContext(candidate({ direction: [1, 0, 0], origin: [40, 50, 6], side: 'left' }));
      expect(a).toMatchObject({ direction: [0, 1, 0], kind: 'passenger', origin: [1, 2, 3] });
      expect(combatContextKey(a)).toBe(combatContextKey(b));
      for (const patch of [{ generation: 4 }, { seat: 2 }, { vehicleId: 13 }, { weaponName: 'TEC9' }])
        expect(combatContextKey(passengerCombatContext(candidate(patch)))).not.toBe(combatContextKey(a));
    });

    it('permits visual loading before the authored muzzle is available while keeping combat blocked', () => {
      const loading = candidate({ origin: null });
      expect(passengerDriveByEligible(loading)).toBe(true);
      expect(passengerCombatContext(loading)).toEqual({ kind: 'blocked' });
    });

    it('supports the native ordinary SMG slot only', () => {
      for (const weapon of [28, 29, 32, 'MICRO_UZI', 'MP5', 'TEC9'])
        expect(isPassengerDriveByWeapon(weapon)).toBe(true);
    });
  });
});

describe('driver drive-by eligibility', () => {
  describe('negative cases', () => {
    it.each([
      { seat: 1 },
      { seat: 2 },
      { seat: -1 },
      { seat: 0.5 },
      { enabled: false },
      { phase: 'entering' },
      { weaponName: 'PISTOL' },
      { weaponName: null },
    ])('rejects the driver for %o', (patch) => {
      expect(passengerDriveByEligible({ ...candidate({ role: 'driver', seat: 0 }), ...patch })).toBe(false);
    });

    it('still rejects a passenger in the driver seat and an unknown role', () => {
      expect(passengerDriveByEligible(candidate({ seat: 0 }))).toBe(false);
      expect(passengerDriveByEligible({ ...candidate(), role: 'pilot' as 'driver' })).toBe(false);
    });
  });

  describe('positive cases', () => {
    it.each(['MICRO_UZI', 'MP5', 'TEC9'])(
      'allows the seat-0 driver with %s and keeps the passenger kind',
      (weaponName) => {
        const driver = candidate({ role: 'driver', seat: 0, side: 'left', weaponName });
        expect(passengerDriveByEligible(driver)).toBe(true);
        expect(passengerCombatContext(driver)).toMatchObject({ kind: 'passenger', seat: 0, weaponName });
      },
    );
  });
});
