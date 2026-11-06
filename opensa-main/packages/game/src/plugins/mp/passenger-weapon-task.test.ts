import { describe, expect, it } from 'vitest';

import { loadWeaponIndex, lookupWeapon } from '../../weapons/weapon-info';
import { encodeWeaponState, RemoteWeaponTaskState } from './remote-weapon-task-state';

const profile = lookupWeapon(loadWeaponIndex(null), 'MP5')!;
const reload = encodeWeaponState(12, true);

describe('received passenger driveby weapon tasks', () => {
  describe('negative cases', () => {
    it.each([0, 22, 24, 30, 31])('ignores unsupported passenger weapon %i', (weaponId) => {
      const task = new RemoteWeaponTaskState();
      task.receivePassenger(weaponId, true, false, '12:3:1');
      task.receiveAim(reload, 1000);
      expect(task.snapshot(1100, profile).reloading).toBe(false);
    });

    it.each(['vehicle', 'generation', 'seat', 'weapon', 'death', 'release', 'foot', 'dispose'] as const)(
      'clears a committed received task on %s boundary',
      (boundary) => {
        const task = new RemoteWeaponTaskState();
        task.receivePassenger(29, true, false, '12:3:1');
        task.receiveAim(reload, 1000);
        expect(task.snapshot(1100, profile).reloading).toBe(true);
        if (boundary === 'vehicle') task.receivePassenger(29, true, false, '13:3:1');
        if (boundary === 'generation') task.receivePassenger(29, true, false, '12:4:1');
        if (boundary === 'seat') task.receivePassenger(29, true, false, '12:3:2');
        if (boundary === 'weapon') task.receivePassenger(28, true, false, '12:3:1');
        if (boundary === 'death') task.receivePassenger(29, true, true, '12:3:1');
        if (boundary === 'release') task.receivePassenger(29, false, false, '12:3:1');
        if (boundary === 'foot') task.receiveFoot(29, 0, false);
        if (boundary === 'dispose') task.suspend();
        expect(task.snapshot(1100, profile)).toMatchObject({ crouching: false, reloading: false });
      },
    );

    it('does not reuse an on-foot reload in the passenger task, or extend the received deadline', () => {
      const task = new RemoteWeaponTaskState();
      task.receiveFoot(29, 1, false);
      task.receiveAim(reload, 1000);
      task.receivePassenger(29, true, false, '12:3:1');
      expect(task.snapshot(1000, profile).reloading).toBe(false);
      task.receiveAim(reload, 1000);
      const end = 1000 + profile.reloadMs;
      task.receivePassenger(29, true, false, '12:3:1');
      task.receiveAim(reload, end - 1);
      expect(task.snapshot(end, profile).reloading).toBe(false);
    });
  });

  describe('positive cases', () => {
    it.each([28, 29, 32])('accepts actual203 reload for supported211 weapon %i without enabling crouch', (weaponId) => {
      const task = new RemoteWeaponTaskState();
      task.receivePassenger(weaponId, true, false, '12:3:1');
      task.receiveAim(reload, 1000);
      expect(task.snapshot(1100, profile)).toMatchObject({
        crouching: false,
        reloadDurationMs: profile.reloadMs,
        reloading: true,
        reloadRemainingMs: profile.reloadMs - 100,
      });
      task.receiveAim(encodeWeaponState(30, false), 1200);
      expect(task.snapshot(1200, profile).reloading).toBe(false);
    });
  });
});
