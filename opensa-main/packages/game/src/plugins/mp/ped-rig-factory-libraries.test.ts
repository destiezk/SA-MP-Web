import type { AnimationData } from '@samp-web/netcode/index.js';

import {
  AnimationClip,
  Bone,
  BufferGeometry,
  Group,
  MeshBasicMaterial,
  QuaternionKeyframeTrack,
  Skeleton,
  SkinnedMesh,
} from 'three';
import { describe, expect, it, vi } from 'vitest';

import type { RigPose } from './remote-ped-rig';

import { createAnimationLibraryStore } from './animation-library-store';
import { createRemotePedRig, libraryRetargeterOf, retargetedClipsOf } from './ped-rig-factory';
import { resetReportedAnimations } from './remote-ped-rig';

const IDLE: RigPose = {
  aiming: false,
  dead: false,
  enteringVehicle: false,
  seated: null,
  specialAction: 0,
  speed: 0,
};

const BONES = ['Root', 'Pelvis', 'Spine', 'Head'] as const;

function animOf(lib: string, name: string, overrides: Partial<AnimationData> = {}): AnimationData {
  return { delta: 4.1, freeze: false, lib, lockX: false, lockY: false, loop: false, name, time: 0, ...overrides };
}

function boneMapOf(root: Group): Map<string, Bone> {
  const bones = new Map<string, Bone>();
  root.traverse((child) => {
    if (child instanceof Bone) {
      bones.set(child.name, child as Bone); // instanceof narrows to Bone<any>
    }
  });

  return bones;
}

function clipOf(name: string, duration: number, bone = 'Pelvis'): AnimationClip {
  return new AnimationClip(name, duration, [track(bone, duration)]);
}

/** The PED clips (idle_tired 5 s, a locomotion set) and the library banks, as the adapter would return them. */
function pedClips(): Map<string, AnimationClip> {
  return new Map([
    ['idle_stance', clipOf('idle_stance', 1)],
    ['idle_tired', clipOf('idle_tired', 5)],
    ['walk_civi', clipOf('walk_civi', 1)],
  ]);
}

/** A DFF-style skinned model: SkinnedMesh + a named bone chain under a group root. */
function skinned(boneNames: readonly string[] = BONES): Group {
  const bones = boneNames.map((name) => {
    const bone = new Bone();
    bone.name = name;

    return bone;
  });
  bones.forEach((bone, index) => {
    if (index > 0) {
      bones[index - 1].add(bone);
    }
  });
  const mesh = new SkinnedMesh(new BufferGeometry(), new MeshBasicMaterial());
  mesh.add(bones[0]);
  mesh.bind(new Skeleton(bones.slice()));
  mesh.updateMatrixWorld(true);
  const root = new Group();
  root.add(mesh);

  return root;
}

function storeWith(banks: Record<string, [string, AnimationClip][]>): ReturnType<typeof createAnimationLibraryStore> {
  return createAnimationLibraryStore({
    enabledTiers: ['fighting'],
    hasLibrary: (ifpName) => ifpName in banks,
    loadAnimations: (ifpName) => Promise.resolve(new Map(banks[ifpName])),
  });
}

function track(bone: string, duration: number): QuaternionKeyframeTrack {
  return new QuaternionKeyframeTrack(`${bone}.quaternion`, [0, duration], [0, 0, 0, 1, 0, 0, 0, 1]);
}

describe('createRemotePedRig with animation libraries', () => {
  describe('negative cases', () => {
    it('a library clip whose tracks match no bone is dropped (zero-track), reported once and never inserted', async () => {
      resetReportedAnimations();
      const warn = vi.fn();
      const bogus = clipOf('bogus', 2, 'Prop Bar');
      const store = storeWith({ 'dancing.ifp': [['bogus', bogus]] });
      await store.request('DANCING');
      const rig = createRemotePedRig(skinned(), { clips: pedClips(), libraries: store, warn });

      expect(rig?.applyScripted(animOf('DANCING', 'bogus'), 0)).toBe(false);
      expect(rig?.applyScripted(animOf('DANCING', 'BOGUS'), 10)).toBe(false);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith('ApplyAnimation: unknown clip "bogus" in library "DANCING"');
      expect(rig?.apply(IDLE, 20, 0.016).source).toBe('locomotion');
    });

    it('does not retarget a zero-track clip again on every frame (the miss is remembered)', () => {
      const bogus = clipOf('bogus', 2, 'Prop Bar');
      const clone = vi.spyOn(bogus, 'clone');
      const source = new Map([['dancing:bogus', bogus]]);
      const root = skinned(['Root', 'Pelvis', 'Spine', 'Head', 'Extra']);
      const retargeter = libraryRetargeterOf(source, boneMapOf(root), 'Root');

      for (let frame = 0; frame < 20; frame += 1) {
        expect(retargeter.clipOf('dancing:bogus')).toBeUndefined();
      }

      expect(clone).toHaveBeenCalledTimes(1);
    });

    it('a key the store does not hold yet is not remembered as a miss (its library may still load)', () => {
      const source = new Map<string, AnimationClip>();
      const root = skinned(['Root', 'Pelvis', 'Loader']);
      const retargeter = libraryRetargeterOf(source, boneMapOf(root), 'Root');

      expect(retargeter.clipOf('wop:dance_loop')).toBeUndefined();
      source.set('wop:dance_loop', clipOf('dance_loop', 3));

      expect(retargeter.clipOf('wop:dance_loop')?.duration).toBe(3);
    });

    it('without libraries a library animation stays unsupported with the legacy message (flag off)', () => {
      resetReportedAnimations();
      const warn = vi.fn();
      const rig = createRemotePedRig(skinned(), { clips: pedClips(), warn });

      expect(rig?.applyScripted(animOf('DANCING', 'dan_down_a'), 0)).toBe(false);
      expect(warn).toHaveBeenCalledWith('ApplyAnimation: library "DANCING" is not available (only PED is packed)');
    });

    it('never mutates the PED clip map or the shared PED retarget (library keys live in their own cache)', async () => {
      const ped = pedClips();
      const store = storeWith({ 'dancing.ifp': [['dan_down_a', clipOf('dan_down_a', 4)]] });
      const root = skinned(['Root', 'Pelvis', 'Spine', 'Head', 'Shared']);
      const before = [...retargetedClipsOf(ped, boneMapOf(root), 'Root').keys()];
      await store.request('DANCING');
      const rig = createRemotePedRig(root, { clips: ped, libraries: store });
      rig?.applyScripted(animOf('DANCING', 'dan_down_a'), 0);
      rig?.apply(IDLE, 10, 0.016);

      expect([...ped.keys()]).toEqual(['idle_stance', 'idle_tired', 'walk_civi']);
      expect([...retargetedClipsOf(ped, boneMapOf(root), 'Root').keys()]).toEqual(before);
      expect([...store.clips.keys()]).toEqual(['dancing:dan_down_a']);
    });
  });

  describe('positive cases', () => {
    it('same-name clips in two libraries resolve to different retargeted clips on one rig', async () => {
      const store = storeWith({
        'dancing.ifp': [['dance_loop', clipOf('dance_loop', 2)]],
        'wop.ifp': [['dance_loop', clipOf('dance_loop', 3)]],
      });
      await store.request('DANCING');
      await store.request('WOP');
      const root = skinned(['Root', 'Pelvis', 'Spine', 'Head', 'Pair']);
      const rig = createRemotePedRig(root, { clips: pedClips(), libraries: store });
      const retargeter = libraryRetargeterOf(store.clips, boneMapOf(root), 'Root');

      expect(retargeter.clipOf('dancing:dance_loop')).not.toBe(retargeter.clipOf('wop:dance_loop'));
      expect(retargeter.clipOf('dancing:dance_loop')?.duration).toBe(2);
      expect(retargeter.clipOf('wop:dance_loop')?.duration).toBe(3);
      // One-shots end at their own library clip's length: dancing at 2 s, wop at 3 s.
      rig?.applyScripted(animOf('DANCING', 'dance_loop'), 0);
      expect(rig?.apply(IDLE, 1900, 0.016)).toMatchObject({ clip: 'dancing:dance_loop', source: 'scripted' });
      expect(rig?.apply(IDLE, 2100, 0.016).source).toBe('locomotion');
      rig?.applyScripted(animOf('WOP', 'dance_loop'), 10_000);
      expect(rig?.apply(IDLE, 12_100, 0.016)).toMatchObject({ clip: 'wop:dance_loop', source: 'scripted' });
      expect(rig?.apply(IDLE, 13_100, 0.016).source).toBe('locomotion');
    });

    it('PED idle_tired is still the PED clip after FAT (which also has idle_tired) is loaded', async () => {
      const store = storeWith({ 'fat.ifp': [['idle_tired', clipOf('idle_tired', 1)]] });
      const rig = createRemotePedRig(skinned(), { clips: pedClips(), libraries: store });
      await store.request('FAT');

      rig?.applyScripted(animOf('PED', 'idle_tired'), 0);
      expect(rig?.apply(IDLE, 4000, 0.016)).toMatchObject({ clip: 'idle_tired', source: 'scripted' }); // 5 s PED clip
      expect(rig?.apply(IDLE, 5100, 0.016).source).toBe('locomotion');

      rig?.applyScripted(animOf('FAT', 'idle_tired'), 10_000);
      expect(rig?.apply(IDLE, 10_500, 0.016)).toMatchObject({ clip: 'fat:idle_tired', source: 'scripted' });
      expect(rig?.apply(IDLE, 11_100, 0.016).source).toBe('locomotion'); // 1 s FAT clip
    });

    it('two peds with one skeleton shape share the retargeted library clip; another shape does not', () => {
      const source = new Map([['carry:liftup', clipOf('liftup', 1)]]);
      const first = boneMapOf(skinned());
      const second = boneMapOf(skinned());
      const other = boneMapOf(skinned(['Root', 'Pelvis', 'Spine', 'Head', 'Cape']));

      const a = libraryRetargeterOf(source, first, 'Root').clipOf('carry:liftup');
      const b = libraryRetargeterOf(source, second, 'Root').clipOf('carry:liftup');

      expect(a).toBeDefined();
      expect(b).toBe(a);
      expect(libraryRetargeterOf(source, other, 'Root').clipOf('carry:liftup')).not.toBe(a);
      expect(a).not.toBe(source.get('carry:liftup')); // a retargeted copy, the store's source clip is untouched
    });

    it('retargets lazily: nothing is retargeted until a rig measures or plays the key', async () => {
      const liftup = clipOf('liftup', 1);
      const clone = vi.spyOn(liftup, 'clone');
      const store = storeWith({ 'carry.ifp': [['liftup', liftup]] });
      await store.request('CARRY');
      const rig = createRemotePedRig(skinned(['Root', 'Pelvis', 'Spine', 'Head', 'Lazy']), {
        clips: pedClips(),
        libraries: store,
      });
      expect(clone).not.toHaveBeenCalled();

      expect(rig?.applyScripted(animOf('CARRY', 'liftup'), 0)).toBe(true);
      rig?.apply(IDLE, 10, 0.016);
      rig?.apply(IDLE, 20, 0.016);

      expect(clone).toHaveBeenCalledTimes(1);
    });

    it('a pending library animation drives the real mixer once the library loads (bone witness)', async () => {
      const half = Math.SQRT1_2;
      const dance = new AnimationClip('dan_down_a', 4, [
        new QuaternionKeyframeTrack('Pelvis.quaternion', [0, 4], [half, 0, 0, half, half, 0, 0, half]),
      ]);
      const store = storeWith({ 'dancing.ifp': [['dan_down_a', dance]] });
      const root = skinned();
      const pelvis = root.getObjectByName('Pelvis');
      const rig = createRemotePedRig(root, { clips: pedClips(), libraries: store });

      expect(rig?.applyScripted(animOf('DANCING', 'dan_down_a', { loop: true }), 0)).toBe(true);
      expect(rig?.apply(IDLE, 100, 0.016).source).toBe('locomotion');
      expect(pelvis?.quaternion.x).toBeCloseTo(0, 5);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(rig?.apply(IDLE, 200, 0.016)).toMatchObject({
        clip: 'dancing:dan_down_a',
        loop: true,
        source: 'scripted',
      });
      rig?.apply(IDLE, 800, 0.5); // past the 0.24 s crossfade
      expect(pelvis?.quaternion.x).toBeCloseTo(half, 3);
    });
  });
});
