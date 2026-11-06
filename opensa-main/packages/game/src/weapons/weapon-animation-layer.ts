import { AnimationClip, type Bone } from 'three';

/** Native firearm associations are partial: root, pelvis and legs remain owned by locomotion. */
export function weaponUpperBodyClip(clip: AnimationClip, bones: ReadonlyMap<string, Bone>): AnimationClip {
  const tracks = clip.tracks.filter((track) => {
    const name = track.name.slice(0, track.name.lastIndexOf('.'));
    const bone = bones.get(name);
    if (!bone) return false;
    const id = bone.userData.hanimId as number | undefined;
    if (id !== undefined) return (id >= 2 && id <= 8) || (id >= 21 && id <= 36) || [201, 301, 302].includes(id);
    const key = name
      .toLowerCase()
      .replace(/^bip01\s*/, '')
      .replace(/\s+/g, '');

    return /^(?:spine\d*|neck|head|jaw|[lr]brow|[lr]breast|belly|[lr]clavicle|[lr](?:upperarm|forearm|hand|finger\d*))$/.test(
      key,
    );
  });

  return new AnimationClip(
    `${clip.name}:weapon-upper`,
    clip.duration,
    tracks.map((track) => track.clone()),
  );
}
