import { describe, expect, it } from 'vitest';

import {
  type CasingBody,
  casingLaunch,
  GUNFIRE_MIN_INTERVAL_MS,
  GunfirePlanner,
  type GunfireShot,
  muzzleFlashScale,
  SHELL_BOUNCE,
  SHELL_LAUNCH_Z_MIN,
  SHELL_RANGE_SQ,
  shellSpecFor,
  stepCasing,
} from './gunfire-plan';
import { GUNSHOT_FX_RANGE_SQ } from './gunshot-fx';

const shot = (overrides: Partial<GunfireShot> = {}): GunfireShot => ({
  cameraPosition: [0, 0, 0],
  direction: [0, 1, 0],
  muzzle: [0, 3, 1],
  origin: [0, 3, 1],
  shooterKey: 'local',
  weaponId: 24,
  ...overrides,
});
const planner = (): GunfirePlanner => new GunfirePlanner(() => 0.5);

describe('shellSpecFor (FireInstantHit arms 0x740c8c-0x740cfc, table 0x741348)', () => {
  describe('negative cases', () => {
    it.each([0, 1, 4, 16, 18, 33, 35, 36, 37, 41, 42, 43, 46, -1, 24.5])('weapon %s ejects no brass', (id) => {
      expect(shellSpecFor(id)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it.each([22, 23, 24, 34])('weapon %i uses the pistol arm (0.2 back, size 0.25)', (id) => {
      expect(shellSpecFor(id)).toMatchObject({ backOffset: 0.2, size: 0.25, throttled: false });
    });

    it.each([25, 27])('weapon %i uses the shotgun arm (0.3 back, size 0.45, red tint)', (id) => {
      expect(shellSpecFor(id)).toMatchObject({ backOffset: 0.3, size: 0.45, tint: [0.6, 0.1, 0.1] });
    });

    it('keeps the sawn-off (26) on the shotgun arm geometry but with the grey tint (only 25/27 turn red)', () => {
      expect(shellSpecFor(26)).toMatchObject({ backOffset: 0.3, size: 0.45, tint: [0.5, 0.5, 0.5] });
    });

    it.each([28, 29, 32])('weapon %i uses the SMG arm (0.2 back, size 0.3)', (id) => {
      expect(shellSpecFor(id)).toMatchObject({ backOffset: 0.2, size: 0.3, throttled: false });
    });

    it.each([30, 31, 38])('weapon %i uses the throttled rifle arm (0.65 back, size 0.25)', (id) => {
      expect(shellSpecFor(id)).toMatchObject({ backOffset: 0.65, size: 0.25, throttled: true });
    });
  });
});

describe('GunfirePlanner', () => {
  describe('negative cases', () => {
    it.each([0, 4, 18, 33, 35, 37, 41, 42, 43])('weapon %i draws nothing at all', (weaponId) => {
      expect(planner().plan(shot({ weaponId }), 0)).toEqual({
        casing: null,
        flash: false,
        light: false,
        position: null,
        smoke: false,
      });
    });

    it('draws nothing without a muzzle or an origin', () => {
      expect(planner().plan(shot({ muzzle: null, origin: null }), 0).position).toBeNull();
    });

    it('draws nothing for a non-finite position', () => {
      expect(planner().plan(shot({ muzzle: [Number.NaN, 0, 0] }), 0).flash).toBe(false);
    });

    it('draws nothing beyond the 625 squared metre gate', () => {
      const far = Math.sqrt(GUNSHOT_FX_RANGE_SQ) + 0.01;

      expect(planner().plan(shot({ muzzle: [0, far, 0] }), 0).flash).toBe(false);
    });

    it('collapses repeats from one shooter inside the pull window (shotgun pellets)', () => {
      const p = planner();
      p.plan(shot({ weaponId: 25 }), 1000);

      expect(p.plan(shot({ weaponId: 25 }), 1000 + GUNFIRE_MIN_INTERVAL_MS - 1).flash).toBe(false);
    });

    it('ejects no brass beyond 10 m, but still flashes', () => {
      const plan = planner().plan(shot({ muzzle: [0, Math.sqrt(SHELL_RANGE_SQ) + 0.5, 1] }), 0);

      expect(plan.flash).toBe(true);
      expect(plan.casing).toBeNull();
    });

    it('ejects no brass without a shot direction', () => {
      expect(planner().plan(shot({ direction: null }), 0).casing).toBeNull();
    });

    it('ejects no brass for a zero direction', () => {
      expect(planner().plan(shot({ direction: [0, 0, 0] }), 0).casing).toBeNull();
    });

    it('ejects no brass for a weapon without a brass arm (country rifle 33 draws nothing anyway)', () => {
      expect(planner().plan(shot({ weaponId: 33 }), 0).casing).toBeNull();
    });

    it('ejects brass on only every other shot of a fast rifle (global alternation byte 0xc8a80c)', () => {
      const p = planner();
      const fast = (ms: number): boolean =>
        p.plan(shot({ fireDelayMs: 12, shooterKey: 'a', weaponId: 38 }), ms).casing !== null;

      expect([fast(0), fast(100), fast(200), fast(300)]).toEqual([false, true, false, true]);
    });
  });

  describe('positive cases', () => {
    it('plans flash, light, smoke and brass for a near pistol shot at the model muzzle', () => {
      const plan = planner().plan(shot(), 0);

      expect(plan).toMatchObject({ flash: true, light: true, position: [0, 3, 1], smoke: true });
      expect(plan.casing).not.toBeNull();
    });

    it('falls back to the shot origin when the model has no muzzle', () => {
      expect(planner().plan(shot({ muzzle: null, origin: [5, 6, 7] }), 0).position).toEqual([5, 6, 7]);
    });

    it('draws exactly at the gate distance', () => {
      expect(planner().plan(shot({ muzzle: [0, Math.sqrt(GUNSHOT_FX_RANGE_SQ), 0] }), 0).flash).toBe(true);
    });

    it('allows the next pull once the window has passed', () => {
      const p = planner();
      p.plan(shot(), 1000);

      expect(p.plan(shot(), 1000 + GUNFIRE_MIN_INTERVAL_MS).flash).toBe(true);
    });

    it('keeps shooters independent', () => {
      const p = planner();
      p.plan(shot({ shooterKey: 1 }), 1000);

      expect(p.plan(shot({ shooterKey: 2 }), 1000).flash).toBe(true);
    });

    it('forgets a shooter on request', () => {
      const p = planner();
      p.plan(shot({ shooterKey: 1 }), 1000);
      p.forget(1);

      expect(p.plan(shot({ shooterKey: 1 }), 1001).flash).toBe(true);
    });

    it('ejects brass every shot for a slow rifle (>= 50 ms) and an unknown cadence', () => {
      const p = planner();

      expect(p.plan(shot({ fireDelayMs: 50, weaponId: 30 }), 0).casing).not.toBeNull();
      expect(p.plan(shot({ weaponId: 30 }), 100).casing).not.toBeNull();
    });

    it('ejects shotgun brass for every trigger pull', () => {
      expect(planner().plan(shot({ weaponId: 25 }), 0).casing?.spec.tint).toEqual([0.6, 0.1, 0.1]);
    });
  });
});

describe('casingLaunch', () => {
  describe('negative cases', () => {
    it('returns null for a zero or non-finite direction', () => {
      const spec = shellSpecFor(24)!;

      expect(casingLaunch([0, 0, 0], [0, 0, 0], spec, () => 0)).toBeNull();
      expect(casingLaunch([0, 0, 0], [Number.NaN, 0, 0], spec, () => 0)).toBeNull();
    });

    it('never launches downward or straight up beyond the authored range', () => {
      const spec = shellSpecFor(24)!;
      const low = casingLaunch([0, 0, 0], [0, 1, 0], spec, () => 0)!;
      const high = casingLaunch([0, 0, 0], [0, 1, 0], spec, () => 0.999999)!;

      expect(low.velocity[2]).toBeCloseTo(SHELL_LAUNCH_Z_MIN, 6);
      expect(high.velocity[2]).toBeLessThan(1.6);
    });
  });

  describe('positive cases', () => {
    it('spawns behind the muzzle by the arm offset and throws to the right of the shot', () => {
      const launch = casingLaunch([10, 10, 5], [0, 1, 0], shellSpecFor(30)!, () => 0.5)!;

      expect(launch.position).toEqual([10, 10 - 0.65, 5]);
      expect(launch.velocity[0]).toBeCloseTo(1, 9);
      expect(launch.velocity[1]).toBeCloseTo(0, 9);
      expect(launch.velocity[2]).toBeCloseTo(1, 9); // 0.5 * 1.2 + 0.4
    });

    it('mirrors the right vector when facing +X', () => {
      const launch = casingLaunch([0, 0, 0], [1, 0, 0], shellSpecFor(24)!, () => 0)!;

      expect(launch.velocity[0]).toBeCloseTo(0, 9);
      expect(launch.velocity[1]).toBeCloseTo(-1, 9);
    });

    it('uses a fixed right for a vertical shot', () => {
      expect(casingLaunch([0, 0, 0], [0, 0, 1], shellSpecFor(24)!, () => 0)!.velocity.slice(0, 2)).toEqual([1, 0]);
    });
  });
});

describe('stepCasing', () => {
  const body = (z: number, vz: number): CasingBody => ({
    ageS: 0,
    floorZ: 0,
    position: [0, 0, z],
    resting: false,
    velocity: [1, 0, vz],
  });

  describe('negative cases', () => {
    it('never sinks below the floor', () => {
      const b = body(0.2, -10);
      for (let i = 0; i < 200; i += 1) stepCasing(b, 1 / 120);

      expect(b.position[2]).toBeGreaterThanOrEqual(0);
    });

    it('does not move once at rest, but keeps aging', () => {
      const b = { ...body(0, 0), resting: true };
      stepCasing(b, 0.1);
      stepCasing(b, 0.1);

      expect(b.position).toEqual([0, 0, 0]);
      expect(b.ageS).toBeCloseTo(0.2, 9);
    });
  });

  describe('positive cases', () => {
    it('falls under -20 m/s^2', () => {
      const b = body(10, 0);
      stepCasing(b, 0.1);

      expect(b.velocity[2]).toBeCloseTo(-2, 9);
    });

    it('bounces with 0.81 restitution and 0.8 horizontal speed multiplier', () => {
      const b = body(0.01, -5);
      stepCasing(b, 0.01);

      expect(b.position[2]).toBe(0);
      expect(b.velocity[2]).toBeCloseTo(5.2 * SHELL_BOUNCE, 6);
      expect(b.velocity[0]).toBeCloseTo(0.8, 9);
    });

    it('eventually settles', () => {
      const b = body(1, 2);
      for (let i = 0; i < 600 && !b.resting; i += 1) stepCasing(b, 1 / 120);

      expect(b.resting).toBe(true);
    });
  });
});

describe('muzzleFlashScale (gunflash SIZEX keys)', () => {
  describe('negative cases', () => {
    it.each([-0.1, 1, 1.5, Number.NaN])('is 0 outside [0, 1): %s', (u) => {
      expect(muzzleFlashScale(u)).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('ramps 0 -> 1 by 5 %, holds to 45 %, falls to 0 at 100 %', () => {
      expect(muzzleFlashScale(0)).toBe(0);
      expect(muzzleFlashScale(0.025)).toBeCloseTo(0.5, 9);
      expect(muzzleFlashScale(0.05)).toBe(1);
      expect(muzzleFlashScale(0.3)).toBe(1);
      expect(muzzleFlashScale(0.725)).toBeCloseTo(0.5, 9);
    });
  });
});
