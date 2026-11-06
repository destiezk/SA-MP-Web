import type { AnimationLibraryStatus, AnimationLibraryStore } from './animation-library-store';
import type { PoseAnimationChannelState, PoseAnimationState } from './remote-ped-rig';

import { ANIMATION_LIBRARY_POLICY } from './animation-library-policy';

export interface AnimationLibrariesSnapshot {
  /** False when the flag is off (no store was built): nothing else is reported. */
  enabled: boolean;
  libraries: AnimationLibraryRow[];
  /** Animations waiting for a loading library (local owner + live rigs); wire strings cut to 48 characters. */
  pending: { lib: string; name: string }[];
  /** Animation-id / special-action library channels of the live remote rigs (counts only). */
  poseAnimations: PoseAnimationCounts;
  totalClips: number;
  /** Source keyframe bytes held by the store only: the retargeted copies per skeleton shape and the local controller's copy are not counted. */
  totalKeyframeBytes: number;
}

/** One library row of `window.__opensaMp.animationLibraries()`. */
export interface AnimationLibraryRow {
  /** Loaded source clips of this library. */
  clips: number;
  /** Bytes of the loaded source keyframe arrays (times + values): the in-memory footprint, not the download size. */
  keyframeBytes: number;
  lib: string;
  status: AnimationLibraryStatus;
}

/** Counts of the state-driven animation channels over the live remote rigs (no ids, no names). */
export interface PoseAnimationCounts {
  /** Rigs whose foot-sync AnimationID names a clip of a non-PED library, by channel state. */
  animationId: Record<PoseAnimationChannelState, number>;
  /** Rigs with a non-zero foot-sync AnimationID right now. */
  rigsWithAnimationId: number;
  special: Record<PoseAnimationChannelState, number>;
}

/** Pending rows carry server strings: cut them. */
const MAX_PENDING_TEXT = 48;

type Pending = null | { lib: string; name: string };

/** Read-only status of the store, per library: status, clip count and in-memory keyframe bytes. */
export function animationLibrariesSnapshot(
  store: AnimationLibraryStore | undefined,
  pending: readonly Pending[] = [],
  poseStates: readonly PoseAnimationState[] = [],
): AnimationLibrariesSnapshot {
  if (store === undefined) {
    return {
      enabled: false,
      libraries: [],
      pending: [],
      poseAnimations: countPoseStates([]),
      totalClips: 0,
      totalKeyframeBytes: 0,
    };
  }
  const rows = new Map<string, AnimationLibraryRow>();
  for (const lib of policyStems()) {
    rows.set(lib, { clips: 0, keyframeBytes: 0, lib, status: store.statusOf(lib) });
  }
  let totalKeyframeBytes = 0;
  for (const [key, clip] of store.clips) {
    const row = rows.get(key.slice(0, key.indexOf(':')));
    const bytes = clip.tracks.reduce((sum, track) => sum + track.times.byteLength + track.values.byteLength, 0);
    totalKeyframeBytes += bytes;
    if (row !== undefined) {
      row.clips += 1;
      row.keyframeBytes += bytes;
    }
  }

  return {
    enabled: true,
    libraries: [...rows.values()],
    pending: pending
      .filter((entry): entry is { lib: string; name: string } => entry !== null)
      .map((entry) => ({ lib: entry.lib.slice(0, MAX_PENDING_TEXT), name: entry.name.slice(0, MAX_PENDING_TEXT) })),
    poseAnimations: countPoseStates(poseStates),
    totalClips: store.clips.size,
    totalKeyframeBytes,
  };
}

function countPoseStates(states: readonly PoseAnimationState[]): PoseAnimationCounts {
  const empty = (): Record<PoseAnimationChannelState, number> => ({
    ignored: 0,
    none: 0,
    pending: 0,
    playing: 0,
    unsupported: 0,
  });
  const counts: PoseAnimationCounts = { animationId: empty(), rigsWithAnimationId: 0, special: empty() };
  for (const state of states) {
    counts.animationId[state.id] += 1;
    counts.special[state.special] += 1;
    if (state.animationId !== 0) {
      counts.rigsWithAnimationId += 1;
    }
  }

  return counts;
}

/** Every library the policy knows (starter, opt-in tiers, denied), in policy order. */
function policyStems(): string[] {
  return [
    ...ANIMATION_LIBRARY_POLICY.starter,
    ...Object.values(ANIMATION_LIBRARY_POLICY.optIn).flat(),
    ...ANIMATION_LIBRARY_POLICY.denied,
  ];
}
