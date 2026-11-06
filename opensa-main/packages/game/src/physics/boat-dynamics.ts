import { Quaternion, Vector3 } from 'three';

import type { ModelColliders } from '../interfaces/collider.interface';
import type { Vec3, VehicleHandling } from '../interfaces/world-adapter.interface';
import type { Rapier } from './rapier';
import type { WaterHeightSampler, WaterSurfaceSample } from './water-surface';

import { BoatWake, type BoatWakePoint } from './boat-wake';

export interface BoatDynamicsSnapshot {
  forwardSpeed: number;
  kind: 'boat';
  steer: number;
  surfaceHeight: null | number;
  throttle: number;
  verticalVelocity: number;
  wakePoints: number;
  waterContacts: number;
  wheelContacts: number;
}

type Body = ReturnType<InstanceType<Rapier['World']>['createRigidBody']>;

/** Force-based nine-point hull displacement. No wheel controller, position clamp or invented water. */
export class BoatDynamics {
  private brake = 0;
  private readonly draft: number;
  private forwardSpeed = 0;
  private readonly halfWidth: number;
  private readonly min: Vec3;
  private readonly points: Vector3[];
  private steer = 0;
  private surfaceHeight: null | number = null;
  private throttle = 0;
  private readonly wake = new BoatWake();
  private waterContacts = 0;

  constructor(
    readonly body: Body,
    private readonly handling: VehicleHandling,
    shape: ModelColliders['shape'],
    private readonly sampleWater: WaterHeightSampler,
    private readonly sampleSurface?: (x: number, y: number) => null | WaterSurfaceSample,
  ) {
    const bounds = hullBounds(shape);
    this.min = bounds.min;
    const centerX = (bounds.min[0] + bounds.max[0]) / 2;
    const centerY = (bounds.min[1] + bounds.max[1]) / 2;
    const halfX = (bounds.max[0] - bounds.min[0]) / 2;
    this.halfWidth = halfX;
    const halfY = (bounds.max[1] - bounds.min[1]) / 2;
    this.points = [-1, 0, 1].flatMap((x) =>
      [-1, 0, 1].map((y) => new Vector3(centerX + x * halfX * 0.8, centerY + y * halfY * 0.8, bounds.min[2])),
    );
    this.draft = Math.max(0.08, ((bounds.max[2] - bounds.min[2]) * Math.max(1, handling.percentSubmerged ?? 20)) / 100);
  }

  setControls(throttle: number, steer: number, brake: number): void {
    this.throttle = Number.isFinite(throttle) ? Math.max(-1, Math.min(1, throttle)) : 0;
    const lock = (this.handling.steeringLock * Math.PI) / 180;
    this.steer = Number.isFinite(steer) ? Math.max(-lock, Math.min(lock, steer)) : 0;
    this.brake = Number.isFinite(brake) ? Math.max(0, Math.min(1, brake)) : 0;
  }

  snapshot(): BoatDynamicsSnapshot {
    return {
      forwardSpeed: this.forwardSpeed,
      kind: 'boat',
      steer: this.steer,
      surfaceHeight: this.surfaceHeight,
      throttle: this.throttle,
      verticalVelocity: this.body.linvel().z,
      wakePoints: this.wakeSnapshot().length,
      waterContacts: this.waterContacts,
      wheelContacts: 0,
    };
  }

  step(dt: number): void {
    this.body.resetForces(true);
    this.body.resetTorques(true);
    const boat = this.handling.boat;
    if (!boat || dt <= 0) return;
    const rotation = this.body.rotation();
    const q = new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w);
    const inverse = q.clone().invert();
    const position = this.body.translation();
    const origin = new Vector3(position.x, position.y, position.z);
    const worldCom = this.body.worldCom();
    const velocity = this.body.linvel();
    const omega = this.body.angvel();
    const angular = new Vector3(omega.x, omega.y, omega.z);
    const localVelocity = new Vector3(velocity.x, velocity.y, velocity.z).applyQuaternion(inverse);
    this.forwardSpeed = localVelocity.y;
    this.waterContacts = 0;
    this.surfaceHeight = this.sampleWater(origin.x, origin.y);
    const mass = this.handling.mass;
    const share = mass / this.points.length;
    const verticalDamping = 2 * Math.sqrt(9.81 / this.draft);
    for (const local of this.points) {
      const offset = local.clone().applyQuaternion(q);
      const point = offset.clone().add(origin);
      const surface = this.sampleSurface?.(point.x, point.y);
      const height = surface?.height ?? this.sampleWater(point.x, point.y);
      if (height === null || point.z >= height) continue;
      this.waterContacts += 1;
      const depth = height - point.z;
      const pointVelocity = angular
        .clone()
        .cross(point.clone().sub(new Vector3(worldCom.x, worldCom.y, worldCom.z)))
        .add(new Vector3(velocity.x, velocity.y, velocity.z));
      const force =
        share *
        Math.max(
          0,
          Math.min(
            9.81 * 5,
            (9.81 * depth) / this.draft - verticalDamping * (pointVelocity.z - (surface?.velocityZ ?? 0)),
          ),
        );
      this.body.addForceAtPoint({ x: 0, y: 0, z: force }, point, true);
    }
    const forward = new Vector3(0, 1, 0).applyQuaternion(q);
    this.wake.update(
      dt,
      [origin.x, origin.y, origin.z],
      [forward.x, forward.y, forward.z],
      this.halfWidth,
      this.forwardSpeed,
      this.waterContacts > 0,
    );
    if (this.waterContacts === 0) return;
    const wet = this.waterContacts / this.points.length;
    // Native resistances are multiplicative factors per 1/50s, applied in vehicle axes.
    const resistance = boat.moveResistance;
    const drag = new Vector3(
      ...[localVelocity.x, localVelocity.y, localVelocity.z].map(
        (speed, axis) => speed * (Math.pow(Math.max(0.01, Math.min(1, resistance[axis])), dt * 50 * wet) - 1) * mass,
      ),
    );
    drag.y -= localVelocity.y * (1 - Math.exp(-this.brake * 4 * dt)) * mass;
    drag.applyQuaternion(q);
    this.body.applyImpulse(drag, true);
    const localOmega = angular.clone().applyQuaternion(inverse);
    const dampedOmega = new Vector3(
      ...[localOmega.x, localOmega.y, localOmega.z].map(
        (speed, axis) => speed * Math.pow(Math.max(0.01, Math.min(1, boat.turnResistance[axis])), dt * 50 * wet),
      ),
    );
    // Angular velocity damping mirrors the native component resistance; collisions remain free.
    dampedOmega.applyQuaternion(q);
    this.body.setAngvel(dampedOmega, true);

    const thrustLocal = new Vector3(0, this.min[1] * boat.thrustY, this.min[2] * boat.thrustZ);
    const thrustPoint = thrustLocal.clone().applyQuaternion(q).add(origin);
    const waterHeight = this.sampleWater(thrustPoint.x, thrustPoint.y);
    if (waterHeight === null || thrustPoint.z - 0.5 >= waterHeight) return;
    const immersion = Math.min(1, Math.max(0, waterHeight - thrustPoint.z + 0.5) ** 2);
    const maxSpeed = Math.max(1, this.handling.maxVelocity / 3.6);
    const speedLimit = Math.max(0, 1 - Math.max(0, localVelocity.y * Math.sign(this.throttle)) / maxSpeed);
    const force = mass * this.handling.engineAccel * 5 * this.throttle * immersion * speedLimit;
    const thrust = new Vector3(Math.sin(this.steer), Math.cos(this.steer), -Math.abs(this.steer) * 0.1)
      .multiplyScalar(force)
      .applyQuaternion(q);
    const application = thrustLocal
      .clone()
      .add(new Vector3(0, 0, -boat.thrustAppZ))
      .applyQuaternion(q)
      .add(origin);
    this.body.addForceAtPoint(thrust, application, true);
    // A wet stern can steer a coasting boat as well as powered thrust; astern reverses the rudder.
    const rudder = new Vector3(Math.sin(this.steer) * localVelocity.y * mass * 0.7 * immersion, 0, 0).applyQuaternion(
      q,
    );
    this.body.addForceAtPoint(rudder, thrustPoint, true);

    if (this.throttle > 0 && new Vector3(0, 0, 1).applyQuaternion(q).z > 0) {
      const lift =
        mass *
        9.81 *
        Math.min(boat.aquaplaneLimit, localVelocity.y ** 2 * boat.aquaplaneForce * 0.0008) *
        this.throttle *
        wet;
      const liftForce = new Vector3(0, 0, Math.max(0, lift)).applyQuaternion(q);
      const liftPoint = new Vector3(0, -boat.aquaplaneOffset, 0).applyQuaternion(q).add(origin);
      this.body.addForceAtPoint(liftForce, liftPoint, true);
    }
  }

  wakeSnapshot(): readonly BoatWakePoint[] {
    return this.wake.snapshot(this.sampleWater);
  }
}

/** Authored COL bounds, not the visual sail/windscreen bounds. */
function hullBounds(shape: ModelColliders['shape']): { max: Vec3; min: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const include = (point: ArrayLike<number>): void => {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], point[axis]);
      max[axis] = Math.max(max[axis], point[axis]);
    }
  };
  for (const box of shape.boxes) {
    if (
      !box.min.every(Number.isFinite) ||
      !box.max.every(Number.isFinite) ||
      !box.max.every((value, axis) => value > box.min[axis])
    )
      continue;
    include(box.min);
    include(box.max);
  }
  for (const sphere of shape.spheres) {
    if (!Number.isFinite(sphere.radius) || sphere.radius <= 0 || !sphere.center.every(Number.isFinite)) continue;
    include(sphere.center.map((value) => value - sphere.radius));
    include(sphere.center.map((value) => value + sphere.radius));
  }
  for (let i = 0; i + 2 < shape.vertices.length; i += 3) {
    const point = shape.vertices.subarray(i, i + 3);
    if (point.every(Number.isFinite)) include(point);
  }

  return { max, min };
}
