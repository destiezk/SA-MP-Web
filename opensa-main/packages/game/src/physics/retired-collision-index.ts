import type { Rapier } from './rapier';

type RapierWorld = InstanceType<Rapier['World']>;

/** Rapier 0.19.3 can retain an invalid BVH root after the last world colliders
 * retire. Only call with no bodies or the sole persistent character capsule:
 * there are no live contact pairs whose warm-start state must be preserved.
 */
export function resetRetiredCollisionIndex(world: RapierWorld, rapier: Rapier): void {
  const broadPhase = world.broadPhase.raw;
  const narrowPhase = world.narrowPhase.raw;
  // Character/vehicle controllers retain these JS wrappers. Transfer the fresh
  // owned raw indexes into them so existing controllers keep valid references.
  world.broadPhase.raw = new rapier.BroadPhase().raw;
  world.narrowPhase.raw = new rapier.NarrowPhase().raw;
  broadPhase.free();
  narrowPhase.free();
  world.colliders.forEach((collider) => {
    collider.setTranslation(collider.translation());
    collider.setRotation(collider.rotation());
  });
}
