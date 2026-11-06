import { describe, expect, it } from 'vitest';

import { GunfirePlanner } from '../../weapons/gunfire-plan';
import { remoteBulletShot } from './remote-bullet-fx';

const context = { cameraPosition: [0, 0, 0] as [number, number, number], muzzle: null, playerId: 7 };
const data = (weaponId: number, to = { x: 0, y: 10, z: 1 }) => ({
  HitPos: to,
  Origin: { x: 0, y: 2, z: 1 },
  WeaponID: weaponId,
});

describe('remoteBulletShot', () => {
  describe('negative cases', () => {
    it('gives no direction when HitPos equals Origin or is non-finite', () => {
      expect(remoteBulletShot(data(24, { x: 0, y: 2, z: 1 }), context).direction).toBeNull();
      expect(remoteBulletShot(data(24, { x: Number.NaN, y: 0, z: 0 }), context).direction).toBeNull();
    });

    it('draws nothing for a non-firearm weapon relayed through 206', () => {
      const plan = new GunfirePlanner(() => 0.5).plan(remoteBulletShot(data(4), context), 0);

      expect(plan.position).toBeNull();
    });

    it('draws nothing for a remote shooter beyond 25 m of the camera', () => {
      const far = { ...context, cameraPosition: [0, 100, 0] as [number, number, number] };

      expect(new GunfirePlanner(() => 0.5).plan(remoteBulletShot(data(24), far), 0).flash).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('maps the decoded fields: origin, Origin -> HitPos direction, weapon id and player key', () => {
      expect(remoteBulletShot(data(31), { ...context, fireDelayMs: 100, groundZ: 0 })).toEqual({
        cameraPosition: [0, 0, 0],
        direction: [0, 8, 0],
        fireDelayMs: 100,
        groundZ: 0,
        muzzle: null,
        origin: [0, 2, 1],
        shooterKey: 7,
        weaponId: 31,
      });
    });

    it('plans flash, smoke and brass for a remote Deagle shot, anchored at Origin without a model muzzle', () => {
      const plan = new GunfirePlanner(() => 0.5).plan(remoteBulletShot(data(24), context), 0);

      expect(plan).toMatchObject({ flash: true, light: true, position: [0, 2, 1], smoke: true });
      expect(plan.casing?.position).toEqual([0, 2 - 0.2, 1]);
    });

    it('prefers the authored model muzzle over Origin', () => {
      const plan = new GunfirePlanner(() => 0.5).plan(remoteBulletShot(data(24), { ...context, muzzle: [1, 1, 1] }), 0);

      expect(plan.position).toEqual([1, 1, 1]);
    });
  });
});
