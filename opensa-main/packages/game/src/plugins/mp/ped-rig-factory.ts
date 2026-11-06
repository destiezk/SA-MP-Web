import type { AnimationClip } from 'three';

import {
  type AnimationAction,
  AnimationMixer,
  type Bone,
  LoopOnce,
  LoopRepeat,
  type Object3D,
  SkinnedMesh,
} from 'three';

import type { AnimationLibraryStore } from './animation-library-store';

import { retargetClip } from '../../character/animation-controller';
import { RemotePedRig } from './remote-ped-rig';

/**
 * Muzzle rise (radians, about the ped's right axis) and setback (units, along
 * the ped's forward) at full recoil kick — scaled by the rig's decaying kick.
 * The model pivots at its pelvis origin, so this reads as the body rocking back.
 */
const RECOIL_PITCH = 0.08;
const RECOIL_SETBACK = 0.025;

/** The shared animation source every remote/actor rig plays from. */
export interface PedRigAssets {
  /**
   * `anim/ped.ifp` as `THREE.AnimationClip`s keyed by lowercased name — the
   * SAME map the local player's `AnimationController` was built from
   * (`adapter.loadAnimations('anim/ped.ifp')`). Shared: clips are retargeted
   * per skeleton shape once and cached, never per ped.
   */
  clips: ReadonlyMap<string, AnimationClip>;
  /**
   * Non-PED animation libraries (default-off). Their clips (`"<lib>:<name>"`, `store.clips`) are
   * retargeted lazily, one clip at a time, the first time a rig plays or measures that key, into a
   * per-skeleton-shape cache of their own — the PED map above is never mutated or mixed with them.
   * Omitted = PED only, exactly the behaviour without the library work.
   */
  libraries?: AnimationLibraryStore;
  /** Diagnostic sink for unplayable scripted animations (see `RemotePedRigOptions.warn`). */
  warn?: (message: string) => void;
}

/**
 * Build the animation rig for a loaded ped (remote players, script actors):
 * find the skeleton in the object's subtree, retarget the shared ped.ifp clips
 * onto its bone names (cached per skeleton shape — every standard ped shares
 * one, so the 294-clip retarget happens once, not per stream-in), and wrap a
 * per-ped mixer into the `RigController` the `RemotePedRig` drives.
 *
 * The object is what the host's `loadPed` returns as `LoadedPed.object` — the
 * `orientCharacter` wrapper. The mixer binds bone tracks BY NAME under that
 * root (exactly how the local player's controller is bound to its wrapper).
 *
 * Returns null when the model carries no skeleton (or no clip matches any
 * bone) — the host keeps `rig: null` and the procedural stand-ins stay.
 *
 * Wiring (canvas-host): after `const clips = await adapter.loadAnimations('anim/ped.ifp')`
 * (the local player already loads it), change `loadRemotePed`'s return to
 * `const object = orientCharacter(model.object, PLAYER_PLACEMENT); return { object, rig: createRemotePedRig(object, { clips }) };`
 * — MpWorld, RemotePlayerEntity and ActorSystem already consume the rig.
 */
export function createRemotePedRig(object: Object3D, assets: PedRigAssets): null | RemotePedRig {
  const skeleton = skeletonOf(object);
  if (skeleton === null || assets.clips.size === 0) {
    return null;
  }
  const clips = retargetedClipsOf(assets.clips, skeleton.bonesByName, skeleton.rootBoneName);
  if (clips.size === 0) {
    return null;
  }
  const library =
    assets.libraries === undefined
      ? undefined
      : libraryRetargeterOf(assets.libraries.clips, skeleton.bonesByName, skeleton.rootBoneName);

  return new RemotePedRig(new MixerRigController(object, clips, library), {
    libraries: assets.libraries,
    root: object,
    warn: assets.warn,
  });
}

/** Retargeted clip libraries already built, keyed by the source map then the skeleton's bone-name shape. */
const retargetCache = new WeakMap<ReadonlyMap<string, AnimationClip>, Map<string, Map<string, AnimationClip>>>();

/** Retargeted library clips of one skeleton shape (and the keys whose retarget left no track). */
interface LibraryShapeCache {
  clips: Map<string, AnimationClip>;
  misses: Set<string>;
}

/** Library clips retargeted already, keyed by the store's clip map then the skeleton shape (see {@link shapeKeyOf}). */
const libraryCache = new WeakMap<ReadonlyMap<string, AnimationClip>, Map<string, LibraryShapeCache>>();

/** Lazy per-key retarget of the library clips onto one skeleton shape; shared by every ped of that shape. */
export interface LibraryRetargeter {
  /** The retargeted clip for a `"<lib>:<name>"` key; undefined when not loaded (yet) or no track matched a bone. */
  clipOf(key: string): AnimationClip | undefined;
}

/** A skeleton found in a loaded model: its named bones + the root-bone name IFP root tracks alias onto. */
interface PedSkeleton {
  bonesByName: Map<string, Bone>;
  /** `skeleton.bones[0].name` — the same convention the local player's controller is built with. */
  rootBoneName: string | undefined;
}

/**
 * A per-ped `RigController` over a `THREE.AnimationMixer`: the same crossfade
 * semantics as the local player's `AnimationController` (an unchanged clip
 * replays nothing, a loop false plays once and holds the last pose), plus the
 * procedural recoil kick ({@link setRecoilKick}) on the model root — the mixer
 * animates bones, so the model's own rotation/position are free for the kick
 * (the local character's locomotion bob uses the same freedom).
 */
class MixerRigController {
  private readonly basePitch: number;
  private readonly baseY: number;
  private readonly clips: Map<string, AnimationClip>;
  private current: AnimationAction | null = null;
  private currentName: null | string = null;
  private kick = 0;
  /** Lazy source of `"<lib>:<name>"` clips; undefined = PED only. PED keys hit {@link clips} first. */
  private readonly library: LibraryRetargeter | undefined;
  private readonly mixer: AnimationMixer;
  private readonly model: Object3D;

  constructor(model: Object3D, clips: Map<string, AnimationClip>, library?: LibraryRetargeter) {
    this.model = model;
    this.clips = clips;
    this.library = library;
    this.basePitch = model.rotation.x;
    this.baseY = model.position.y;
    this.mixer = new AnimationMixer(model);
  }

  dispose(): void {
    this.setRecoilKick(0);
    this.mixer.stopAllAction();
  }

  duration(name: string): number {
    const key = name.toLowerCase();

    return (this.clips.get(key) ?? this.library?.clipOf(key))?.duration ?? 0;
  }

  play(name: string, fade = 0.2, loop = true): void {
    const key = name.toLowerCase();
    if (this.currentName === key) {
      return; // already playing: replaying would restart the loop each frame
    }
    const clip = this.clips.get(key) ?? this.library?.clipOf(key);
    if (!clip) {
      return;
    }

    const next = this.mixer.clipAction(clip);
    next.enabled = true;
    next.setEffectiveWeight(1);
    next.setLoop(loop ? LoopRepeat : LoopOnce, Infinity);
    next.clampWhenFinished = !loop;
    next.reset().play();
    if (this.current !== null && fade > 0) {
      this.current.crossFadeTo(next, fade, false);
    } else {
      this.current?.stop();
    }
    this.current = next;
    this.currentName = key;
  }

  /** Rock the model back by `kick` (1 = full kick, 0 = its loaded pose); a repeated value writes nothing. */
  setRecoilKick(kick: number): void {
    if (kick === this.kick) {
      return;
    }
    this.kick = kick;
    this.model.rotation.x = this.basePitch + kick * RECOIL_PITCH;
    this.model.position.y = this.baseY - kick * RECOIL_SETBACK;
  }

  setSpeed(scale: number): void {
    this.current?.setEffectiveTimeScale(scale);
  }

  update(delta: number): void {
    const duration = loopBoundaryOf(this.current, delta);
    this.mixer.update(delta);
    if (duration > 0) {
      // The wrap left the action at time 0 (the first keyframe); the pose AT the
      // loop boundary is the clip's END pose — re-sample it there (a zero-delta
      // update samples at action.time unchanged).
      this.current!.time = duration;
      this.mixer.update(0);
    }
  }
}

/**
 * The library retargeter for one skeleton shape of a store's clip map: a clip is retargeted the first
 * time its key is asked for (the PED path retargets everything up front; thousands of library clips
 * must stay proportional to what is played). A clip left with zero tracks is never inserted and its key is
 * remembered, so `duration` does not retarget it again every frame; a key the store does not hold
 * (yet) is not remembered, since its library may still load. Cached per (source map, shape): two peds
 * with one skeleton shape share the retargeted `AnimationClip`s.
 */
export function libraryRetargeterOf(
  source: ReadonlyMap<string, AnimationClip>,
  bonesByName: ReadonlyMap<string, Bone>,
  rootBoneName?: string,
): LibraryRetargeter {
  let byShape = libraryCache.get(source);
  if (byShape === undefined) {
    byShape = new Map();
    libraryCache.set(source, byShape);
  }
  const shape = shapeKeyOf(bonesByName, rootBoneName);
  let cache = byShape.get(shape);
  if (cache === undefined) {
    cache = { clips: new Map(), misses: new Set() };
    byShape.set(shape, cache);
  }
  const shared = cache;

  return {
    clipOf(key: string): AnimationClip | undefined {
      const known = shared.clips.get(key);
      if (known !== undefined || shared.misses.has(key)) {
        return known;
      }
      const clip = source.get(key);
      if (clip === undefined) {
        return undefined;
      }
      const rebuilt = retargetClip(clip, bonesByName as Map<string, Bone>, rootBoneName);
      if (rebuilt.tracks.length === 0) {
        shared.misses.add(key);

        return undefined;
      }
      shared.clips.set(key, rebuilt);

      return rebuilt;
    },
  };
}

/**
 * The shared ped.ifp clips retargeted onto one skeleton shape (bone names
 * sorted + joined). Cached: two peds with the same bone names get the SAME
 * `AnimationClip`s — `AnimationMixer.clipAction` binds per mixer, so sharing
 * the clip objects across peds is safe. Clips whose tracks matched no bone are
 * dropped (duration 0 makes the rig's degrade paths work instead of silently
 * "playing" a clip that moves nothing).
 */
export function retargetedClipsOf(
  source: ReadonlyMap<string, AnimationClip>,
  bonesByName: ReadonlyMap<string, Bone>,
  rootBoneName?: string,
): Map<string, AnimationClip> {
  let byShape = retargetCache.get(source);
  if (byShape === undefined) {
    byShape = new Map();
    retargetCache.set(source, byShape);
  }
  const shape = shapeKeyOf(bonesByName, rootBoneName);
  let retargeted = byShape.get(shape);
  if (retargeted === undefined) {
    retargeted = new Map();
    for (const [name, clip] of source) {
      const rebuilt = retargetClip(clip, bonesByName as Map<string, Bone>, rootBoneName);
      if (rebuilt.tracks.length > 0) {
        retargeted.set(name.toLowerCase(), rebuilt);
      }
    }
    byShape.set(shape, retargeted);
  }

  return retargeted;
}

/**
 * When `delta` advances the action exactly onto a positive multiple of its clip
 * duration, three's LoopRepeat wrap (`time -= duration * floor(time / duration)`)
 * snaps the sample back to time 0 — the FIRST keyframe, not the end pose the
 * clock has reached. Returns the clip duration when that exact landing is
 * pending (so {@link MixerRigController.update} can re-sample it), else 0.
 */
function loopBoundaryOf(action: AnimationAction | null, delta: number): number {
  if (action === null || delta <= 0 || action.paused) {
    return 0;
  }
  const duration = action.getClip().duration;
  if (duration <= 0) {
    return 0;
  }
  const next = action.time + delta * action.getEffectiveTimeScale();

  return next > 0 && next % duration === 0 ? duration : 0;
}

/** The shape includes the root alias: same bone names with a different rootBoneName must not share a retarget. */
function shapeKeyOf(bonesByName: ReadonlyMap<string, Bone>, rootBoneName?: string): string {
  return `${rootBoneName ?? ''}\u0000${[...bonesByName.keys()].sort().join('\n')}`;
}

/** The first skinned skeleton in the subtree with named bones (DFF peds have exactly one). */
function skeletonOf(object: Object3D): null | PedSkeleton {
  let found: null | PedSkeleton = null;
  object.traverse((child) => {
    if (found !== null || !(child instanceof SkinnedMesh)) {
      return;
    }
    const bones: Bone[] = [];
    for (const bone of child.skeleton.bones) {
      if (bone.name !== '') {
        bones.push(bone);
      }
    }
    if (bones.length > 0) {
      found = {
        bonesByName: new Map(bones.map((bone) => [bone.name, bone])),
        rootBoneName: child.skeleton.bones[0]?.name,
      };
    }
  });

  return found;
}
