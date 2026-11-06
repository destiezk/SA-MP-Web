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

import { AnimationController } from '../../character/animation-controller';
import { createAnimationLibraryStore } from './animation-library-store';
import { createLocalLibraryClips, type LocalLibraryClips } from './local-library-clips';
import { LocalScriptedAnimation } from './local-scripted-animation';
import { resetReportedAnimations } from './remote-ped-rig';

const BONES = ['Root', 'Pelvis', 'Spine', 'Head'] as const;

interface LocalPed {
  bonesByName: Map<string, Bone>;
  root: Group;
}

function animOf(lib: string, name: string, overrides: Partial<AnimationData> = {}): AnimationData {
  return { delta: 4.1, freeze: false, lib, lockX: false, lockY: false, loop: true, name, time: 0, ...overrides };
}

function clipOf(name: string, bone: string, duration = 2): AnimationClip {
  return new AnimationClip(name, duration, [
    new QuaternionKeyframeTrack(`${bone}.quaternion`, [0, duration], [0, 0, 0, 1, 0, 0, 0, 1]),
  ]);
}

/** A DFF-style skinned model: SkinnedMesh + a named bone chain under a group root. */
function pedWith(boneNames: readonly string[] = BONES): LocalPed {
  const bones = boneNames.map((name) => {
    const bone = new Bone();
    bone.name = name;

    return bone;
  });
  bones.forEach((bone, index) => {
    if (index > 0) bones[index - 1].add(bone);
  });
  const mesh = new SkinnedMesh(new BufferGeometry(), new MeshBasicMaterial());
  mesh.add(bones[0]);
  mesh.bind(new Skeleton(bones.slice()));
  const root = new Group();
  root.add(mesh);

  return { bonesByName: new Map(bones.map((bone) => [bone.name, bone])), root };
}

const BANKS: Record<string, [string, AnimationClip][]> = {
  'carry.ifp': [
    ['liftup', clipOf('liftup', 'Pelvis')],
    ['putdwn', clipOf('putdwn', 'Spine')],
  ],
  'dancing.ifp': [['dan_down_a', clipOf('dan_down_a', 'Pelvis', 4)]],
  'gymnasium.ifp': [['bike_only', clipOf('bike_only', 'bike_pedals')]],
};

interface Harness {
  controller: () => AnimationController;
  local: LocalLibraryClips;
  owner: LocalScriptedAnimation;
  /** Rebuild the controller on a new skeleton the way the host's skin-change hook does. */
  skinChange: (boneNames?: readonly string[]) => void;
  store: ReturnType<typeof createAnimationLibraryStore>;
  warn: ReturnType<typeof vi.fn<(message: string) => void>>;
}

function harness(options: { libraries?: boolean } = {}): Harness {
  resetReportedAnimations();
  const pedClips = new Map([['idle_stance', clipOf('idle_stance', 'Pelvis')]]);
  const store = createAnimationLibraryStore({
    hasLibrary: (ifpName) => ifpName in BANKS,
    loadAnimations: (ifpName) => Promise.resolve(new Map(BANKS[ifpName])),
  });
  let ped = pedWith();
  let controller = new AnimationController(ped.root, pedClips, ped.bonesByName, 'Root');
  const local = createLocalLibraryClips({
    controller: { addClips: (clips) => controller.addClips(clips), clipDuration: (name) => controller.duration(name) },
    libraries: options.libraries === false ? undefined : store,
    skeleton: () => ({ bonesByName: ped.bonesByName, rootBoneName: 'Root' }),
  });
  const warn = vi.fn<(message: string) => void>();
  const owner = new LocalScriptedAnimation({
    libraries: options.libraries === false ? undefined : store,
    library: { duration: local.duration },
    warn,
  });

  return {
    controller: () => controller,
    local,
    owner,
    skinChange: (boneNames): void => {
      ped = pedWith(boneNames);
      controller = new AnimationController(ped.root, pedClips, ped.bonesByName, 'Root');
      local.rebuilt();
    },
    store,
    warn,
  };
}

async function loaded(h: Harness, ...libs: string[]): Promise<void> {
  for (const lib of libs) {
    await h.store.request(lib);
  }
}

describe('createLocalLibraryClips', () => {
  describe('negative cases', () => {
    it('a zero-track library clip is unknown: not accepted, no locomotion hold, never added to the controller', async () => {
      const h = harness();
      await loaded(h, 'GYMNASIUM');

      expect(h.local.duration('gymnasium:bike_only')).toBe(0);
      expect(h.owner.apply(animOf('GYMNASIUM', 'bike_only'), 1000)).toBe(false);
      expect(h.owner.presentation(1001)).toBeNull();
      expect(h.owner.holdsLocomotion(1001)).toBe(false);
      expect(h.controller().duration('gymnasium:bike_only')).toBe(0);
      expect(h.warn).toHaveBeenCalledWith('ApplyAnimation: unknown clip "bike_only" in library "GYMNASIUM"');
    });

    it('stays unknown after a skin change (no eager re-add can smuggle it back in)', async () => {
      const h = harness();
      await loaded(h, 'GYMNASIUM', 'CARRY');
      h.local.duration('carry:liftup');

      h.skinChange();

      expect(h.owner.apply(animOf('GYMNASIUM', 'bike_only'), 2000)).toBe(false);
      expect(h.owner.holdsLocomotion(2001)).toBe(false);
      expect(h.controller().duration('gymnasium:bike_only')).toBe(0);
    });

    it('does not re-add every loaded library clip when the controller is rebuilt (only the last played key)', async () => {
      const h = harness();
      await loaded(h, 'CARRY', 'DANCING');
      h.local.duration('carry:liftup');
      h.local.duration('carry:putdwn');
      h.local.duration('dancing:dan_down_a');
      expect(h.controller().duration('carry:liftup')).toBeGreaterThan(0);

      h.skinChange();

      expect(h.controller().duration('dancing:dan_down_a')).toBeGreaterThan(0); // the last played key follows the skin
      expect(h.controller().duration('carry:liftup')).toBe(0);
      expect(h.controller().duration('carry:putdwn')).toBe(0);
    });

    it('retargets a zero-track clip once, not on every duration query', async () => {
      const h = harness();
      await loaded(h, 'GYMNASIUM');
      const clone = vi.spyOn(h.store.clips.get('gymnasium:bike_only')!, 'clone');

      for (let index = 0; index < 20; index += 1) {
        h.local.duration('gymnasium:bike_only');
      }

      expect(clone).toHaveBeenCalledTimes(1);
    });

    it('answers 0 for a key whose library is not loaded and leaves the controller untouched', () => {
      const h = harness();

      expect(h.local.duration('dancing:dan_down_a')).toBe(0);
      expect(h.owner.apply(animOf('DANCING', 'dan_down_a'), 0)).toBe(true); // pending, not accepted as a clip
      expect(h.owner.presentation(1)).toBeNull();
      expect(h.controller().duration('dancing:dan_down_a')).toBe(0);
    });

    it('without a store (flag off) a library key is a plain controller lookup: unknown, legacy message', async () => {
      const h = harness({ libraries: false });
      await loaded(h, 'DANCING');

      expect(h.local.duration('dancing:dan_down_a')).toBe(0);
      expect(h.owner.apply(animOf('DANCING', 'dan_down_a'), 0)).toBe(false);
      expect(h.warn).toHaveBeenCalledWith('ApplyAnimation: library "DANCING" is not available (only PED is packed)');
    });

    it('a clip that matched the old skeleton but no bone of the new one becomes unknown after the skin change', async () => {
      const h = harness();
      await loaded(h, 'CARRY');
      expect(h.local.duration('carry:putdwn')).toBeGreaterThan(0); // animates "Spine"

      h.skinChange(['Root', 'Pelvis', 'Neck']); // no Spine

      expect(h.local.duration('carry:putdwn')).toBe(0);
      expect(h.local.duration('carry:liftup')).toBeGreaterThan(0);
    });
  });

  describe('positive cases', () => {
    it('adds a loaded clip to the controller the first time it is asked for; PED names pass through', async () => {
      const h = harness();
      await loaded(h, 'CARRY');
      expect(h.controller().duration('carry:liftup')).toBe(0);

      expect(h.local.duration('carry:liftup')).toBe(2);
      expect(h.controller().duration('carry:liftup')).toBe(2);
      expect(h.controller().duration('carry:putdwn')).toBe(0); // untouched until asked
      expect(h.local.duration('idle_stance')).toBe(2);
      expect(h.local.duration('no_such_ped_clip')).toBe(0);
    });

    it('a looping local script survives a skin change: its clip is on the new controller before the next frame', async () => {
      const h = harness();
      await loaded(h, 'DANCING');
      expect(h.owner.apply(animOf('DANCING', 'dan_down_a'), 1000)).toBe(true);
      expect(h.owner.presentation(1100)).toMatchObject({ clip: 'dancing:dan_down_a', loop: true });
      expect(h.controller().duration('dancing:dan_down_a')).toBe(4);

      h.skinChange();

      expect(h.controller().duration('dancing:dan_down_a')).toBe(4);
      expect(h.owner.presentation(1200)).toMatchObject({ clip: 'dancing:dan_down_a', loop: true });
      expect(h.owner.holdsLocomotion(1200)).toBe(true);
    });

    it('a pending animation plays through the real controller once the library loaded', async () => {
      const h = harness();
      h.owner.apply(animOf('CARRY', 'liftup', { loop: false }), 1000);
      expect(h.owner.presentation(1001)).toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(h.owner.presentation(1500)).toMatchObject({ clip: 'carry:liftup', loop: false });
      expect(h.controller().duration('carry:liftup')).toBe(2);
    });
  });
});
