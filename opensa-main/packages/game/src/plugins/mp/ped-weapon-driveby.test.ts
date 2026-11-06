import { AnimationClip, Bone, Group, Quaternion, QuaternionKeyframeTrack, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import type { PedWeaponVisualInput } from './ped-weapon-visual';

import { loadWeaponIndex, lookupWeapon } from '../../weapons/weapon-info';
import { passengerDriveByClip, PedWeaponVisual } from './ped-weapon-visual';

const profile = lookupWeapon(loadWeaponIndex(null), 'MP5')!;

function fixture(): {
  clips: Map<string, AnimationClip>;
  hand: Bone;
  input: PedWeaponVisualInput;
  leg: Bone;
  model: Group;
  pelvis: Bone;
  upper: Bone;
  visual: PedWeaponVisual;
} {
  const scene = new Group();
  const ped = new Group();
  scene.add(ped);
  const add = (id: number, parent: Bone | Group): Bone => {
    const bone = new Bone();
    bone.name = `bone-${id}`;
    bone.userData.hanimId = id;
    parent.add(bone);

    return bone;
  };
  const pelvis = add(1, ped);
  const spine = add(2, pelvis);
  const upper = add(22, spine);
  const fore = add(23, upper);
  const hand = add(24, fore);
  const leg = add(41, pelvis);
  const track = (bone: Bone, angle: number): QuaternionKeyframeTrack => {
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), angle).toArray();

    return new QuaternionKeyframeTrack(`${bone.name}.quaternion`, [0, 1], [...q, ...q]);
  };
  const clips = new Map(
    ['gang_drivebylhs', 'gang_drivebyrhs'].map((name) => [
      name,
      new AnimationClip(name, 1, [track(pelvis, 2), track(leg, 2), track(upper, name.endsWith('lhs') ? -0.6 : 0.7)]),
    ]),
  );
  const model = new Group();
  model.userData.nativeWeapon = { forwardAxis: [1, 0, 0], modelId: 353, modelName: 'mp5lng' };
  const visual = new PedWeaponVisual(
    ped,
    scene,
    () => {
      const flash = new Group();
      flash.name = 'gunflash';
      flash.position.set(2, 3, 4);
      model.add(flash);

      return Promise.resolve({ dispose: () => undefined, object: model });
    },
    clips,
  );
  const input: PedWeaponVisualInput = {
    aiming: false,
    direction: new Vector3(1, 0, 0),
    driveByIdentity: '12:3:1',
    driveBySide: 'right',
    driveBySinceMs: 1000,
    lastShotMs: null,
    nowMs: 1250,
    profile,
    seatRole: 'passenger',
    shotSequence: 0,
    visible: true,
    weaponId: 29,
  };

  return { clips, hand, input, leg, model, pelvis, upper, visual };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

describe('native passenger upper body presentation', () => {
  describe('negative cases', () => {
    it.each(['driver', 'unsupported', 'missing', 'hidden', 'identity', 'clock'] as const)(
      'does not apply a driveby overlay for %s',
      (mode) => {
        const f = fixture();
        if (mode === 'missing') f.clips.clear();
        f.visual.update(
          {
            ...f.input,
            ...(mode === 'driver' ? { seatRole: 'driver' } : {}),
            ...(mode === 'unsupported' ? { weaponId: 22 } : {}),
            ...(mode === 'hidden' ? { visible: false } : {}),
            ...(mode === 'identity' ? { driveByIdentity: '' } : {}),
            ...(mode === 'clock' ? { driveBySinceMs: NaN } : {}),
          },
          true,
        );
        expect(f.upper.quaternion.angleTo(new Quaternion())).toBeLessThan(1e-7);
        expect(f.visual.snapshot().heldWeapon.status).toBe('hidden');
        expect(f.visual.muzzlePosition()).toBeNull();
        f.visual.dispose();
      },
    );

    it('requires model-loader direction provenance and never guesses a muzzle axis', async () => {
      const f = fixture();
      f.visual.update(f.input);
      await settle();
      for (const metadata of [
        undefined,
        { forwardAxis: [1, 0, 0], modelId: 22 },
        { forwardAxis: [0, 0, 0], modelId: 353 },
        { forwardAxis: [NaN, 0, 0], modelId: 353 },
      ]) {
        f.model.userData.nativeWeapon = metadata;
        expect(f.visual.muzzlePosition()).not.toBeNull();
        expect(f.visual.muzzlePose()).toBeNull();
      }
      f.model.getObjectByName('gunflash')!.removeFromParent();
      expect(f.visual.muzzlePosition()).toBeNull();
      f.visual.dispose();
    });

    it('does not claim a missing/invalid authored clip or muzzle', () => {
      const f = fixture();
      expect(f.visual.muzzlePosition()).toBeNull();
      expect(passengerDriveByClip('left', new Map())).toBeNull();
      expect(passengerDriveByClip('left', new Map([['gang_drivebylhs', new AnimationClip('bad', 0, [])]]))).toBeNull();
      f.visual.dispose();
    });
  });

  describe('positive cases', () => {
    it('keeps seated pelvis/legs unchanged for repeated native side clips and restores upper pose on release', () => {
      const f = fixture();
      f.pelvis.rotation.x = 0.3;
      f.leg.rotation.y = -0.4;
      const pelvis = f.pelvis.quaternion.clone();
      const leg = f.leg.quaternion.clone();
      for (const side of ['left', 'right'] as const) {
        const expected = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), side === 'left' ? -0.6 : 0.7);
        for (let frame = 0; frame < 30; frame++) {
          f.visual.restore();
          f.visual.update({ ...f.input, aiming: true, driveBySide: side, nowMs: 1250 + frame * 16 }, true);
          expect(f.upper.quaternion.angleTo(expected)).toBeLessThan(1e-7);
          expect(f.visual.snapshot().aimIK.applied).toBe(false);
          expect(f.visual.snapshot().passengerDriveBy).toMatchObject({
            clip: side === 'left' ? 'gang_drivebylhs' : 'gang_drivebyrhs',
            side,
          });
          expect(f.pelvis.quaternion.angleTo(pelvis)).toBeLessThan(1e-7);
          expect(f.leg.quaternion.angleTo(leg)).toBeLessThan(1e-7);
        }
      }
      f.visual.restore();
      f.visual.update({ ...f.input, driveBySide: null }, true);
      expect(f.upper.quaternion.angleTo(new Quaternion())).toBeLessThan(1e-7);
      expect(f.visual.snapshot().heldWeapon.status).toBe('hidden');
      f.visual.dispose();
    });

    it('holds the supplied-image aim marker, plays a bounded actual206 segment and rejects old identity/foot shots', () => {
      const f = fixture();
      f.visual.update(f.input, true);
      expect(f.visual.snapshot().passengerDriveBy?.time).toBeCloseTo(0.26669999957084656, 8);
      f.visual.restore();
      f.visual.update({ ...f.input, lastShotMs: 1200, shotSequence: 1 }, true);
      expect(f.visual.snapshot().passengerDriveBy?.time).toBeCloseTo(0.35000001192092896, 8);
      f.visual.restore();
      f.visual.update({ ...f.input, lastShotMs: 1200, nowMs: 1350, shotSequence: 1 }, true);
      expect(f.visual.snapshot().passengerDriveBy?.time).toBeCloseTo(0.26669999957084656, 8);
      f.visual.restore();
      f.visual.update({ ...f.input, lastShotMs: 1100, nowMs: 2450, shotSequence: 1 }, true);
      expect(f.visual.snapshot().passengerDriveBy?.time).toBeCloseTo(0.26669999957084656, 8);
      f.visual.restore();
      f.visual.update(
        { ...f.input, driveByIdentity: '12:4:1', driveBySinceMs: 2500, lastShotMs: 1100, nowMs: 2600, shotSequence: 1 },
        true,
      );
      expect(f.visual.snapshot().passengerDriveBy?.time).toBeCloseTo(0.26669999957084656, 8);
      f.visual.dispose();
    });

    it('reports only the real loaded gunflash position and follows its actual animated hand', async () => {
      const f = fixture();
      f.visual.update(f.input);
      await settle();
      expect(f.visual.muzzlePosition()).not.toBeNull();
      const first = f.visual.muzzlePosition()!;
      const forward = new Vector3(1, 0, 0).transformDirection(f.model.matrixWorld);
      expect(f.visual.muzzlePose()).toEqual({ direction: [forward.x, -forward.z, forward.y], origin: first });
      f.hand.position.x += 20;
      f.visual.restore();
      f.visual.update(f.input);
      const moved = f.visual.muzzlePosition()!;
      expect(Math.hypot(...moved.map((value, index) => value - first[index]))).toBeCloseTo(20, 7);
      f.visual.dispose();
      expect(f.visual.muzzlePosition()).toBeNull();
    });
  });
});
