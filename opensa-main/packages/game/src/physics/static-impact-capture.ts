import type { NativeStaticImpactContact, NativeStaticImpactMotion } from '../vehicle/native-static-impact-policy';
import type { ColliderSurfaces } from './collider-surfaces';
import type { Rapier } from './rapier';

export interface StaticImpactBatch {
  contacts: readonly NativeStaticImpactContact[];
  /** Derived first TGS substep, before warmstart. Later constraint velocities are not reconstructed. */
  motion: NativeStaticImpactMotion;
  motionPhase: 'first-substep-before-warmstart';
}

/** The local driver's sustained press against a registered vehicle copy (kinematic copy-yield source). */
export interface VehiclePress {
  atMs: number;
  /** Horizontal (GTA XY) retreat direction away from the owner, normalized. */
  direction: [number, number];
  /** Owner speed INTO the copy along {@link direction} (first-substep velocity, m/s). */
  speedMps: number;
}

/**
 * [JUDGEMENT] A press is the owner actually driving into the copy, not resting
 * beside a parked one; slower contacts never yield a copy.
 */
const PRESS_MIN_MPS = 0.05;
/** A press record stays valid this long; contact iteration refreshes it every step while driving. */
export const PRESS_LINGER_MS = 250;
export interface StaticImpactCallbacks {
  apply(batch: StaticImpactBatch): void;
  select(): null | Owner;
}

interface Owner {
  body: number;
  ownershipGeneration: number;
}

type World = InstanceType<Rapier['World']>;

/** Optional, synchronous capture for one owned car. Never drains the visual impact queues.
 * Rapier.js v0.19.3 / Rust v0.30.1 island_solver + velocity_solver: gravity is
 * added per solver substep; damping is written back after constraints. We support
 * only the wrapper's unlocked/default-gyro cars, no joints or user forces, and
 * fixed building contacts. This is a bounded bridge, not native solver parity.
 */
export class StaticImpactCapture {
  readonly buildings = new Set<number>();
  callbacks: null | StaticImpactCallbacks = null;
  /** Latest fresh owner press per registered copy handle (the hold seam's yield source). */
  readonly pressedVehicles = new Map<number, VehiclePress>();
  /** Vehicle-chassis bodies (kinematic streamed copies, dynamic unowned twins): admitted movable obstacles. */
  readonly vehicles = new Set<number>();
  private fixedStep = 0;

  constructor(
    private readonly world: World,
    private readonly surfaces: ColliderSurfaces,
    private readonly rapier: Rapier,
    private readonly enabled: (handle: number) => boolean,
  ) {}

  afterStep(motion: NativeStaticImpactMotion | null): void {
    if (!motion || !this.callbacks) return;
    const current = this.callbacks.select();
    if (current?.body !== motion.body || current.ownershipGeneration !== motion.ownershipGeneration) return;
    const body = this.world.bodies.get(motion.body);
    if (!body || !body.isDynamic() || !body.isEnabled()) return;
    const contacts: NativeStaticImpactContact[] = [];
    let unsupported = false;
    for (let index = 0; index < body.numColliders(); index += 1) {
      const chassis = body.collider(index);
      if (!this.enabled(chassis.handle) || chassis.isSensor()) continue;
      const source = this.surfaces.resolve(chassis.handle, this.rapier.FeatureType.Face);
      this.world.contactPairsWith(chassis, (obstacle) => {
        if (!this.enabled(obstacle.handle) || obstacle.isSensor()) return;
        this.world.contactPair(chassis, obstacle, (manifold, flipped) => {
          if (manifold.numSolverContacts() === 0) return;
          const parent = obstacle.parent();
          const surface = source?.surface;
          const chassisAdmitted =
            source != null &&
            surface != null &&
            surface.piece !== null &&
            (surface.piece < 13 || surface.piece > 16) &&
            surface.material !== 60 &&
            surface.material !== 65 &&
            parent != null;
          // Registered vehicle chassis (kinematic streamed copy or dynamic unowned
          // twin) are admitted movable obstacles; native damage intensity for this
          // body never reads the obstacle's mass/velocity (ApplyCollision,
          // Physical.cpp:1000-1012), so its interpolated pose needs no motion seam.
          const vehicle =
            chassisAdmitted && (parent.isKinematic() || parent.isDynamic()) && this.vehicles.has(parent.handle);
          const building = chassisAdmitted && parent.isFixed() && this.buildings.has(parent.handle);
          if (!vehicle && !building) {
            // An unregistered movable/unknown contact could win the native
            // maximum without being evaluated. Refuse the entire batch.
            unsupported = true;

            return;
          }
          const normal = manifold.normal();
          const sign = flipped ? 1 : -1;
          const normalIntoBody = [normal.x * sign, normal.y * sign, normal.z * sign] as const;
          if (vehicle && parent !== null) this.recordPress(parent.handle, normalIntoBody, motion);
          for (let contact = 0; contact < manifold.numSolverContacts(); contact += 1) {
            const point = manifold.solverContactPoint(contact);
            contacts.push({
              body: motion.body,
              chassisCollider: chassis.handle,
              fixedStep: motion.fixedStep,
              normalIntoBody,
              obstacle: {
                authored: true,
                body: parent.handle,
                bodyType: building ? 'fixed' : parent.isKinematic() ? 'kinematic' : 'dynamic',
                collider: obstacle.handle,
                kind: building ? 'building' : 'vehicle',
                response: 'hard',
                sensor: false,
              },
              ownershipGeneration: motion.ownershipGeneration,
              point: [point.x, point.y, point.z],
            });
          }
        });
      });
    }
    if (!unsupported && contacts.length) {
      this.callbacks.apply({ contacts, motion, motionPhase: 'first-substep-before-warmstart' });
    }
  }

  beforeStep(seconds: number): NativeStaticImpactMotion | null {
    this.fixedStep += 1;
    const owner = this.callbacks?.select();
    if (!owner || this.world.impulseJoints.len() || this.world.multibodyJoints.len()) return null;
    const body = this.world.bodies.get(owner.body);
    if (!body || !body.isDynamic() || !body.isEnabled() || body.isSleeping()) return null;
    if (this.world.maxCcdSubsteps > 1) return null;
    // Queued forces/torques require a different incoming-motion seam. Ordinary
    // raycast wheels directly update velocity before this callback instead.
    if (!zero(body.userForce()) || !zero(body.userTorque())) return null;
    const iterations = this.world.numSolverIterations + body.additionalSolverIterations();
    if (!Number.isInteger(iterations) || iterations <= 0 || !Number.isFinite(seconds) || seconds <= 0) return null;
    const velocity = body.linvel();
    const angular = body.angvel();
    const position = body.translation();
    const rotation = body.rotation();
    const com = body.worldCom();
    const gravityStep = (body.gravityScale() * seconds) / iterations;

    return {
      ...owner,
      actualWorldCom: [com.x, com.y, com.z],
      angularVelocity: [angular.x, angular.y, angular.z],
      fixedStep: this.fixedStep,
      linearVelocity: [
        velocity.x + this.world.gravity.x * gravityStep,
        velocity.y + this.world.gravity.y * gravityStep,
        velocity.z + this.world.gravity.z * gravityStep,
      ],
      position: [position.x, position.y, position.z],
      rotation: [rotation.x, rotation.y, rotation.z, rotation.w],
      seconds,
    };
  }

  /**
   * Central registry cleanup shared by every body-removal and error path
   * (PhysicsWorld.forgetColliderSurfaces).
   */
  forget(handle: number): void {
    this.buildings.delete(handle);
    this.vehicles.delete(handle);
    this.pressedVehicles.delete(handle);
  }

  /** The copy's fresh press record, or null once the press stopped lingering. */
  vehiclePressOf(handle: number): null | VehiclePress {
    const press = this.pressedVehicles.get(handle);
    if (press === undefined || Date.now() - press.atMs > PRESS_LINGER_MS) return null;

    return press;
  }

  private recordPress(
    body: number,
    normalIntoBody: readonly [number, number, number],
    motion: NativeStaticImpactMotion,
  ): void {
    const retreatX = -normalIntoBody[0];
    const retreatY = -normalIntoBody[1];
    const horizontal = Math.hypot(retreatX, retreatY);
    if (horizontal < 1e-3) return; // roof/underbody contact: nothing to yield along the ground plane
    const into = (retreatX * motion.linearVelocity[0] + retreatY * motion.linearVelocity[1]) / horizontal;
    if (into <= PRESS_MIN_MPS) return;
    this.pressedVehicles.set(body, {
      atMs: Date.now(),
      direction: [retreatX / horizontal, retreatY / horizontal],
      speedMps: into,
    });
  }
}

function zero(value: { x: number; y: number; z: number }): boolean {
  return value.x === 0 && value.y === 0 && value.z === 0;
}
