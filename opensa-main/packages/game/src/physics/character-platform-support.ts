import { Quaternion, Vector3 } from 'three';

import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { Rapier } from './rapier';

export interface PlatformSupport {
  body: number;
  delta: Vec3;
  localPoint: Vector3;
  nextPosition: Vector3;
  nextRotation: Quaternion;
  position: Vector3;
  rotation: Quaternion;
}
type Body = ReturnType<RapierWorld['createRigidBody']>;
type Collider = ReturnType<RapierWorld['createCollider']>;
type Controller = ReturnType<RapierWorld['createCharacterController']>;

type RapierWorld = InstanceType<Rapier['World']>;

/** Tracks an actual under-foot contact, never an object's proximity or render-time velocity.
 * Rapier's next pose is consumed by the same fixed step as the character's queued translation.
 * The local contact includes rotational transport (GTA CPhysical::GetSpeed likewise evaluates
 * angular motion at the contact offset, rather than adding the body's linear speed alone).
 */
export class CharacterPlatformSupport {
  private readonly platforms = new Set<number>();
  private readonly riders = new Map<number, PlatformSupport>();

  constructor(
    private readonly world: RapierWorld,
    private readonly rapier: Rapier,
    private readonly queryColliderEnabled: (collider: Collider) => boolean = () => true,
  ) {}

  find(body: Body, capsule: Collider, vertical: number, offset: number, minNormalZ: number): null | PlatformSupport {
    this.riders.delete(body.handle);
    if (vertical > 0) return null; // A jump detaches before the support moves.
    const p = body.translation();
    const hit = this.world.castRayAndGetNormal(
      new this.rapier.Ray(p, { x: 0, y: 0, z: -1 }),
      capsule.halfHeight() + capsule.radius() + offset + 0.001,
      true,
      this.rapier.QueryFilterFlags.EXCLUDE_SENSORS,
      capsule.collisionGroups(),
      undefined,
      body,
      this.queryColliderEnabled,
    );
    const floor = hit?.collider.parent();
    if (!hit || !floor || !this.platforms.has(floor.handle) || hit.normal.z < minNormalZ) return null;
    const position = vector(floor.translation());
    const rotation = quaternion(floor.rotation());
    const nextPosition = vector(floor.nextTranslation());
    const nextRotation = quaternion(floor.nextRotation());
    const point = new Vector3(p.x, p.y, p.z - hit.timeOfImpact);
    const localPoint = point.clone().sub(position).applyQuaternion(rotation.clone().invert());
    const nextPoint = localPoint.clone().applyQuaternion(nextRotation).add(nextPosition);
    const delta = nextPoint.sub(point);
    const support: PlatformSupport = {
      body: floor.handle,
      delta: [delta.x, delta.y, delta.z],
      localPoint,
      nextPosition,
      nextRotation,
      position,
      rotation,
    };
    this.riders.set(body.handle, support);

    return support;
  }

  /** The character sweep excludes its supporting floor: descending elevators must not be
   * blocked by that floor's previous pose. Test the endpoint against the floor's future pose
   * by transforming the ray back into its current physical pose (no world mutation needed).
   */
  groundedAt(support: PlatformSupport, endpoint: Vec3, capsule: Collider, offset: number, minNormalZ: number): boolean {
    if (!this.platforms.has(support.body)) return false;
    const inverseNext = support.nextRotation.clone().invert();
    const toCurrent = support.rotation.clone().multiply(inverseNext);
    const origin = new Vector3(...endpoint).sub(support.nextPosition).applyQuaternion(toCurrent).add(support.position);
    const down = new Vector3(0, 0, -1).applyQuaternion(toCurrent);
    const hit = this.world.castRayAndGetNormal(
      new this.rapier.Ray(origin, down),
      capsule.halfHeight() + capsule.radius() + offset + 0.001,
      true,
      this.rapier.QueryFilterFlags.EXCLUDE_SENSORS,
      capsule.collisionGroups(),
      undefined,
      undefined,
      (collider) => this.queryColliderEnabled(collider) && collider.parent()?.handle === support.body,
    );
    if (!hit) return false;
    const normal = vector(hit.normal).applyQuaternion(
      support.nextRotation.clone().multiply(support.rotation.clone().invert()),
    );

    return normal.z >= minNormalZ;
  }

  invalidate(handle: number): void {
    this.riders.delete(handle);
    for (const [rider, support] of this.riders) if (support.body === handle) this.riders.delete(rider);
  }

  register(handle: number): void {
    this.platforms.add(handle);
  }

  remove(handle: number): void {
    this.invalidate(handle);
    this.platforms.delete(handle);
  }

  /** Preserve walls/stairs in the support's own compound COL. Resolve relative walking in
   * its current pose, then transport that displacement into the queued pose. The separate
   * carry sweep checks every other body without being blocked by the old elevator floor.
   */
  walk(controller: Controller, capsule: Collider, support: PlatformSupport, desired: Vec3): Vec3 {
    const toCurrent = support.rotation.clone().multiply(support.nextRotation.clone().invert());
    const local = new Vector3(...desired).applyQuaternion(toCurrent);
    const timestep = this.world.timestep;
    // Rapier integrates contact-body velocity during sliding. This support-only query resolves
    // relative geometry with effectively zero elapsed time; explicit pose transport owns motion.
    this.world.timestep = Number.EPSILON;
    try {
      controller.computeColliderMovement(
        capsule,
        local,
        undefined,
        undefined,
        (obstacle) => this.queryColliderEnabled(obstacle) && obstacle.parent()?.handle === support.body,
      );
    } finally {
      this.world.timestep = timestep;
    }
    const movement = vector(controller.computedMovement()).applyQuaternion(toCurrent.invert());

    return [movement.x, movement.y, movement.z];
  }
}

function quaternion(value: { w: number; x: number; y: number; z: number }): Quaternion {
  return new Quaternion(value.x, value.y, value.z, value.w);
}

function vector(value: { x: number; y: number; z: number }): Vector3 {
  return new Vector3(value.x, value.y, value.z);
}
