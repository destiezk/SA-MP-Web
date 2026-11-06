import type { AnimationClip, Bone } from 'three';

import type { AnimationLibraryStore } from './animation-library-store';

import { retargetClip } from '../../character/animation-controller';

/** The local character's animation controller as the host exposes it (`CharacterAnimationSystem`). */
export interface LocalClipController {
  addClips: (clips: ReadonlyMap<string, AnimationClip>) => void;
  clipDuration: (name: string) => number;
}

export interface LocalLibraryClips {
  /** `ClipLibrary.duration` for the local scripted-animation owner: PED names pass straight through. */
  duration: (name: string) => number;
  /** Call after the local controller was rebuilt (skin change): only the clip last played is carried over. */
  rebuilt: () => void;
}

export interface LocalLibraryClipsDeps {
  controller: LocalClipController;
  /** Non-PED animation libraries; undefined = the flag is off and every name is a plain PED lookup. */
  libraries: AnimationLibraryStore | undefined;
  /** The CURRENT skeleton of the local ped (it changes with the skin). */
  skeleton: () => { bonesByName: Map<string, Bone>; rootBoneName: string | undefined };
}

/**
 * Lazy `"<lib>:<name>"` clips for the LOCAL ped. A loaded library clip joins the controller the first time
 * the scripted-animation owner asks for it, after a retarget proved that at least one track matches a bone of
 * the current skeleton: `retargetClip` keeps a positive duration even when no track matched, and such a clip
 * would lock the player into a bind-pose loop with locomotion suspended. A skin change rebuilds the controller
 * without the library clips; only the last played key is re-added (a looping script never asks for a
 * duration again), everything else comes back lazily. Nothing is retargeted for clips nobody plays.
 */
export function createLocalLibraryClips(deps: LocalLibraryClipsDeps): LocalLibraryClips {
  /** key -> whether the clip animates this skeleton; reset when the skeleton changes. */
  const usable = new Map<string, boolean>();
  let activeKey: null | string = null;

  const durationOf = (name: string): number => {
    const libraries = deps.libraries;
    if (libraries === undefined || !name.includes(':')) {
      return deps.controller.clipDuration(name);
    }
    const known = usable.get(name);
    if (known === false) {
      return 0;
    }
    if (known === true && deps.controller.clipDuration(name) > 0) {
      return deps.controller.clipDuration(name);
    }
    const source = libraries.clips.get(name);
    if (source === undefined) {
      return deps.controller.clipDuration(name);
    }
    const { bonesByName, rootBoneName } = deps.skeleton();
    if (retargetClip(source, bonesByName, rootBoneName).tracks.length === 0) {
      usable.set(name, false);

      return 0;
    }
    usable.set(name, true);
    if (deps.controller.clipDuration(name) <= 0) {
      deps.controller.addClips(new Map([[name, source]]));
    }
    activeKey = name;

    return deps.controller.clipDuration(name);
  };

  return {
    duration: durationOf,
    rebuilt: (): void => {
      usable.clear();
      if (activeKey !== null) {
        durationOf(activeKey);
      }
    },
  };
}
