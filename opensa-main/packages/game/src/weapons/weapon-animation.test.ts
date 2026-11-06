import { describe, expect, it } from 'vitest';

import { type WeaponAnimationInput, WeaponAnimationPresentation } from './weapon-animation';
import { resolveWeaponAnimationGroup } from './weapon-animation-mapping';
import { loadWeaponIndex, lookupWeapon } from './weapon-info';
import { WeaponSlotState } from './weapon-state';

const info = lookupWeapon(loadWeaponIndex(null), 'PISTOL')!;
const input: WeaponAnimationInput = {
  acceptedShotSequence: 0,
  aiming: true,
  enabled: true,
  info,
  lastAcceptedShotMs: null,
  nowMs: 1000,
  reloadDurationMs: 1000,
  reloading: false,
  reloadRemainingMs: 0,
  weaponName: 'PISTOL',
};
const durations = (clip: string): number => (clip.includes('reload') ? 2 : 1.5);

describe('native weapon animation groups', () => {
  describe('negative cases', () => {
    it('does not invent unknown banks or pump/minigun reload associations', () => {
      expect(resolveWeaponAnimationGroup('missing')).toBeNull();
      expect(resolveWeaponAnimationGroup('toString')).toBeNull();
      expect(resolveWeaponAnimationGroup('__proto__')).toBeNull();
      expect(resolveWeaponAnimationGroup('shotgun')?.reload).toBeNull();
      expect(resolveWeaponAnimationGroup('flame')?.reload).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('maps association variants to original bank and fire/reload names', () => {
      expect(resolveWeaponAnimationGroup('colt_cop')).toMatchObject({ bank: 'colt45.ifp', fire: 'colt45_fire_2hands' });
      expect(resolveWeaponAnimationGroup('sawnoffpro')).toMatchObject({
        bank: 'colt45.ifp',
        crouchFire: '2guns_crouchfire',
        reload: 'sawnoff_reload',
      });
      expect(resolveWeaponAnimationGroup('riflebad')).toMatchObject({
        bank: 'rifle.ifp',
        fire: 'rifle_fire_poor',
        reload: 'rifle_load',
      });
      expect(resolveWeaponAnimationGroup('SNIPER')?.bank).toBe('rifle.ifp');
    });
  });
});

describe('WeaponAnimationPresentation', () => {
  describe('negative cases', () => {
    it('does not use duck associations or timing without native CROUCHFIRE', () => {
      const presentation = new WeaponAnimationPresentation();
      const standing = { ...info, crouchFireSeconds: NaN, flags: info.flags & ~0x2000 };
      expect(presentation.update({ ...input, crouching: true, info: standing }, durations)).toMatchObject({
        clip: 'colt45_fire',
        crouching: false,
        mode: 'aim',
        time: info.loopStartSeconds,
      });
    });

    it('reports an unavailable crouch clip rather than sampling a standing fire pose', () => {
      const presentation = new WeaponAnimationPresentation();
      expect(
        presentation.update({ ...input, crouching: true }, (clip) => (clip.includes('crouch') ? 0 : 2)),
      ).toMatchObject({ clip: 'colt45_crouchfire', crouching: true, loaded: false, mode: 'missing' });
    });

    it('does not transfer a standing shot tail across entering or leaving duck', () => {
      const presentation = new WeaponAnimationPresentation();
      const shot = { ...input, acceptedShotSequence: 1, lastAcceptedShotMs: 1000 };
      expect(presentation.update(shot, durations).mode).toBe('fire');
      expect(presentation.update({ ...shot, crouching: true, nowMs: 1010 }, durations)).toMatchObject({
        clip: 'colt45_crouchfire',
        mode: 'aim',
      });
      expect(presentation.update({ ...shot, crouching: false, nowMs: 1020 }, durations)).toMatchObject({
        clip: 'colt45_fire',
        mode: 'aim',
      });
    });

    it('consumes crouched shots across suspension without replaying a fire or reload pose', () => {
      const presentation = new WeaponAnimationPresentation();
      const shot = { ...input, acceptedShotSequence: 1, crouching: true, lastAcceptedShotMs: 1000 };
      expect(presentation.update(shot, durations, true)).toMatchObject({ crouching: false, mode: 'idle' });
      expect(presentation.update({ ...shot, nowMs: 1010 }, durations)).toMatchObject({
        crouching: true,
        mode: 'aim',
      });
    });

    it('does not evaluate invalid crouch timing or invalid reload clocks', () => {
      const presentation = new WeaponAnimationPresentation();
      expect(
        presentation.update({ ...input, crouching: true, info: { ...info, crouchFireSeconds: NaN } }, durations),
      ).toMatchObject({ loaded: false, mode: 'missing', time: 0 });
      expect(presentation.update({ ...input, reloadDurationMs: NaN, reloading: true }, durations)).toMatchObject({
        clip: 'colt45_reload',
        mode: 'reload',
        time: 0,
      });
    });

    it('keeps missing clips explicit and does not defer an old shot until its bank arrives', () => {
      const presentation = new WeaponAnimationPresentation();
      expect(presentation.update(input, () => 0)).toMatchObject({ loaded: false, mode: 'missing' });
      presentation.update({ ...input, acceptedShotSequence: 1, lastAcceptedShotMs: 1000 }, () => 0);
      expect(
        presentation.update({ ...input, acceptedShotSequence: 1, lastAcceptedShotMs: 1000, nowMs: 3000 }, durations),
      ).toMatchObject({ mode: 'aim', time: info.loopStartSeconds });
    });

    it('consumes disabled/scripted shots, clears on holster and never replays them when control resumes', () => {
      const presentation = new WeaponAnimationPresentation();
      presentation.update({ ...input, acceptedShotSequence: 1, enabled: false, lastAcceptedShotMs: 1000 }, durations);
      expect(
        presentation.update({ ...input, acceptedShotSequence: 1, lastAcceptedShotMs: 1000, nowMs: 1020 }, durations)
          .mode,
      ).toBe('aim');
      expect(presentation.update(input, durations, true).mode).toBe('idle');
      expect(presentation.update(null, durations).clip).toBeNull();
    });

    it('rejects invalid native timing rather than evaluating a NaN pose', () => {
      const presentation = new WeaponAnimationPresentation();
      expect(presentation.update({ ...input, info: { ...info, fireSeconds: NaN } }, durations)).toMatchObject({
        loaded: false,
        mode: 'missing',
        time: 0,
      });
    });

    it('does not replay a previous weapon shot after switching groups', () => {
      const presentation = new WeaponAnimationPresentation();
      presentation.update({ ...input, acceptedShotSequence: 1, lastAcceptedShotMs: 1000 }, durations);
      const other = lookupWeapon(loadWeaponIndex(null), 'MP5')!;
      expect(
        presentation.update(
          { ...input, acceptedShotSequence: 1, info: other, lastAcceptedShotMs: 1000, nowMs: 1010, weaponName: 'MP5' },
          durations,
        ).mode,
      ).toBe('aim');
    });
  });

  describe('positive cases', () => {
    it('samples the native MP5 crouch fire event instead of its standing event', () => {
      const presentation = new WeaponAnimationPresentation();
      const mp5 = lookupWeapon(loadWeaponIndex(null), 'MP5')!;
      const crouched = { ...input, crouching: true, info: mp5, weaponName: 'MP5' };
      expect(presentation.update(crouched, durations)).toMatchObject({
        clip: 'uzi_crouchfire',
        crouching: true,
        mode: 'aim',
        time: mp5.crouchLoopStartSeconds,
      });
      const shot = presentation.update(
        { ...crouched, acceptedShotSequence: 1, lastAcceptedShotMs: 1000, nowMs: 1030 },
        durations,
      );
      expect(shot.mode).toBe('fire');
      expect(shot.time).toBeCloseTo(mp5.crouchFireSeconds + 0.03);
      expect(shot.time).not.toBeCloseTo(mp5.fireSeconds + 0.03);
    });

    it('uses the native crouch reload association at the same committed reload progress', () => {
      const presentation = new WeaponAnimationPresentation();
      expect(
        presentation.update({ ...input, crouching: true, reloading: true, reloadRemainingMs: 750 }, durations),
      ).toMatchObject({ clip: 'colt45_crouchreload', crouching: true, mode: 'reload', time: 0.5 });
      const standing = presentation.update({ ...input, reloading: true, reloadRemainingMs: 700 }, durations);
      expect(standing).toMatchObject({
        clip: 'colt45_reload',
        crouching: false,
        mode: 'reload',
      });
      expect(standing.time).toBeCloseTo(0.6);
    });

    it('repeats the native twin reload association twice across its existing duration', () => {
      const presentation = new WeaponAnimationPresentation();
      const pro = { ...info, animGroup: 'colt45pro', clip: 34, flags: 0x3833, reloadMs: 2000 };
      const reload = { ...input, crouching: true, info: pro, reloadDurationMs: 2000, reloading: true };
      for (const [remaining, expectedTime] of [
        [2000, 0],
        [1750, 0.5],
        [1250, 1.5],
        [1000, 0],
        [750, 0.5],
        [250, 1.5],
        [0, 2],
      ]) {
        expect(presentation.update({ ...reload, reloadRemainingMs: remaining }, durations)).toMatchObject({
          clip: 'colt45_crouchreload',
          mode: 'reload',
          time: expectedTime,
        });
      }
      expect(presentation.update({ ...reload, reloading: false }, durations)).toMatchObject({
        clip: '2guns_crouchfire',
        mode: 'aim',
        time: pro.crouchLoopStartSeconds,
      });
    });

    it('finishes an accepted final-shot tail before reload without moving the ammo deadline', () => {
      const presentation = new WeaponAnimationPresentation();
      const slot = new WeaponSlotState(info);
      slot.grant(info.clip + 4);
      let nowMs = 1000;
      for (let shot = 0; shot < info.clip; shot++) {
        expect(slot.fire(nowMs)).toBe('fired');
        if (shot < info.clip - 1) nowMs += info.fireDelayMs;
      }
      const finalShotMs = nowMs;
      const reload = slot.reloadState(nowMs)!;
      const finalShot = {
        ...input,
        acceptedShotSequence: info.clip,
        lastAcceptedShotMs: finalShotMs,
        nowMs,
        reloadDurationMs: reload.durationMs,
        reloading: true,
        reloadRemainingMs: reload.remainingMs,
      };
      expect(presentation.update(finalShot, durations).mode).toBe('fire');
      nowMs += 400;
      expect(
        presentation.update({ ...finalShot, nowMs, reloadRemainingMs: slot.reloadState(nowMs)!.remainingMs }, durations)
          .mode,
      ).toBe('reload');
      expect(slot.reloadState(nowMs)!.endsAtMs).toBe(finalShotMs + info.reloadMs);
      slot.update(finalShotMs + info.reloadMs - 1);
      expect(slot.clip).toBe(0);
      slot.update(finalShotMs + info.reloadMs);
      expect(slot.clip).toBe(4);
      expect(slot.reserve).toBe(0);
      expect(
        presentation.update({ ...finalShot, nowMs: finalShotMs + info.reloadMs, reloading: false }, durations),
      ).toMatchObject({ clip: 'colt45_fire', mode: 'aim', time: info.loopStartSeconds });
    });

    it('holds the native fire loop start and restarts only on accepted shot sequence changes', () => {
      const presentation = new WeaponAnimationPresentation();
      expect(presentation.update(input, durations)).toMatchObject({
        clip: 'colt45_fire',
        mode: 'aim',
        time: info.loopStartSeconds,
      });
      expect(
        presentation.update({ ...input, acceptedShotSequence: 1, lastAcceptedShotMs: 1000, nowMs: 1050 }, durations),
      ).toMatchObject({ mode: 'fire', time: info.fireSeconds + 0.05 });
      expect(
        presentation.update({ ...input, acceptedShotSequence: 2, lastAcceptedShotMs: 1100, nowMs: 1110 }, durations)
          .time,
      ).toBeCloseTo(info.fireSeconds + 0.01);
    });

    it('samples the actual reload progress against clip duration without altering its gameplay deadline', () => {
      const presentation = new WeaponAnimationPresentation();
      expect(presentation.update({ ...input, reloading: true, reloadRemainingMs: 750 }, durations)).toMatchObject({
        clip: 'colt45_reload',
        mode: 'reload',
        time: 0.5,
      });
      expect(presentation.update({ ...input, reloading: false }, durations).mode).toBe('aim');
    });
  });
});
