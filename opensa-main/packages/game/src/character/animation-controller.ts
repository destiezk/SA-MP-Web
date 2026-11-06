import {
  type AnimationAction,
  AnimationClip,
  AnimationMixer,
  type Bone,
  type KeyframeTrack,
  LoopOnce,
  LoopRepeat,
  type Object3D,
} from 'three';

import { weaponUpperBodyClip } from '../weapons/weapon-animation-layer';
import { WeaponAnimationPose } from '../weapons/weapon-animation-pose';
import { isNativeCrouchClip } from './crouching';

const bindPositions = new WeakMap<Bone, readonly [number, number, number]>();

/**
 * Drives a character's skeleton with named animation clips via a `THREE.
 * AnimationMixer`. On construction it **retargets** each clip's tracks onto the
 * model's actual bone names (IFP names vary — `Normal` vs `Root`, `Spine 1` vs
 * `Spine1`), dropping tracks with no matching bone. `play` crossfades between
 * looping clips; `update` ticks the mixer once per frame.
 */
export class AnimationController {
  private readonly clips = new Map<string, AnimationClip>();
  private current: AnimationAction | null = null;
  private currentName: null | string = null;
  private readonly mixer: AnimationMixer;
  private readonly weaponClips = new Map<string, AnimationClip>();
  private weaponPose: null | { clip: string; time: number } = null;
  private weaponSampler: null | WeaponAnimationPose = null;

  /**
   * `root` must contain the named bones in its subtree (the player wrapper). `rootBoneName` is the
   * skeleton's actual root bone (e.g. `skeleton.bones[0].name`) — the IFP root track (`Root`/`Normal`)
   * retargets onto it even when the model renamed its root (some mods do, e.g. Shrek's `MrAndres5555`),
   * so the whole body is oriented by the animation instead of stuck at its bind facing.
   */
  constructor(
    root: Object3D,
    clips: Map<string, AnimationClip>,
    private readonly bonesByName: Map<string, Bone>,
    private readonly rootBoneName?: string,
  ) {
    this.mixer = new AnimationMixer(root);
    this.addClips(clips);
  }

  /** A requested vehicle bank can join the active rig without restarting its current animation. */
  addClips(clips: ReadonlyMap<string, AnimationClip>): void {
    for (const [name, clip] of clips) {
      const retargeted = retargetClip(clip, this.bonesByName, this.rootBoneName);
      this.clips.set(name.toLowerCase(), retargeted);
      const key = name.toLowerCase();
      this.weaponClips.delete(key);
      if (this.weaponPose?.clip === key) {
        this.weaponPose = null;
      }
    }
  }

  /** Copy the current clip phase onto a replacement skeleton without restarting locomotion. */
  copyStateFrom(previous: AnimationController): void {
    if (previous === this || previous.currentName === null || previous.current === null) {
      return;
    }
    this.play(previous.currentName, 0, previous.current.loop === LoopRepeat);
    if (this.current === null) {
      return;
    }
    this.current.time = previous.current.time;
    this.current.paused = previous.current.paused;
    this.current.setEffectiveTimeScale(previous.current.getEffectiveTimeScale());
    if (previous.weaponPose) this.setUpperBodyPose(previous.weaponPose.clip, previous.weaponPose.time);
    this.update(0);
  }

  /** Stop bindings before an owned model/skeleton is released. Source clips remain borrowed. */
  dispose(): void {
    this.weaponSampler?.dispose();
    this.weaponSampler = null;
    this.weaponPose = null;
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.mixer.getRoot());
    this.current = null;
    this.currentName = null;
  }

  /** Duration (seconds) of the named clip, or 0 if unknown. */
  duration(name: string): number {
    return this.clips.get(name.toLowerCase())?.duration ?? 0;
  }

  /** Crossfade to the named clip. `loop` false plays once and holds the last pose. No-op if current/unknown. */
  play(name: string, fade = 0.2, loop = true): void {
    const key = name.toLowerCase();
    if (this.currentName === key) {
      return;
    }
    const clip = this.clips.get(key);
    if (!clip) {
      return;
    }

    const next = this.mixer.clipAction(clip);
    next.enabled = true;
    next.setEffectiveWeight(1);
    next.setLoop(loop ? LoopRepeat : LoopOnce, Infinity);
    next.clampWhenFinished = !loop;
    next.reset().play();
    if (this.current && fade > 0) {
      this.current.crossFadeTo(next, fade, false);
    } else {
      this.current?.stop();
    }
    this.current = next;
    this.currentName = key;
  }

  /** Scale the current clip's playback rate (e.g. to match locomotion speed → no foot sliding). */
  setSpeed(scale: number): void {
    this.current?.setEffectiveTimeScale(scale);
  }

  /** Select a frozen partial pose; evaluated after locomotion on the next update. */
  setUpperBodyPose(name: null | string, time = 0): boolean {
    const key = name?.toLowerCase();
    let clip = key ? this.weaponClips.get(key) : undefined;
    const source = key ? this.clips.get(key) : undefined;
    if (!clip && source && key) {
      clip = weaponUpperBodyClip(source, this.bonesByName);
      this.weaponClips.set(key, clip);
    }
    if (!clip || clip.tracks.length === 0 || !Number.isFinite(time) || clip.duration <= 0) {
      this.weaponPose = null;

      return false;
    }
    this.weaponSampler ??= new WeaponAnimationPose(this.bonesByName);
    this.weaponPose = { clip: key!, time: Math.max(0, Math.min(clip.duration, time)) };

    return true;
  }

  snapshot(): null | { clip: string; duration: number; speed: number; time: number } {
    if (!this.current || !this.currentName) return null;

    return {
      clip: this.currentName,
      duration: this.current.getClip().duration,
      speed: this.current.getEffectiveTimeScale(),
      time: this.current.time,
    };
  }

  update(delta: number): void {
    this.weaponSampler?.restore();
    this.mixer.update(delta);
    const clip = this.weaponPose ? this.weaponClips.get(this.weaponPose.clip) : undefined;
    if (clip && this.weaponPose) this.weaponSampler?.sample(clip, this.weaponPose.time);
  }

  upperBodySnapshot(): null | { clip: string; time: number } {
    return this.weaponPose ? { ...this.weaponPose } : null;
  }
}

/** Rename a clip's tracks onto a skeleton's actual bone names (drop unmatched); clip is cloned.
 *  `rootBoneName` aliases the IFP root track (`Root`/`Normal`) onto a renamed skeleton root. */
export function retargetClip(
  clip: AnimationClip,
  bonesByName: Map<string, Bone>,
  rootBoneName?: string,
): AnimationClip {
  for (const bone of bonesByName.values()) {
    if (!bindPositions.has(bone)) bindPositions.set(bone, [bone.position.x, bone.position.y, bone.position.z]);
  }
  const resolve = boneResolver(bonesByName, rootBoneName);
  const tracks: KeyframeTrack[] = [];
  for (const track of clip.clone().tracks) {
    const dot = track.name.lastIndexOf('.');
    const bone = resolve(track.name.slice(0, dot));
    if (bone === null) {
      continue;
    }
    if (isNativeCrouchClip(clip.name) && track.name.slice(dot) === '.position') {
      const target = bonesByName.get(bone);
      const bind = target ? bindPositions.get(target) : undefined;
      if (bind) {
        for (let index = 0; index < track.values.length; index++) track.values[index] += bind[index % 3];
      }
    }
    track.name = `${bone}${track.name.slice(dot)}`;
    tracks.push(track);
  }

  return new AnimationClip(clip.name, clip.duration, tracks);
}

function boneResolver(bonesByName: Map<string, Bone>, rootBoneName?: string): (name: string) => null | string {
  const byKey = new Map<string, string>();
  for (const name of bonesByName.keys()) {
    byKey.set(normalizeBone(name), name);
  }
  // Map the animation's root key (`root`/`normal`) onto the skeleton's real root, even if it's renamed
  // (mods sometimes rename it) — otherwise the root track is dropped and the body keeps its bind facing.
  if (rootBoneName) {
    byKey.set('root', rootBoneName);
  }

  return (name) => byKey.get(normalizeBone(name)) ?? null;
}

/** Canonical key so IFP bone names match the skeleton (spacing-insensitive; `Normal` = root). */
function normalizeBone(name: string): string {
  const key = name.trim().toLowerCase().replace(/\s+/g, '');

  return key === 'normal' ? 'root' : key;
}
