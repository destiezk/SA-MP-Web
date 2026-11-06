import { describe, expect, it } from 'vitest';

import { LocalWeaponTaskSync } from './local-weapon-task-sync';

const READY = { aiming: false, clip: 17, enabled: true, reloading: false, weaponId: 22 };

describe('LocalWeaponTaskSync', () => {
  describe('negative cases', () => {
    it('does not broadcast idle, unarmed or disabled input as a reload', () => {
      const sync = new LocalWeaponTaskSync();
      expect(sync.update(READY, 0)).toBeNull();
      expect(sync.update({ ...READY, aiming: true, weaponId: 0 }, 30)).toBeNull();
      expect(sync.update({ ...READY, enabled: false, reloading: true }, 60)).toBeNull();
      expect(sync.update({ ...READY, aiming: true }, NaN)).toBeNull();
    });

    it('paces unchanged state but does not delay reload and clip-boundary transitions', () => {
      const sync = new LocalWeaponTaskSync();
      const aim = { ...READY, aiming: true };
      expect(sync.update(aim, 0)).not.toBeNull();
      expect(sync.update(aim, 29)).toBeNull();
      expect(sync.update(aim, 30)).not.toBeNull();
      expect(sync.update({ ...aim, clip: 1 }, 31)?.zoomWeaponState).toBe(64);
      expect(sync.update({ ...aim, clip: 0, reloading: true }, 32)?.zoomWeaponState).toBe(192);
    });
  });

  describe('positive cases', () => {
    it('reports the native camera and all four ammunition states', () => {
      const sync = new LocalWeaponTaskSync();
      expect(sync.update({ ...READY, aiming: true }, 0)).toEqual({ camMode: 53, zoomWeaponState: 128 });
      expect(sync.update({ ...READY, aiming: true, clip: 1 }, 1)?.zoomWeaponState).toBe(64);
      expect(sync.update({ ...READY, aiming: true, clip: 0 }, 2)?.zoomWeaponState).toBe(0);
      expect(sync.update({ ...READY, reloading: true }, 3)).toEqual({ camMode: 4, zoomWeaponState: 192 });
    });

    it('sends released-aim reload progress and exactly one ready-state completion', () => {
      const sync = new LocalWeaponTaskSync();
      expect(sync.update({ ...READY, reloading: true }, 0)?.zoomWeaponState).toBe(192);
      expect(sync.update({ ...READY, reloading: true }, 30)?.zoomWeaponState).toBe(192);
      expect(sync.update(READY, 31)).toEqual({ camMode: 4, zoomWeaponState: 128 });
      expect(sync.update(READY, 61)).toBeNull();
    });

    it('clears an active task on disable/holster and starts a later new task without a stale timer', () => {
      const sync = new LocalWeaponTaskSync();
      sync.update({ ...READY, reloading: true }, 0);
      expect(sync.update({ ...READY, enabled: false, reloading: true }, 1)?.zoomWeaponState).toBe(128);
      expect(sync.update({ ...READY, enabled: false }, 31)).toBeNull();
      expect(sync.update({ ...READY, aiming: true }, 32)?.camMode).toBe(53);
      expect(sync.update({ ...READY, clip: 0, weaponId: 0 }, 33)?.zoomWeaponState).toBe(0);
      expect(sync.update(READY, 34)).toBeNull();
    });
  });
});

describe('LocalWeaponTaskSync in a vehicle', () => {
  describe('negative cases', () => {
    it('keeps camera mode 53 on foot and the idle mode 4 in a vehicle without aim', () => {
      expect(new LocalWeaponTaskSync().update({ ...READY, aiming: true, inVehicle: false }, 0)?.camMode).toBe(53);
      expect(new LocalWeaponTaskSync().update({ ...READY, inVehicle: true, reloading: true }, 0)?.camMode).toBe(4);
      expect(
        new LocalWeaponTaskSync().update({ ...READY, aiming: true, enabled: false, inVehicle: true }, 0),
      ).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('reports MODE_AIMWEAPON_FROMCAR (55) while aiming seated', () => {
      const sync = new LocalWeaponTaskSync();
      expect(sync.update({ ...READY, aiming: true, inVehicle: true }, 0)).toEqual({
        camMode: 55,
        zoomWeaponState: 128,
      });
      expect(sync.update({ ...READY, aiming: true, inVehicle: false }, 1)?.camMode).toBe(53);
    });
  });
});
