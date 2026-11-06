import type { IfpAnimation } from '@opensa/renderware';

import { buildAnimationClip } from '@opensa/renderware';
import { type AnimationClip, VectorKeyframeTrack } from 'three';

import { isNativeCrouchClip } from '../character/crouching';

/** Preserve the authored duck root height; planar root motion remains owned by collision movement. */
export function buildNativePedClip(animation: IfpAnimation): AnimationClip {
  const clip = buildAnimationClip(animation);
  if (!isNativeCrouchClip(animation.name)) return clip;
  const root = animation.bones.find((bone) => bone.boneId === 0);
  if (!root?.frames.some((frame) => frame.translation)) return clip;
  clip.tracks.push(
    new VectorKeyframeTrack(
      `${root.name.trim()}.position`,
      root.frames.map((frame) => frame.time / 60),
      root.frames.flatMap((frame) => [0, 0, frame.translation?.[2] ?? 0]),
    ),
  );

  return clip;
}
