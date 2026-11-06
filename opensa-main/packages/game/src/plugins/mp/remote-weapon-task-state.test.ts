import { describe, expect, it } from 'vitest';

import { loadWeaponIndex, lookupWeapon } from '../../weapons/weapon-info';
import {
  decodeWeaponState,
  encodeWeaponState,
  isWeaponAimCameraMode,
  RemoteWeaponTaskState,
} from './remote-weapon-task-state';

const profile = lookupWeapon(loadWeaponIndex(null), 'PISTOL')!;
const ready = encodeWeaponState(17, false);
const reload = encodeWeaponState(16, true);

function state(): RemoteWeaponTaskState {
  const task = new RemoteWeaponTaskState();
  task.receiveFoot(22, 0, false);

  return task;
}

describe('received SA-MP weapon tasks', () => {
  describe('negative cases', () => {
    it('never invents a reload from ammo states, elapsed silence or crouching', () => {
      const task = state();
      for (const clip of [0, 1, 17]) {
        task.receiveAim(encodeWeaponState(clip, false), 1000);
        expect(task.snapshot(1200, profile).reloading).toBe(false);
      }
      task.receiveFoot(22, 1, false);
      expect(task.snapshot(5000, profile)).toMatchObject({ crouching: true, reloading: false });
    });

    it('bounds a missing reload-end packet and does not restart on repeated state 3', () => {
      const task = state();
      task.receiveAim(reload, 1000);
      expect(task.snapshot(1000, profile).reloadRemainingMs).toBe(profile.reloadMs);
      task.receiveAim(reload, 1000 + profile.reloadMs / 2);
      expect(task.snapshot(1000 + profile.reloadMs / 2, profile).reloadRemainingMs).toBe(profile.reloadMs / 2);
      task.receiveAim(reload, 1000 + profile.reloadMs * 2);
      expect(task.snapshot(1000 + profile.reloadMs * 2, profile).reloading).toBe(false);
    });

    it('clears reload and crouch on death, seating, weapon replacement and explicit reload end', () => {
      for (const stop of ['death', 'seat', 'weapon', 'ready'] as const) {
        const task = state();
        task.receiveFoot(22, 1, false);
        task.receiveAim(reload, 1000);
        expect(task.snapshot(1000, profile).reloading).toBe(true);
        if (stop === 'death') task.receiveFoot(22, 1, true);
        if (stop === 'seat') task.suspend();
        if (stop === 'weapon') task.receiveFoot(31, 0, false);
        if (stop === 'ready') task.receiveAim(ready, 1100);
        expect(task.snapshot(1200, profile).reloading).toBe(false);
        if (stop !== 'ready') expect(task.snapshot(1200, profile).crouching).toBe(false);
      }
    });

    it('rejects missing profiles, invalid clocks and aim packets received while suspended', () => {
      const task = new RemoteWeaponTaskState();
      task.receiveAim(reload, 1000);
      expect(task.snapshot(1100, profile).reloading).toBe(false);
      task.receiveFoot(22, 0, false);
      task.receiveAim(reload, NaN);
      expect(task.snapshot(1100, profile).reloading).toBe(false);
      task.receiveAim(reload, 1000);
      expect(task.snapshot(1100, null).reloading).toBe(false);
      expect(task.snapshot(NaN, profile).reloading).toBe(false);
      expect(task.snapshot(900, profile).reloading).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('distinguishes actual native weapon camera modes from follow-ped and nonweapon cameras', () => {
      for (const mode of [4, 0, 3, 6, 46, 999]) expect(isWeaponAimCameraMode(mode)).toBe(false);
      for (const mode of [5, 7, 8, 34, 39, 40, 41, 42, 45, 51, 52, 53, 55, 65])
        expect(isWeaponAimCameraMode(mode)).toBe(true);
    });

    it('encodes native ammo/reload values independently of zoom, preserving all six zoom bits', () => {
      for (const zoom of [0, 35, 63]) {
        for (const [clip, reloading, expected] of [
          [0, false, 0],
          [1, false, 1],
          [17, false, 2],
          [0, true, 3],
        ] as const) {
          const wire = encodeWeaponState(clip, reloading, zoom);
          expect(wire & 63).toBe(zoom);
          expect(decodeWeaponState(wire)).toBe(expected);
        }
      }
    });

    it('starts from the first explicit packet and samples a committed native duration while crouched', () => {
      const task = state();
      task.receiveFoot(22, 1, false);
      task.receiveAim(reload | 35, 1000);
      expect(task.snapshot(1000 + profile.reloadMs / 4, profile)).toEqual({
        crouching: true,
        reloadDurationMs: profile.reloadMs,
        reloading: true,
        reloadRemainingMs: profile.reloadMs * 0.75,
        weaponState: 3,
      });
      expect(
        task.snapshot(1000 + profile.reloadMs / 2, { ...profile, reloadMs: profile.reloadMs * 2 }).reloadDurationMs,
      ).toBe(profile.reloadMs);
      task.receiveAim(ready, 1200);
      task.receiveAim(reload, 2000);
      expect(task.snapshot(2000, profile).reloadRemainingMs).toBe(profile.reloadMs);
      task.receiveFoot(22, 0, false);
      expect(task.snapshot(2100, profile).crouching).toBe(false);
    });
  });
});
