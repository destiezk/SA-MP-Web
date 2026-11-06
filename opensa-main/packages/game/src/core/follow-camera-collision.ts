import { type PerspectiveCamera, Vector3 } from 'three';

import type { Vec3 } from '../interfaces/world-adapter.interface';

/** Native GTA Z-up origin/unit direction; returns sphere travel distance to authored collision. */
export type FollowCameraCollisionQuery = (
  origin: Vec3,
  direction: Vec3,
  maxDistance: number,
  radius: number,
) => null | number;

const FOLLOW_NEAR = 0.1;
const CLEARANCE = 0.03;
const EPSILON = 1e-6;

/** Conservative near-plane sphere, with immediate obstruction response and eased outward recovery. */
export class FollowCameraCollision {
  private distance: null | number = null;
  private previousNear: null | number = null;
  private query: FollowCameraCollisionQuery | null = null;
  private readonly direction = new Vector3();
  private readonly offset = new Vector3();

  /** Mutates the desired scene-space position and raised pivot using actual physics queries only. */
  constrain(camera: PerspectiveCamera, target: Vector3, pivot: Vector3, delta: number, recovery: number): void {
    if (!this.query) return;
    if (camera.near !== FOLLOW_NEAR) {
      this.previousNear = camera.near;
      camera.near = FOLLOW_NEAR;
      camera.updateProjectionMatrix();
    }
    const tangent = Math.tan((camera.getEffectiveFOV() * Math.PI) / 360);
    const radius = camera.near * Math.sqrt(1 + tangent * tangent * (1 + camera.aspect * camera.aspect));
    // The configured raised look point may cross a low ceiling before the orbit itself does.
    this.offset.copy(camera.position).sub(pivot);
    this.direction.copy(pivot).sub(target);
    const height = this.direction.length();
    if (height > EPSILON) {
      this.direction.multiplyScalar(1 / height);
      pivot.copy(target).addScaledVector(this.direction, this.allowedDistance(target, height, radius));
    }
    camera.position.copy(pivot).add(this.offset);
    this.direction.copy(camera.position).sub(pivot);
    const requested = this.direction.length();
    if (requested <= EPSILON) return;
    this.direction.multiplyScalar(1 / requested);
    const allowed = this.allowedDistance(pivot, requested, radius);
    const alpha = 1 - Math.exp(-Math.max(0, recovery * delta));
    this.distance =
      this.distance === null ? allowed : Math.min(allowed, this.distance + (allowed - this.distance) * alpha);
    camera.position.copy(pivot).addScaledVector(this.direction, this.distance);
    if (this.distance > EPSILON) camera.lookAt(pivot);
  }

  reset(camera: PerspectiveCamera): void {
    this.distance = null;
    if (this.previousNear !== null) {
      camera.near = this.previousNear;
      camera.updateProjectionMatrix();
      this.previousNear = null;
    }
  }

  setQuery(query: FollowCameraCollisionQuery | null, camera: PerspectiveCamera): void {
    this.reset(camera);
    this.query = query;
  }

  private allowedDistance(origin: Vector3, distance: number, radius: number): number {
    const hit = this.query!(
      [origin.x, -origin.z, origin.y],
      [this.direction.x, -this.direction.z, this.direction.y],
      distance,
      radius,
    );

    return hit === null ? distance : Math.max(0, Math.min(distance, hit - CLEARANCE));
  }
}
