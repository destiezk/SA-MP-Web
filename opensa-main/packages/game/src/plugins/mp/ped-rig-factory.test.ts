import {
  AnimationClip,
  AnimationMixer,
  Bone,
  BufferGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  QuaternionKeyframeTrack,
  Skeleton,
  SkinnedMesh,
  VectorKeyframeTrack,
} from 'three';
import { describe, expect, it, vi } from 'vitest';

import type { RigPose } from './remote-ped-rig';

import { createRemotePedRig, retargetedClipsOf } from './ped-rig-factory';

/** A standing, alive, on-foot pose (the actors' `ACTOR_POSE` shape). */
const IDLE_POSE: RigPose = {
  aiming: false,
  dead: false,
  enteringVehicle: false,
  seated: null,
  specialAction: 0,
  speed: 0,
};

const IDLE_BONES = ['Root', 'Pelvis', 'Spine', 'Spine 1', 'Neck', 'Head'] as const;

function boneNamed(root: Group, name: string): Bone {
  const bone = root.getObjectByName(name);
  if (!(bone instanceof Bone)) {
    throw new Error(`no bone ${name}`);
  }

  return bone as Bone; // instanceof narrows to Bone<any>; the declared Bone<Object3DEventMap> is the test's shape
}

/** A tiny IFP-style library: IFP track names (`Root`, `Spine 1`) that need retargeting. */
function ifpClips(): Map<string, AnimationClip> {
  return new Map([
    [
      'gun_stand',
      new AnimationClip('gun_stand', 1, [new QuaternionKeyframeTrack('Spine 1.quaternion', [0], [0.3, 0, 0, 0.95])]),
    ],
    [
      'idle_stance',
      new AnimationClip('idle_stance', 1, [
        new VectorKeyframeTrack('Root.position', [0, 1], [0, 0, 0, 0, 0, 0.1]),
        new QuaternionKeyframeTrack('Pelvis.quaternion', [0, 1], [0, 0, 0, 1, 0.38268, 0, 0, 0.92388]),
      ]),
    ],
    [
      'ko_shot_front',
      new AnimationClip('ko_shot_front', 2, [
        new QuaternionKeyframeTrack('Pelvis.quaternion', [0, 2], [0, 0, 0, 1, 1, 0, 0, 0]),
      ]),
    ],
    [
      'unknown_bones_only',
      new AnimationClip('unknown_bones_only', 1, [
        new QuaternionKeyframeTrack('Bogus.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
      ]),
    ],
    [
      'walk_civi',
      new AnimationClip('walk_civi', 1, [
        new QuaternionKeyframeTrack('Root.quaternion', [0, 1], [0, 0, 0, 1, 0, 0.7071, 0, 0.7071]),
      ]),
    ],
  ]);
}

/** A DFF-style skinned model: SkinnedMesh + named bone chain under a group root. */
function skinnedModel(boneNames: readonly string[] = IDLE_BONES): { bones: Bone[]; root: Group } {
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
  root.name = 'Character';
  root.add(mesh);

  return { bones, root };
}

describe('createRemotePedRig', () => {
  describe('negative cases', () => {
    it('returns null for a model without a skeleton (the host keeps rig: null)', () => {
      const plain = new Group();
      plain.add(new Mesh(new BufferGeometry(), new MeshBasicMaterial()));

      expect(createRemotePedRig(plain, { clips: ifpClips() })).toBeNull();
    });

    it('returns null for an empty clip library', () => {
      expect(createRemotePedRig(skinnedModel().root, { clips: new Map() })).toBeNull();
    });

    it('returns null when no clip matches any bone (nothing would ever animate)', () => {
      const clips = new Map([['only', ifpClips().get('unknown_bones_only')!]]);
      const rig = createRemotePedRig(skinnedModel().root, { clips });

      expect(rig).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('builds a rig over the shared clips and reports what it can play', () => {
      const { root } = skinnedModel();
      const rig = createRemotePedRig(root, { clips: ifpClips() })!;

      expect(rig).not.toBeNull();
      expect(rig.supportsDeath()).toBe(true); // ko_shot_front retargeted (Pelvis exists)
      expect(rig.supportsSpecialAction(10)).toBe(false); // no handsup clip in the test library
    });

    // Root cause (was it.fails): three's LoopRepeat wrap (`time -= duration * floor(time/duration)`)
    // snapped advances landing exactly ON the clip duration back to keyframe 0 — loopBoundaryOf re-samples the end pose.
    it('animates the model bones through the mixer (the pose advances with the rig clock)', () => {
      const { root } = skinnedModel();
      const rig = createRemotePedRig(root, { clips: ifpClips() })!;
      const pelvis = boneNamed(root, 'Pelvis');

      rig.apply(IDLE_POSE, 0, 0);
      expect(pelvis.quaternion.w).toBeCloseTo(1); // first keyframe
      rig.apply(IDLE_POSE, 1000, 1); // one full clip length: the second keyframe
      expect(pelvis.quaternion.x).toBeCloseTo(0.38268, 3);
      expect(pelvis.quaternion.w).toBeCloseTo(0.92388, 3);
    });

    it('samples mid-clip, just inside the clip end, and keeps looping past the boundary', () => {
      const { root } = skinnedModel();
      const rig = createRemotePedRig(root, { clips: ifpClips() })!;
      const pelvis = boneNamed(root, 'Pelvis');

      rig.apply(IDLE_POSE, 0, 0);
      rig.apply(IDLE_POSE, 500, 0.5); // halfway: the slerp midpoint (11.25 degrees)
      expect(pelvis.quaternion.x).toBeCloseTo(0.19509, 4);
      rig.apply(IDLE_POSE, 999, 0.499); // just inside the end: near the second keyframe, no wrap snap
      expect(pelvis.quaternion.x).toBeCloseTo(0.3823, 3);
      rig.apply(IDLE_POSE, 1250, 0.251); // across the boundary: looping cleanly from the top
      expect(pelvis.quaternion.x).toBeCloseTo(0.09802, 3);
    });

    it('crossfades to another clip and holds a one-shot death on its last frame', () => {
      const { root } = skinnedModel();
      const rig = createRemotePedRig(root, { clips: ifpClips() })!;
      const pelvis = boneNamed(root, 'Pelvis');

      rig.apply({ ...IDLE_POSE, speed: 2 }, 0, 0);
      expect(rig.decisionOf()).toMatchObject({ clip: 'walk_civi', source: 'locomotion' });
      rig.apply({ ...IDLE_POSE, dead: true }, 100, 0.1);
      expect(rig.decisionOf()).toMatchObject({ clip: 'ko_shot_front', loop: false });
      rig.apply({ ...IDLE_POSE, dead: true }, 2200, 2.1); // past the clip: corpse holds
      expect(pelvis.quaternion.x).toBeCloseTo(1, 3);
    });

    it('a relayed bullet (206) rocks the model and restores it exactly once the kick decays', () => {
      const { root } = skinnedModel();
      const rig = createRemotePedRig(root, { clips: ifpClips() })!;
      const base = root.rotation.x;

      rig.applyRecoil(1000);
      rig.apply(IDLE_POSE, 1000, 0.016);
      expect(root.rotation.x).toBeGreaterThan(base + 0.07); // near the full pitch
      rig.apply(IDLE_POSE, 1500, 0.016); // long past RECOIL_MS: restored
      expect(root.rotation.x).toBe(base);
      expect(root.position.y).toBe(0);
    });

    it('dispose restores a mid-kick pose and stops the mixer actions', () => {
      const { root } = skinnedModel();
      const rig = createRemotePedRig(root, { clips: ifpClips() })!;
      const base = root.rotation.x;

      rig.applyRecoil(1000);
      rig.apply(IDLE_POSE, 1000, 0.016);
      rig.dispose();
      expect(root.rotation.x).toBe(base);

      const spy = vi.spyOn(AnimationMixer.prototype, 'clipAction');
      rig.apply(IDLE_POSE, 1016, 0.016); // a stale caller after dispose must not crash
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });

    it('an unchanged clip rebinds nothing across frames (no per-frame mixer allocations)', () => {
      const spy = vi.spyOn(AnimationMixer.prototype, 'clipAction');
      try {
        const { root } = skinnedModel();
        const rig = createRemotePedRig(root, { clips: ifpClips() })!;
        spy.mockClear(); // ignore the factory's own first bind

        for (let frame = 0; frame < 60; frame++) {
          rig.apply(IDLE_POSE, frame * 16.7, 0.0167);
        }
        expect(spy).toHaveBeenCalledTimes(1); // the initial idle bind only
      } finally {
        spy.mockRestore();
      }
    });

    it('retargeted clips are cached per skeleton shape (two same-shaped peds share one retarget)', () => {
      const clips = ifpClips();
      const first = skinnedModel();
      const second = skinnedModel();

      const bonesOf = (model: { bones: Bone[] }): Map<string, Bone> =>
        new Map(model.bones.map((bone) => [bone.name, bone]));

      const a = retargetedClipsOf(clips, bonesOf(first), 'Root');
      const b = retargetedClipsOf(clips, bonesOf(second), 'Root');
      expect(b).toBe(a); // identical shape: the SAME library instance

      const other = skinnedModel([...IDLE_BONES, 'LeftArm']);
      expect(retargetedClipsOf(clips, bonesOf(other), 'Root')).not.toBe(a);
      expect(a.get('idle_stance')!.tracks.map((track) => track.name)).toContain('Root.position');
      expect(a.has('unknown_bones_only')).toBe(false); // dropped: no matching bone
    });
  });
});
