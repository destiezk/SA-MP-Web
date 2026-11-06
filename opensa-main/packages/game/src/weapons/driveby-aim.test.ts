import { describe, expect, it } from 'vitest';

import type { Vec3 } from '../interfaces/world-adapter.interface';

import { clampToCone, DRIVE_BY_FREE_AIM_MAX_ANGLE_RAD, driveByAim, occupantCombatSnapshot } from './driveby-aim';
import { passengerCombatContext } from './passenger-combat';

const FIXED: Vec3 = [-1, 0, 0];
const angle = (a: Readonly<Vec3>, b: Readonly<Vec3>): number =>
  Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
const rotateZ = (v: Vec3, rad: number): Vec3 => [
  v[0] * Math.cos(rad) - v[1] * Math.sin(rad),
  v[0] * Math.sin(rad) + v[1] * Math.cos(rad),
  v[2],
];

describe('driveByAim', () => {
  describe('negative cases', () => {
    it('keeps the authored fixed barrel when the flag is off, whatever the look is', () => {
      const result = driveByAim({ aiming: true, fixed: FIXED, freeAim: false, look: [0, 1, 0] });
      expect(result).toEqual({ direction: FIXED, source: 'authored-fixed' });
    });

    it('reports no aim source without the aim button, even with free aim on', () => {
      const result = driveByAim({ aiming: false, fixed: FIXED, freeAim: true, look: [0, 1, 0] });
      expect(result).toEqual({ direction: FIXED, source: 'none' });
    });

    it.each([[[0, 0, 0]], [[Number.NaN, 1, 0]], [[Infinity, 0, 0]]] as Vec3[][])(
      'falls back to the fixed barrel for an invalid look %o',
      (look) => {
        expect(driveByAim({ aiming: true, fixed: FIXED, freeAim: true, look })).toEqual({
          direction: FIXED,
          source: 'authored-fixed',
        });
      },
    );

    it.each([[null], [[0, 0, 0]], [[Number.NaN, 0, 0]]] as (null | Vec3)[][])(
      'yields no direction without a valid authored muzzle %o',
      (fixed) => {
        expect(driveByAim({ aiming: true, fixed, freeAim: true, look: [0, 1, 0] }).direction).toBeNull();
        expect(driveByAim({ aiming: false, fixed, freeAim: true, look: [0, 1, 0] })).toEqual({
          direction: null,
          source: 'none',
        });
      },
    );

    it('never leaves the window cone: a look behind the car is clamped to the cone edge', () => {
      const result = driveByAim({ aiming: true, fixed: FIXED, freeAim: true, look: [1, 0.2, 0] });
      expect(angle(result.direction!, FIXED)).toBeCloseTo(DRIVE_BY_FREE_AIM_MAX_ANGLE_RAD, 6);
      expect(Math.hypot(...result.direction!)).toBeCloseTo(1, 9);
    });

    it('stays on the axis for a look exactly opposite the axis (no unique rotation plane)', () => {
      expect(clampToCone([1, 0, 0], FIXED, 1)).toEqual(FIXED);
    });
  });

  describe('positive cases', () => {
    it('follows the camera look inside the cone and reports camera-free', () => {
      const look = rotateZ(FIXED, (28 * Math.PI) / 180);
      const result = driveByAim({ aiming: true, fixed: FIXED, freeAim: true, look });
      expect(result.source).toBe('camera-free');
      expect(angle(result.direction!, look)).toBeLessThan(1e-6);
      expect(angle(result.direction!, FIXED)).toBeGreaterThan((15 * Math.PI) / 180);
    });

    it('normalizes a non-unit look and fixed direction', () => {
      const result = driveByAim({ aiming: true, fixed: [-3, 0, 0], freeAim: true, look: [-4, 4, 0] });
      expect(Math.hypot(...result.direction!)).toBeCloseTo(1, 9);
      expect(result.direction![0]).toBeCloseTo(-Math.SQRT1_2, 9);
    });

    it('honours an explicit narrower cone', () => {
      const result = driveByAim({ aiming: true, fixed: FIXED, freeAim: true, look: [0, 1, 0], maxAngleRad: 0.5 });
      expect(angle(result.direction!, FIXED)).toBeCloseTo(0.5, 9);
    });
  });
});

describe('occupantCombatSnapshot', () => {
  const intent = { aim: true, fire: false };
  const aim = { direction: FIXED, source: 'authored-fixed' as const };

  describe('negative cases', () => {
    it.each(['blocked', 'on-foot'] as const)('has an empty context for %s', (kind) => {
      const snapshot = occupantCombatSnapshot({
        aim: { direction: null, source: 'none' },
        context: { kind },
        eligible: false,
        fixedDirection: null,
        identity: null,
        intent: { aim: false, fire: false },
        role: null,
      });
      expect(snapshot.context).toEqual({
        aimSource: 'none',
        direction: null,
        fixedDirection: null,
        generation: null,
        kind,
        origin: null,
        role: null,
        seat: null,
        vehicleId: null,
        weaponName: null,
      });
      expect(snapshot.eligible).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('reports the driver context in the documented format and copies its vectors', () => {
      const context = passengerCombatContext({
        direction: [-2, 0, 0],
        enabled: true,
        excludedTargetIds: [],
        generation: 4,
        origin: [1, 2, 3],
        phase: 'seated',
        role: 'driver',
        seat: 0,
        side: 'left',
        vehicleId: 7,
        weaponName: 'MP5',
      });
      const snapshot = occupantCombatSnapshot({
        aim,
        context,
        eligible: true,
        fixedDirection: FIXED,
        identity: 'id',
        intent,
        role: 'driver',
      });
      expect(snapshot).toMatchObject({
        context: {
          aimSource: 'authored-fixed',
          direction: [-1, 0, 0],
          fixedDirection: FIXED,
          generation: 4,
          kind: 'driveby',
          origin: [1, 2, 3],
          role: 'driver',
          seat: 0,
          vehicleId: 7,
          weaponName: 'MP5',
        },
        eligible: true,
        identity: 'id',
        intent,
        role: 'driver',
      });
      expect(snapshot.context.origin).not.toBe(context.kind === 'passenger' ? context.origin : null);
    });
  });
});
