import { Quaternion, Vector3 } from 'three';

import type {
  AuthoredColliderHit,
  ColliderBox,
  ColliderShape,
  ColliderSphere,
  ModelColliders,
} from '../interfaces/collider.interface';
import type { Vec3, VehicleHandling } from '../interfaces/world-adapter.interface';
import type { PlaneControls } from '../vehicle/plane-flight-model';
import type { QuadRiderInput } from '../vehicle/quad-lean';
import type { BoatWakeTrail } from './boat-wake';
import type { Rapier } from './rapier';
import type { WaterHeightSampler, WaterSurfaceSample } from './water-surface';

import { computeBikeBalanceTorque } from '../vehicle/bike-dynamics';
import type { HeliControls } from '../vehicle/heli-flight-model';
import { BoatDynamics, type BoatDynamicsSnapshot } from './boat-dynamics';
import { HeliDynamics, type HeliDynamicsSnapshot, nativeGravityScale } from './heli-dynamics';
import { CharacterPlatformSupport } from './character-platform-support';
import { ColliderSurfaces } from './collider-surfaces';
import { hasConvexHullVolume } from './convex-hull-volume';
import { PlaneDynamics, type PlaneDynamicsSnapshot } from './plane-dynamics';
import { QuadDynamics, type QuadDynamicsSnapshot } from './quad-dynamics';
import { resetRetiredCollisionIndex } from './retired-collision-index';
import { type StaticImpactCallbacks, StaticImpactCapture, type VehiclePress } from './static-impact-capture';

/** Gravity along GTA −Z (the world is Z-up; the −90°X is display-only). */
const GRAVITY_Z = -9.81;

/** Extra ray length below a body's half-height when testing for ground contact. */
const GROUND_EPSILON = 0.15;

/** Ground ray reach below a helicopter hull that still counts as landed (m). */
const HELI_GROUND_CLEARANCE = 0.6;

// Raycast-vehicle suspension tuning (shared by every car). Stiff + well-damped so the chassis
// rests at a small compression — the COL hull bottom sits only ~0.13 m above the wheel contact,
// so a soft/under-damped spring lets the hull sink into the road and bounce (rolling the wheels).
const SUSPENSION_REST = 0.15; // spring rest length: wheel hangs this far below its connection
const SUSPENSION_STIFFNESS = 120;
const SUSPENSION_COMPRESSION = 12; // raised above Bullet-standard 4.4 to damp the launch hop
const SUSPENSION_RELAXATION = 2.3; // Bullet-standard damping (rebound)
const SUSPENSION_MAX_TRAVEL = 0.25;
const SUSPENSION_MAX_FORCE = 40000; // carries the chassis at small compression without overshoot
/** Plane gear tuning for the native suspension line (CAutomobile::SetupSuspensionLines), measured on
 *  the RUSTLER stance: the mains carry ~80% of the parked plane — exactly the shared car force cap —
 *  so soft mains plus a softer, lightly-damped tail hold the three-point rest inside the controller's
 *  force window (the car calibration saturates the mains and the plane rocks on them, belly-first). */
const PLANE_SUSPENSION_MAINS = { compression: 5, relaxation: 0.95, stiffness: 30 };
const PLANE_SUSPENSION_TAIL = { compression: 1, relaxation: 0.3, stiffness: 10 };
const PLANE_SUSPENSION_MAX_FORCE = 60000;
/** Quad spring retune, applied when a rider registers (see {@link PhysicsWorld.setQuadRider}). The shared car
 *  spring leaves the 400 kg quad ~1.7 mm of droop headroom under the peak straight-brake pitch transfer: both
 *  the suspension force (zero at the rest length — Rapier clamps the wheel force at `length >= restLength`)
 *  and the raycast contact itself (the wheel ray reaches only `restLength + radius`, so the contact headroom
 *  equals the static compression) end there, and the recorded gate brake (samp-web/docs/NATIVE_EVIDENCE.md#aircraft-quads-2026-10-30 tune 1:
 *  one sample at 1 grounded contact) crossed it on the streamed street. Measured seam thresholds on the unit
 *  scenario (quad-suspension.test.ts, authentic quad.dff hull): the car calibration 120 loses the rear at a
 *  12 mm street seam, 90 holds 16 mm (rest origin 0.333 vs 0.338), 75 holds ~20 mm (rest 0.329) — the 2026-11-01
 *  browser re-gate step after the k90 leftovers run still pitched the plain brake deeper per m/s than lean+brake.
 *  Stiffness is the only knob that moves that window (compression = wheel load / (stiffness * mass)); rest length,
 *  travel, max force, compression and relaxation damping measured inert to it and stay on the car values. */
const QUAD_SUSPENSION_STIFFNESS = 75;
const WHEEL_FRICTION_SLIP = 10.5; // tyre grip
/** The plane's tail wheel castors: a real taildragger's tail wheel is a free caster, so its lateral grip is
 *  a fraction of the mains'. At the full tyre grip the loaded, centred, non-steering tail wheel is a
 *  ground-loop lever — its slip force acts on a 5.15 m arm behind the COM against the mains' 1.17 m
 *  restoring arm, and the two moments balance near zero (the divergent-yaw gate defect). */
const PLANE_TAIL_WHEEL_FRICTION_SLIP = 2;
const PARKING_BRAKE = 80; // holds a parked car put (released by the driver when throttling)
const CHASSIS_LINEAR_DAMPING = 0.1;
const CHASSIS_ANGULAR_DAMPING = 2; // resist pitch-dive / roll-flip / over-sharp yaw (tuned in-browser)
const CHASSIS_FRICTION = 0.4;
const CHASSIS_RESTITUTION = 0.35; // bounce off walls a little instead of sticking dead
const CONTACT_FORCE_THRESHOLD = 400; // min contact force (N) before an impact event is emitted
/** GTA cars face +Y, are Z-up; axle is left-right (X). Indices for the raycast controller. */
const FORWARD_AXIS = 1; // +Y
const UP_AXIS = 2; // +Z

// Collision groups (`membership << 16 | filter`). Vehicle chassis colliders get their own
// membership bit so the player's collider can be made to ignore them while entering/seated
// (so climbing into the dynamic car doesn't shove it), without affecting on-foot collision.
const VEHICLE_GROUP = 0x0002;
const VEHICLE_GROUPS = ((VEHICLE_GROUP << 16) | 0xffff) >>> 0;
const PLAYER_GROUPS_DEFAULT = 0xffffffff; // collide with everything (incl. standing on a car)
const PLAYER_GROUPS_IGNORE_VEHICLES = ((0xffff << 16) | (0xffff & ~VEHICLE_GROUP)) >>> 0;

/** Kinematic character-controller tuning. */
const CONTROLLER_OFFSET = 0.02; // gap kept between the capsule and obstacles
const STEP_HEIGHT = 0.4; // auto-climb kerbs/stairs up to this
const STEP_MIN_WIDTH = 0.1; // minimum landing width to step onto
const SNAP_DISTANCE = 0.4; // stay glued to ground within this (slopes/stairs going down)
const MAX_SLOPE_CLIMB = (50 * Math.PI) / 180; // can't walk up steeper than this
const MIN_SLOPE_SLIDE = (45 * Math.PI) / 180; // slides down slopes steeper than this
/** Capsule is Y-aligned in Rapier; +90° about X stands it along GTA +Z (up). */
const CAPSULE_UPRIGHT: Quat = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];

export interface BodyTransform {
  position: Vec3;
  quaternion: Quat;
}

/** Rapier's kinematic character controller (slide/autostep/snap/slope). */
export type CharacterController = ReturnType<RapierWorld['createCharacterController']>;
/** Result of advancing a kinematic character one step. */
export interface CharacterMove {
  /** A real floor contact with stationary support; dynamic/moving landing injury is not implemented. */
  fallDamageSupported?: boolean;
  grounded: boolean;
  movement: Vec3;
}

/** A contact-force impact between two bodies in a step (for vehicle collision damage). */
export interface Impact {
  bodyA: null | number;
  bodyB: null | number;
  force: number; // max contact force magnitude (N)
  point: null | Vec3; // world-space contact point (where the hit landed), if available
}
/** Rapier's raycast vehicle controller (engine/brake/steer, suspension, wheels). */
export type VehicleController = ReturnType<RapierWorld['createVehicleController']>;
/** One raycast wheel: its hub position in vehicle space + rolling radius. `front` steers; rear wheels
 *  take a suspension's `rear` overrides (plane tail gear) — absent in older fixtures. */
export interface VehicleWheelSpec {
  connection: Vec3;
  front?: boolean;
  radius: number;
}

/** Per-wheel suspension bundle for {@link PhysicsWorld.createDynamicVehicle}; every field defaults to
 *  the shared car calibration, so callers without one (cars/helis/bikes) stay byte-identical. */
export interface VehicleSuspensionTuning {
  compression: number;
  maxForce: number;
  relaxation: number;
  restLength: number;
  stiffness: number;
  /** Max suspension travel (Rapier clamps the spring below `restLength - travel` and zeroes the
   *  wheel force there). Must span the *dynamic* compression, not just the resting length. */
  travel: number;
  /** The rear wheels castor (the plane's tail gear); absent for the shared car calibration. */
  planeTailWheel?: boolean;
  /** Rear-wheel overrides (the plane's tail gear); each field falls back to the main value. */
  rear?: { compression: number; relaxation: number; stiffness: number };
}

/** Native plane suspension rest length: keep the shared connection raise, extend the spring to the
 *  native line end dummy + lower - radius (CAutomobile::SetupSuspensionLines, Automobile.cpp:2562-2563).
 *  RUSTLER: 0.15 - (-0.20) = 0.35. Falls back to the shared car constant without row limits. */
export function planeSuspensionRest(handling: VehicleHandling): number {
  const lower = handling.suspensionLowerLimit;

  return typeof lower === 'number' && Number.isFinite(lower) && lower < 0 ? SUSPENSION_REST - lower : SUSPENSION_REST;
}

/** The plane's suspension line: the rest length above plus mains/tail tuning measured on the RUSTLER
 *  stance (a taildragger must hold three-point without saturating the wheel force cap). The travel
 *  extends the car headroom past the plane's longer rest: Rapier zeroes the wheel force once the
 *  spring compresses below `restLength - travel`, and the soft tail gear (stiffness 10) swings
 *  through ~0.37 m of dynamic compression while it catches the settle — the car window
 *  (restLength − 0.25 = 0.10) cut the tail force mid-catch and the plane pitched over its tail
 *  (the gear-rest regression). */
export function planeSuspensionTuning(handling: VehicleHandling): VehicleSuspensionTuning {
  const restLength = planeSuspensionRest(handling);

  return {
    compression: PLANE_SUSPENSION_MAINS.compression,
    maxForce: PLANE_SUSPENSION_MAX_FORCE,
    relaxation: PLANE_SUSPENSION_MAINS.relaxation,
    restLength,
    stiffness: PLANE_SUSPENSION_MAINS.stiffness,
    travel: restLength + SUSPENSION_MAX_TRAVEL,
    planeTailWheel: true,
    rear: {
      compression: PLANE_SUSPENSION_TAIL.compression,
      relaxation: PLANE_SUSPENSION_TAIL.relaxation,
      stiffness: PLANE_SUSPENSION_TAIL.stiffness,
    },
  };
}

/** The shared car calibration as a suspension bundle — the default that keeps every non-plane
 *  vehicle byte-identical. */
const CAR_SUSPENSION: VehicleSuspensionTuning = {
  compression: SUSPENSION_COMPRESSION,
  maxForce: SUSPENSION_MAX_FORCE,
  relaxation: SUSPENSION_RELAXATION,
  restLength: SUSPENSION_REST,
  stiffness: SUSPENSION_STIFFNESS,
  travel: SUSPENSION_MAX_TRAVEL,
};

/** The quad's suspension bundle: the shared car calibration with the measured softer spring (see
 *  {@link QUAD_SUSPENSION_STIFFNESS}); every other field is the untouched car value, so the parked
 *  stance and the controller behaviour carry over and only the brake-droop window widens. The spawn
 *  path keeps its default bundle (the spawn call has no quad kind/handling — canvas-host falls
 *  through to {@link PhysicsWorld.createDynamicVehicle}); this bundle reaches the wheels when the
 *  rider registers in {@link PhysicsWorld.setQuadRider}. */
export function quadSuspensionTuning(): VehicleSuspensionTuning {
  return {
    compression: CAR_SUSPENSION.compression,
    maxForce: CAR_SUSPENSION.maxForce,
    relaxation: CAR_SUSPENSION.relaxation,
    restLength: CAR_SUSPENSION.restLength,
    stiffness: QUAD_SUSPENSION_STIFFNESS,
    travel: CAR_SUSPENSION.travel,
  };
}

type Quat = [number, number, number, number];

type RapierBody = ReturnType<RapierWorld['createRigidBody']>;
type RapierWorld = InstanceType<Rapier['World']>;

/**
 * Thin wrapper over a Rapier world (GTA Z-up). Creates dynamic/static box bodies
 * and reads body transforms back for the ECS. Bodies are addressed by their
 * integer handle, which the `RigidBody` component stores per entity.
 */
export class PhysicsWorld {
  private completedSteps = 0;
  private readonly bikes = new Map<
    VehicleController,
    {
      body: RapierBody;
      handling: VehicleHandling;
      riderActive: boolean;
      riderLean: number;
      steer: number;
      targetLean: number;
      targetPitch: number;
      wheels: readonly VehicleWheelSpec[];
    }
  >();
  private readonly boats = new Map<number, BoatDynamics>();
  private readonly helis = new Map<number, HeliDynamics>();
  /** Contact-force impacts for the breakable trigger (drained by {@link takeBreakableImpacts}). */
  private breakableImpacts: Impact[] = [];
  private readonly cameraCollisionDisabled = new Set<number>();
  private readonly characterBodies = new Set<number>();
  private readonly colliderSurfaces = new ColliderSurfaces();
  /** Rapier 0.19 retains disabled query entries and contact manifolds. Preserve the native group
   * mask while using an empty mask to retire contacts; query callbacks use only these JS handles. */
  private readonly disabledQueryColliders = new Map<number, number>();
  private readonly events: InstanceType<Rapier['EventQueue']>;
  private readonly externallyDrivenVehicles = new Set<number>();
  /** Contact-force impacts collected during the last {@link step} (drained by {@link takeImpacts}). */
  private impacts: Impact[] = [];
  private readonly platformSupport: CharacterPlatformSupport;
  private readonly planes = new Map<number, PlaneDynamics>();
  private readonly quads = new Map<number, QuadDynamics>();
  private readonly rapier: Rapier;
  private readonly staticImpacts: StaticImpactCapture;
  /** Raycast vehicle controllers, advanced before each {@link step}. */
  private readonly vehicles: VehicleController[] = [];
  private readonly world: RapierWorld;
  constructor(rapier: Rapier) {
    this.rapier = rapier;
    this.world = new rapier.World({ x: 0, y: 0, z: GRAVITY_Z });
    this.events = new rapier.EventQueue(true);
    this.platformSupport = new CharacterPlatformSupport(this.world, rapier, this.queryColliderEnabled);
    this.staticImpacts = new StaticImpactCapture(
      this.world,
      this.colliderSurfaces,
      rapier,
      (handle) => !this.disabledQueryColliders.has(handle),
    );
  }

  boatWakeTrails(): readonly BoatWakeTrail[] {
    return [...this.boats.entries()].map(([body, boat]) => ({ body, points: boat.wakeSnapshot() }));
  }

  /** The wrapper creates unlocked cars with default gyroscopic forces disabled. */
  captureStaticDriverImpacts(callbacks: StaticImpactCallbacks): void {
    this.staticImpacts.callbacks = callbacks;
  }

  /** A dynamic box (half-extents) at a Z-up position; returns its body handle. */
  createBox(position: Vec3, halfExtents: Vec3): number {
    const body = this.world.createRigidBody(this.rapier.RigidBodyDesc.dynamic().setTranslation(...position));
    this.world.createCollider(this.rapier.ColliderDesc.cuboid(...halfExtents), body);

    return body.handle;
  }

  /** A dynamic character box: rotations locked (stays upright) + high friction. */
  createCharacterBody(position: Vec3, halfExtents: Vec3): number {
    const body = this.world.createRigidBody(
      this.rapier.RigidBodyDesc.dynamic()
        .setTranslation(...position)
        .lockRotations(),
    );
    this.world.createCollider(this.rapier.ColliderDesc.cuboid(...halfExtents).setFriction(1), body);

    return body.handle;
  }

  /**
   * Create a kinematic character controller (Z-up) configured for sliding,
   * auto-stepping kerbs/stairs, snapping to ground, and a climbable slope limit.
   */
  createCharacterController(
    offset = CONTROLLER_OFFSET,
    options: { autostep?: boolean; snap?: boolean } = {},
  ): CharacterController {
    const controller = this.world.createCharacterController(offset);
    controller.setUp({ x: 0, y: 0, z: 1 }); // world is Z-up (default is Y-up)
    controller.setSlideEnabled(true);
    if (options.autostep ?? true) {
      controller.enableAutostep(STEP_HEIGHT, STEP_MIN_WIDTH, true);
    }
    if (options.snap ?? true) {
      controller.enableSnapToGround(SNAP_DISTANCE);
    }
    controller.setMaxSlopeClimbAngle(MAX_SLOPE_CLIMB);
    controller.setMinSlopeSlideAngle(MIN_SLOPE_SLIDE);
    controller.setApplyImpulsesToDynamicBodies(true);

    return controller;
  }

  /** Two authored hubs and the normal raycast suspension, with grounded balance torque. */
  createDynamicBike(
    position: Vec3,
    heading: number,
    shape: ModelColliders['shape'] | null,
    mass: number,
    wheels: readonly VehicleWheelSpec[],
    halfExtents: [number, number, number],
    handling: VehicleHandling,
  ): { body: number; controller: VehicleController } {
    if (wheels.length !== 2 || !handling.bike || !shape) {
      throw new Error('A bike requires authored collision, two authored wheels and bike handling');
    }
    const vehicle = this.createDynamicVehicle(position, heading, shape, mass, wheels, halfExtents, true);
    const body = this.world.getRigidBody(vehicle.body);
    body.setAngularDamping(0.5);
    this.configureVehicleMass(body, handling);
    const grip = handling.tractionMultiplier;
    if (grip !== undefined && Number.isFinite(grip) && grip > 0) {
      wheels.forEach((_, index) => vehicle.controller.setWheelFrictionSlip(index, grip));
    }
    this.bikes.set(vehicle.controller, {
      body,
      handling,
      riderActive: true,
      riderLean: 0,
      steer: 0,
      targetLean: 0,
      targetPitch: 0,
      wheels,
    });

    return vehicle;
  }

  /**
   * A helicopter: the normal raycast skid contacts plus native flight (see {@link HeliDynamics}). Rapier damping is
   * off and gravity is scaled to the native 0.008/frame^2 [JUDGEMENT: the world's 9.81 m/s^2 is kept for everything else].
   */
  createDynamicHeli(
    position: Vec3,
    heading: number,
    shape: ModelColliders['shape'] | null,
    mass: number,
    wheels: readonly VehicleWheelSpec[],
    halfExtents: [number, number, number],
    handling: VehicleHandling,
  ): { body: number; controller: VehicleController } {
    if (!handling.flying) throw new Error('A helicopter requires its native $ flying handling row');
    const vehicle = this.createDynamicVehicle(position, heading, shape, mass, wheels, halfExtents);
    const body = this.world.getRigidBody(vehicle.body);
    body.setLinearDamping(0);
    body.setAngularDamping(0);
    body.setGravityScale(nativeGravityScale(-GRAVITY_Z), true);
    this.configureVehicleMass(body, handling);
    const drag = Number.isFinite(handling.dragMultiplier) ? (handling.dragMultiplier ?? 0) : 0;
    this.helis.set(
      vehicle.body,
      new HeliDynamics(body, handling.flying, drag / 1000 / 2, () =>
        this.isHeliGrounded(vehicle.body, vehicle.controller, wheels.length, halfExtents[2]),
      ),
    );

    return vehicle;
  }

  /**
   * Resting on the skids: any skid contact, or (helicopter models ship no wheel rig, so the hull rests on its
   * COL) the ground within a short ray below the hull. [JUDGEMENT: native tests `numContactWheels == 4`.]
   */
  private isHeliGrounded(body: number, controller: VehicleController, wheelCount: number, halfHeight: number): boolean {
    for (let i = 0; i < wheelCount; i += 1) if (controller.wheelIsInContact(i)) return true;
    const p = this.world.getRigidBody(body).translation();

    return this.raycast([p.x, p.y, p.z], [0, 0, -1], halfHeight + HELI_GROUND_CLEARANCE, body) !== null;
  }

  /**
   * A plane: the normal raycast wheel contacts (ground roll + nose-wheel steering) plus native flight
   * (see {@link PlaneDynamics}). Rapier damping is off and gravity is scaled to the native
   * 0.008/frame^2 like the helicopter [JUDGEMENT]; thrust comes from the flight model, so the wheel
   * controller only brakes and steers (engine force stays 0 while the pilot flies).
   */
  createDynamicPlane(
    position: Vec3,
    heading: number,
    shape: ModelColliders['shape'] | null,
    mass: number,
    wheels: readonly VehicleWheelSpec[],
    halfExtents: [number, number, number],
    handling: VehicleHandling,
    model: number,
  ): { body: number; controller: VehicleController } {
    if (!handling.flying) throw new Error('A plane requires its native $ flying handling row');
    const vehicle = this.createDynamicVehicle(
      position,
      heading,
      shape,
      mass,
      wheels,
      halfExtents,
      false,
      planeSuspensionTuning(handling),
    );
    const body = this.world.getRigidBody(vehicle.body);
    body.setLinearDamping(0);
    body.setAngularDamping(0);
    body.setGravityScale(nativeGravityScale(-GRAVITY_Z), true);
    this.configureVehicleMass(body, handling);
    this.planes.set(
      vehicle.body,
      new PlaneDynamics(body, handling.flying, {
        centreOfMass: handling.centerOfMass ?? [0, 0, 0],
        contactWheels: () => {
          let touching = 0;
          for (let i = 0; i < wheels.length; i += 1) if (vehicle.controller.wheelIsInContact(i)) touching += 1;

          return touching;
        },
        dragMultiplier: Number.isFinite(handling.dragMultiplier) ? (handling.dragMultiplier ?? 0) : 0,
        // The HUNTER flying row is not reachable through the handling of the spawned model; without
        // it the Hydra flies as an ordinary plane (nozzle ignored — the documented seam).
        hunter: null,
        localPlayer: true,
        model,
        steeringLock: handling.steeringLock,
        tailY: this.authoredTailY(shape, halfExtents[1]),
      }),
    );

    return vehicle;
  }

  /** Collision bound min Y (the tail the flight torques act about); `-halfExtents[1]` without authored collision. */
  private authoredTailY(shape: ModelColliders['shape'] | null, halfLength: number): number {
    let tail = Number.POSITIVE_INFINITY;
    if (shape) {
      for (const box of shape.boxes) tail = Math.min(tail, box.min[1]);
      for (const sphere of shape.spheres) tail = Math.min(tail, sphere.center[1] - sphere.radius);
      const vertices = shape.vertices;
      for (let i = 1; i < vertices.length; i += 3) tail = Math.min(tail, vertices[i]);
    }

    return Number.isFinite(tail) ? tail : -Math.abs(halfLength);
  }

  /** Whether a helicopter body rests on the ground (false for any other body). */
  heliGrounded(handle: number): boolean {
    return this.helis.get(handle)?.snapshot().grounded ?? false;
  }

  /** Authored hull + water forces, deliberately without a raycast wheel controller. */
  createDynamicBoat(
    position: Vec3,
    heading: number,
    shape: ModelColliders['shape'] | null,
    handling: VehicleHandling,
    _halfExtents: [number, number, number],
    sampleWater: WaterHeightSampler,
    sampleSurface?: (x: number, y: number) => null | WaterSurfaceSample,
  ): { body: number; controller: null } {
    if (!shape || !handling.boat || !Number.isFinite(handling.mass) || handling.mass <= 0) {
      throw new Error('A boat requires authored collision and boat handling');
    }
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), heading);
    const body = this.world.createRigidBody(
      this.rapier.RigidBodyDesc.dynamic()
        .setTranslation(...position)
        .setRotation(q)
        .setLinearDamping(0.05)
        .setAngularDamping(0.05)
        .setCanSleep(false),
    );
    try {
      this.addAuthoredVehicleHull(body, shape, handling.mass);
    } catch (error) {
      this.forgetColliderSurfaces(body);
      this.world.removeRigidBody(body);
      throw error;
    }
    this.configureVehicleMass(body, handling);
    this.boats.set(body.handle, new BoatDynamics(body, handling, shape, sampleWater, sampleSurface));

    return { body: body.handle, controller: null };
  }

  /**
   * A **dynamic** vehicle (Z-up) at a position + heading — a GTA-style raycast
   * car. The chassis collider is built from the **model's COL spheres + boxes**
   * (the convex primitives GTA itself uses for the car body; they hug the contour
   * — low hood, high cabin — and collide with the static world trimesh, which a
   * concave trimesh can't). The COL trimesh is skipped here (trimesh-vs-trimesh
   * generates no contacts) but kept by the caller for damage; a convex hull of the
   * vertices is the fallback when a COL has no primitives, then a `halfExtents`
   * box when there's no usable hull either (e.g. a modded DFF with no embedded
   * collision). Gravity + four suspension-raycast wheels rest it on its wheels and
   * collide it with the world; the returned controller drives it (engine/brake/steer).
   */
  createDynamicVehicle(
    position: Vec3,
    heading: number,
    shape: ModelColliders['shape'] | null,
    mass: number,
    wheels: readonly VehicleWheelSpec[],
    halfExtents: [number, number, number],
    authoredCollisionOnly = false,
    suspension: VehicleSuspensionTuning = CAR_SUSPENSION, // planes pass planeSuspensionTuning(handling)
  ): { body: number; controller: VehicleController } {
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), heading);
    // No CCD: on the detailed streamed world trimesh it sweeps the body's leading (front) edge
    // and catches on triangle seams → a launch "pop from the front". The chassis spheres are big
    // and the per-step motion is small, so it can't tunnel anyway.
    const body = this.world.createRigidBody(
      this.rapier.RigidBodyDesc.dynamic()
        .setTranslation(...position)
        .setRotation({ w: q.w, x: q.x, y: q.y, z: q.z })
        .setLinearDamping(CHASSIS_LINEAR_DAMPING)
        .setAngularDamping(CHASSIS_ANGULAR_DAMPING)
        // Never sleep: a sleeping chassis stops getting suspension forces and slowly sinks into
        // the collision; the first throttle then wakes it and the penetration ejects it ("launch
        // pop" only on the first drive after parking). Keeping it awake holds it on its wheels.
        .setCanSleep(false),
    );
    try {
      if (authoredCollisionOnly) this.addAuthoredVehicleHull(body, shape, mass);
      else this.addVehicleHull(body, shape, mass, halfExtents);
    } catch (error) {
      this.forgetColliderSurfaces(body);
      this.world.removeRigidBody(body);
      throw error;
    }
    this.staticImpacts.vehicles.add(body.handle);

    const controller = this.world.createVehicleController(body);
    controller.indexUpAxis = UP_AXIS;
    controller.setIndexForwardAxis = FORWARD_AXIS;
    wheels.forEach((wheel, i) => {
      const [x, y, z] = wheel.connection;
      // Connection raised by the rest length so the fully-extended wheel sits at the model hub.
      controller.addWheel(
        { x, y, z: z + SUSPENSION_REST },
        { x: 0, y: 0, z: -1 },
        { x: 1, y: 0, z: 0 },
        suspension.restLength,
        wheel.radius,
      );
      const rear = wheel.front === false ? suspension.rear : undefined;
      controller.setWheelSuspensionStiffness(i, rear?.stiffness ?? suspension.stiffness);
      controller.setWheelSuspensionCompression(i, rear?.compression ?? suspension.compression);
      controller.setWheelSuspensionRelaxation(i, rear?.relaxation ?? suspension.relaxation);
      controller.setWheelMaxSuspensionTravel(i, suspension.travel);
      controller.setWheelMaxSuspensionForce(i, suspension.maxForce);
      controller.setWheelFrictionSlip(
        i,
        wheel.front === false && suspension.planeTailWheel ? PLANE_TAIL_WHEEL_FRICTION_SLIP : WHEEL_FRICTION_SLIP,
      );
      controller.setWheelBrake(i, PARKING_BRAKE); // parked until a driver throttles
    });
    this.vehicles.push(controller);

    return { body: body.handle, controller };
  }

  /**
   * A kinematic, position-based **capsule** body (Z-aligned) at a Z-up position —
   * the player's movement collider. Returns the body + collider handles. Kinematic
   * bodies ignore world gravity; the caller integrates it and drives the body via
   * {@link moveCharacter}.
   */
  createKinematicCapsule(position: Vec3, radius: number, halfHeight: number): { body: number; collider: number } {
    const body = this.world.createRigidBody(
      this.rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(...position),
    );
    const collider = this.world.createCollider(
      this.rapier.ColliderDesc.capsule(halfHeight, radius).setRotation({
        w: CAPSULE_UPRIGHT[3],
        x: CAPSULE_UPRIGHT[0],
        y: CAPSULE_UPRIGHT[1],
        z: CAPSULE_UPRIGHT[2],
      }),
      body,
    );

    this.characterBodies.add(body.handle);

    return { body: body.handle, collider: collider.handle };
  }

  /** Authored server-object COL, kept kinematic so moving platforms have a physical velocity. */
  createKinematicObjectCollider(shape: ModelColliders['shape'], position: Vec3, quaternion: Quat): null | number {
    const body = this.world.createRigidBody(
      this.rapier.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(...position)
        .setRotation({ w: quaternion[3], x: quaternion[0], y: quaternion[1], z: quaternion[2] }),
    );
    if (this.addShapes(body, shape) === 0) {
      this.forgetColliderSurfaces(body);
      this.world.removeRigidBody(body);

      return null;
    }
    this.platformSupport.register(body.handle);

    return body.handle;
  }

  /** Non-owned server vehicles retain their authored chassis without taking local driving authority. */
  createKinematicVehicleCollider(
    shape: ModelColliders['shape'] | null,
    position: Vec3,
    quaternion: Quat,
  ): null | number {
    const body = this.world.createRigidBody(
      this.rapier.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(...position)
        .setRotation({ w: quaternion[3], x: quaternion[0], y: quaternion[1], z: quaternion[2] }),
    );
    try {
      this.addAuthoredVehicleHull(body, shape, 0);
    } catch {
      this.forgetColliderSurfaces(body);
      this.world.removeRigidBody(body);

      return null;
    }
    this.staticImpacts.vehicles.add(body.handle);
    this.setBodyEnabled(body.handle, false);

    return body.handle;
  }

  /** A fixed (static) box, e.g. a temporary ground; returns its body handle. */
  createStaticBox(position: Vec3, halfExtents: Vec3): number {
    const body = this.world.createRigidBody(this.rapier.RigidBodyDesc.fixed().setTranslation(...position));
    this.world.createCollider(this.rapier.ColliderDesc.cuboid(...halfExtents), body);

    return body.handle;
  }

  /**
   * Build static colliders for the bound map collision: one fixed body per
   * placement (Z-up translation + rotation decomposed from its matrix) carrying
   * the model's trimesh + box + sphere shapes (model space). Returns the created
   * body **handles** (for {@link removeBodies} when a cell unloads); placements
   * whose shapes were all degenerate create no body. `onBreakable` (plan 045) is
   * called with each created breakable-prop body's instance key + handle, so the
   * caller can drop that one body when the prop is smashed.
   */
  createStaticColliders(
    models: readonly ModelColliders[],
    onBreakable?: (key: string, handle: number) => void,
  ): number[] {
    const translation = new Vector3();
    const rotation = new Quaternion();
    const scale = new Vector3();
    const handles: number[] = [];

    for (const model of models) {
      model.transforms.forEach((matrix, index) => {
        matrix.decompose(translation, rotation, scale);
        const body = this.world.createRigidBody(
          this.rapier.RigidBodyDesc.fixed()
            .setTranslation(translation.x, translation.y, translation.z)
            .setRotation({ w: rotation.w, x: rotation.x, y: rotation.y, z: rotation.z }),
        );
        if (this.addShapes(body, model.shape) > 0) {
          handles.push(body.handle);
          if (model.nativeCollisionKind === 'building') this.staticImpacts.buildings.add(body.handle);
          const key = model.instanceKeys?.[index];
          if (key !== undefined) {
            onBreakable?.(key, body.handle);
          }
        } else {
          this.forgetColliderSurfaces(body);
          this.world.removeRigidBody(body); // no usable shape — don't keep an empty body
        }
      });
    }

    return handles;
  }

  dispose(): void {
    this.boats.clear();
    this.helis.clear();
    this.planes.clear();
    this.quads.clear();
    this.bikes.clear();
    this.colliderSurfaces.clear();
    this.staticImpacts.callbacks = null;
    this.staticImpacts.buildings.clear();
    this.staticImpacts.pressedVehicles.clear();
    this.world.free();
  }

  /** Resolve only a completed vehicle exit against the real standing capsule and authored solids. */
  findVehicleExitPosition(playerCollider: number, vehicleBody: number, doorway: Vec3): null | Vec3 {
    const capsule = this.world.getCollider(playerCollider);
    const halfHeight = capsule.halfHeight() + capsule.radius();
    const lift = halfHeight + CONTROLLER_OFFSET;
    const origin = { x: doorway[0], y: doorway[1], z: doorway[2] + lift };
    const rotation = capsule.rotation();
    const shape = capsule.shape;
    const enabled = (obstacle: ReturnType<RapierWorld['getCollider']>): boolean =>
      this.queryColliderEnabled(obstacle) && obstacle.parent()?.handle !== vehicleBody;
    const intersects = (position: { x: number; y: number; z: number }): boolean =>
      this.world.intersectionWithShape(
        position,
        rotation,
        shape,
        this.rapier.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        capsule,
        capsule.parent() ?? undefined,
        enabled,
      ) !== null;
    if (intersects(origin)) return null;
    const hit = this.world.castShape(
      origin,
      rotation,
      { x: 0, y: 0, z: -1 },
      shape,
      CONTROLLER_OFFSET,
      lift * 2,
      true,
      this.rapier.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      capsule,
      capsule.parent() ?? undefined,
      enabled,
    );
    // An unsupported doorway remains an ordinary fall, never a fabricated standing height.
    if (hit === null) return [...doorway];
    if (hit.normal1.z < Math.cos(MAX_SLOPE_CLIMB)) return null;
    const position = { x: origin.x, y: origin.y, z: origin.z - hit.time_of_impact };

    return intersects(position) ? null : [position.x, position.y, position.z];
  }

  getAngvel(handle: number): Vec3 {
    const velocity = this.world.getRigidBody(handle).angvel();

    return [velocity.x, velocity.y, velocity.z];
  }

  /** Read current solver contacts on the body's solid colliders after the last step.
   * A snapshot cannot rule out contacts between browser samples. */
  bodyContactSnapshot(handle: number): { collider: number; otherBody: null | number; otherCollider: number; points: number }[] {
    const body = this.world.getRigidBody(handle);
    const contacts: { collider: number; otherBody: null | number; otherCollider: number; points: number }[] = [];
    for (let i = 0; i < body.numColliders(); i += 1) {
      const collider = body.collider(i);
      if (!collider.isEnabled() || collider.isSensor()) continue;
      this.world.contactPairsWith(collider, (other) => {
        if (!other.isEnabled() || other.isSensor()) return;
        this.world.contactPair(collider, other, (manifold) => {
          const points = manifold.numSolverContacts();
          if (points > 0) contacts.push({ collider: collider.handle, otherBody: other.parent()?.handle ?? null, otherCollider: other.handle, points });
        });
      });
    }

    return contacts;
  }

  /** Linear velocity of a body (Z-up). */
  getLinvel(handle: number): Vec3 {
    const v = this.world.getRigidBody(handle).linvel();

    return [v.x, v.y, v.z];
  }

  /**
   * Pin a (dynamic) body at a fixed transform with zero velocity — used to hold a parked
   * car perfectly still while the player slides in/out, so the kinematic rider can't shove it.
   */
  holdBody(handle: number, position: Vec3, quaternion: Quat): void {
    const body = this.world.getRigidBody(handle);
    const p = { x: position[0], y: position[1], z: position[2] };
    const q = { w: quaternion[3], x: quaternion[0], y: quaternion[1], z: quaternion[2] };
    body.setTranslation(p, true);
    body.setRotation(q, true);
    if (this.externallyDrivenVehicles.has(handle)) {
      body.setNextKinematicTranslation(p);
      body.setNextKinematicRotation(q);
    }
    body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  /**
   * Make the player's collider ignore (or again collide with) vehicle chassis. Used
   * while entering/seated so climbing into the dynamic car doesn't shove it; restored
   * on foot so the player can stand on / bump a car.
   */
  ignoreVehicles(colliderHandle: number, ignore: boolean): void {
    const groups = ignore ? PLAYER_GROUPS_IGNORE_VEHICLES : PLAYER_GROUPS_DEFAULT;
    if (this.disabledQueryColliders.has(colliderHandle)) this.disabledQueryColliders.set(colliderHandle, groups);
    else this.world.getCollider(colliderHandle).setCollisionGroups(groups);
  }

  /** True if a downward ray from the body hits something within half-height (+ ε). */
  isGrounded(handle: number, halfHeight: number, epsilon = GROUND_EPSILON): boolean {
    const body = this.world.getRigidBody(handle);
    const p = body.translation();
    const ray = new this.rapier.Ray({ x: p.x, y: p.y, z: p.z }, { x: 0, y: 0, z: -1 });
    const hit = this.world.castRay(
      ray,
      halfHeight + epsilon,
      true,
      undefined,
      undefined,
      undefined,
      body,
      this.queryColliderEnabled,
    );

    return hit !== null;
  }

  /** True for a vehicle chassis body (the local dynamic twin or a kinematic remote copy); server-object and map colliders are not. */
  isVehicleBody(handle: number): boolean {
    return this.staticImpacts.vehicles.has(handle);
  }

  isVehicleExternallyDriven(handle: number): boolean {
    return this.externallyDrivenVehicles.has(handle);
  }

  /**
   * Advance a kinematic capsule one step: ask the controller for the
   * collision-corrected movement for `desired` (slides along obstacles, climbs
   * steps, snaps to ground), queue it as the body's next translation, and return
   * the applied movement + whether the character ended up grounded.
   */
  moveCharacter(controller: CharacterController, body: number, collider: number, desired: Vec3): CharacterMove {
    const rigidBody = this.world.getRigidBody(body);
    const capsule = this.world.getCollider(collider);
    const platform = this.platformSupport.find(
      rigidBody,
      capsule,
      desired[2],
      controller.offset(),
      Math.cos(controller.maxSlopeClimbAngle()),
    );
    // A gravity sweep starting inside Rapier's floor offset can spend all sliding
    // iterations on zero-time contacts. Keep grounded movement tangential, but
    // confirm support every step so destroyed floors and ledges still cause a fall.
    const supported =
      desired[2] < 0 &&
      (platform !== null ||
        (controller.computedGrounded() &&
          this.isGrounded(body, capsule.halfHeight() + capsule.radius(), controller.offset() + 0.001)));
    const walking: Vec3 = [desired[0], desired[1], supported ? 0 : desired[2]];
    const movement = platform ? this.platformSupport.walk(controller, capsule, platform, walking) : walking;
    controller.computeColliderMovement(
      capsule,
      {
        x: movement[0] + (platform?.delta[0] ?? 0),
        y: movement[1] + (platform?.delta[1] ?? 0),
        z: movement[2] + (platform?.delta[2] ?? 0),
      },
      undefined,
      capsule.collisionGroups(),
      (obstacle): boolean =>
        this.queryColliderEnabled(obstacle) && (platform === null || obstacle.parent()?.handle !== platform.body),
    );
    const m = controller.computedMovement();
    const p = rigidBody.translation();
    rigidBody.setNextKinematicTranslation({ x: p.x + m.x, y: p.y + m.y, z: p.z + m.z });

    const grounded = platform
      ? this.platformSupport.groundedAt(
          platform,
          [p.x + m.x, p.y + m.y, p.z + m.z],
          capsule,
          controller.offset(),
          Math.cos(controller.maxSlopeClimbAngle()),
        )
      : controller.computedGrounded();

    let fallDamageSupported = platform !== null && this.stationaryFallSupport(platform.body);
    for (let index = 0; grounded && index < controller.numComputedCollisions(); index++) {
      const contact = controller.computedCollision(index);
      if (!contact?.collider || contact.normal1.z < Math.cos(controller.maxSlopeClimbAngle())) continue;
      const support = contact.collider.parent();
      fallDamageSupported = support === null || this.stationaryFallSupport(support.handle);
      if (!fallDamageSupported) break;
    }

    return { fallDamageSupported, grounded, movement: [m.x, m.y, m.z] };
  }

  /** Re-park a vehicle: engine off, wheels straight, parking brake on all wheels. */
  parkVehicle(controller: VehicleController): void {
    if (this.externallyDrivenVehicles.has(controller.chassis().handle)) return;
    const count = controller.numWheels();
    for (let i = 0; i < count; i += 1) {
      controller.setWheelEngineForce(i, 0);
      controller.setWheelBrake(i, PARKING_BRAKE);
      controller.setWheelSteering(i, 0);
    }
  }

  /** Lean state of a quad body registered through {@link setQuadRider} (null for any other body). */
  quadSnapshot(handle: number): null | QuadDynamicsSnapshot {
    return this.quads.get(handle)?.snapshot() ?? null;
  }

  /**
   * Cast a ray (GTA Z-up) against every collider: the world trimesh, vehicles, any dynamic body.
   * `excludeBody` (e.g. the shooting player's) is skipped. Returns the hit distance + world point,
   * or null on a miss — the seam weapons raycast through (see `weapons/weapon-system`).
   */
  raycast(
    origin: Vec3,
    dir: Vec3,
    maxToi: number,
    excludeBody?: number,
  ): null | { authored: AuthoredColliderHit | null; body?: number; point: Vec3; toi: number } {
    const ray = new this.rapier.Ray({ x: origin[0], y: origin[1], z: origin[2] }, { x: dir[0], y: dir[1], z: dir[2] });
    const exclude = excludeBody === undefined ? undefined : this.world.getRigidBody(excludeBody);
    const hit = this.world.castRayAndGetNormal(
      ray,
      maxToi,
      true,
      undefined,
      undefined,
      undefined,
      exclude,
      this.queryColliderEnabled,
    );
    if (hit === null) {
      return null;
    }
    const { timeOfImpact: toi } = hit;

    return {
      authored: this.colliderSurfaces.resolve(hit.collider.handle, hit.featureType, hit.featureId),
      ...(hit.collider.parent() === null ? {} : { body: hit.collider.parent()!.handle }),
      point: [origin[0] + dir[0] * toi, origin[1] + dir[1] * toi, origin[2] + dir[2] * toi],
      toi,
    };
  }

  /** Query the real chassis at a captured rigid pose without moving any physics body. */
  raycastBodyAtPose(handle: number, pose: BodyTransform, origin: Vec3, dir: Vec3, maxToi: number): null | number {
    const body = this.world.getRigidBody(handle);
    if (
      !body ||
      ![...pose.position, ...pose.quaternion, ...origin, ...dir, maxToi].every(Number.isFinite) ||
      maxToi <= 0
    )
      return null;
    const current = body.translation();
    const rotation = body.rotation();
    const historical = new Quaternion(...pose.quaternion);
    if (historical.lengthSq() < 1e-12) return null;
    const delta = new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w).multiply(
      historical.normalize().invert(),
    );
    const from = new Vector3(...origin)
      .sub(new Vector3(...pose.position))
      .applyQuaternion(delta)
      .add(new Vector3(current.x, current.y, current.z));
    const direction = new Vector3(...dir).applyQuaternion(delta);
    const hit = this.world.castRay(
      new this.rapier.Ray(from, direction),
      maxToi,
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      (collider): boolean => this.queryColliderEnabled(collider) && collider.parent()?.handle === handle,
    );

    return hit?.timeOfImpact ?? null;
  }

  readBody(handle: number): BodyTransform {
    const body = this.world.getRigidBody(handle);
    const t = body.translation();
    const r = body.rotation();

    return { position: [t.x, t.y, t.z], quaternion: [r.x, r.y, r.z, r.w] };
  }

  /** Remove static bodies (and their colliders) by handle — e.g. when a cell unloads. */
  removeBodies(handles: readonly number[]): void {
    for (const handle of handles) {
      this.externallyDrivenVehicles.delete(handle);
      this.characterBodies.delete(handle);
      this.boats.delete(handle);
      this.helis.delete(handle);
      this.planes.delete(handle);
      this.quads.delete(handle);
      for (const [controller, bike] of this.bikes) {
        if (bike.body.handle === handle) this.removeVehicle(controller);
      }
      this.cameraCollisionDisabled.delete(handle);
      this.platformSupport.remove(handle);
      const body = this.world.getRigidBody(handle);
      for (let i = 0; i < body.numColliders(); i += 1) this.disabledQueryColliders.delete(body.collider(i).handle);
      this.forgetColliderSurfaces(body);
      this.world.removeRigidBody(body);
    }
    if (handles.length > 0 && this.characterBodies.size <= 1 && this.world.bodies.len() === this.characterBodies.size) {
      resetRetiredCollisionIndex(this.world, this.rapier);
    }
  }

  /**
   * Remove a raycast vehicle's controller so it is no longer stepped — call this
   * BEFORE removing its chassis body, or {@link step}'s `updateVehicle` panics on
   * the orphaned controller.
   */
  removeVehicle(controller: VehicleController): void {
    this.bikes.delete(controller);
    this.helis.delete(controller.chassis().handle);
    this.planes.delete(controller.chassis().handle);
    this.quads.delete(controller.chassis().handle);
    const index = this.vehicles.indexOf(controller);
    if (index >= 0) {
      this.vehicles.splice(index, 1);
    }
    this.world.removeVehicleController(controller);
  }

  /** Position-based kinematics ignore setLinvel. Reset immediately without a physics step or a new body. */
  resetKinematicVelocity(handle: number): void {
    const body = this.world.getRigidBody(handle);
    if (body.bodyType() !== this.rapier.RigidBodyType.KinematicPositionBased) return;
    body.setBodyType(this.rapier.RigidBodyType.KinematicVelocityBased, true);
    body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    body.setBodyType(this.rapier.RigidBodyType.KinematicPositionBased, true);
  }

  /**
   * Seed a small backward planar velocity (along −forward of `heading`) so reverse
   * engages from a dead stop — the raycast controller won't start reverse from rest
   * on its own. Keeps the current vertical velocity.
   */
  seedReverse(handle: number, heading: number, speed: number): void {
    const body = this.world.getRigidBody(handle);
    const v = body.linvel();
    body.setLinvel({ x: Math.sin(heading) * speed, y: -Math.cos(heading) * speed, z: v.z }, true);
  }

  setBikeRiderActive(handle: number, active: boolean): void {
    for (const bike of this.bikes.values())
      if (bike.body.handle === handle) {
        bike.riderActive = active;
        if (!active) bike.riderLean = 0;
        if (!active) {
          bike.targetLean = 0;
          bike.targetPitch = 0;
        }
      }
  }

  setBikeRiderLean(handle: number, lean: number): void {
    for (const bike of this.bikes.values())
      if (bike.body.handle === handle) {
        bike.riderLean = Number.isFinite(lean) ? Math.max(-1, Math.min(1, lean)) : 0;
      }
  }

  /** Pilot presence and stick input of a helicopter body (no-op for any other body). */
  setHeliControls(handle: number, controls: HeliControls, pilot = true): void {
    const heli = this.helis.get(handle);
    if (!heli || this.externallyDrivenVehicles.has(handle)) return;
    heli.setPilot(pilot);
    if (pilot) heli.setControls(controls);
  }

  /** Pilot presence and stick input of a plane body (no-op for any other body). */
  setPlaneControls(handle: number, controls: PlaneControls, pilot = true): void {
    const plane = this.planes.get(handle);
    if (!plane || this.externallyDrivenVehicles.has(handle)) return;
    plane.setPilot(pilot);
    if (pilot) plane.setControls(controls);
  }

  /** The landing-gear toggle (right-stick click) of a plane body; false for any other body. */
  pressPlaneGear(handle: number): boolean {
    return this.planes.get(handle)?.pressGear() ?? false;
  }

  /** Hydra nozzle axis (-1..1) of a plane body; ignored by every other model (no-op for any other body). */
  setPlaneNozzle(handle: number, axis: number, frames: number): void {
    this.planes.get(handle)?.setNozzleAxis(axis, frames);
  }

  setBoatControls(handle: number, throttle: number, steer: number, brake = 0): void {
    if (this.externallyDrivenVehicles.has(handle)) return;
    this.boats.get(handle)?.setControls(throttle, steer, brake);
  }

  /** Disable the entire remote chassis during a local claim or an interior mismatch. */
  setBodyEnabled(handle: number, enabled: boolean): void {
    const body = this.world.getRigidBody(handle);
    for (let i = 0; i < body.numColliders(); i += 1) this.setColliderEnabled(body.collider(i).handle, enabled);
    body.setEnabled(enabled);
  }

  /** Camera policy is independent of solidity (e.g. SA-MP SetObjectNoCameraCol). */
  setCameraCollision(handle: number, enabled: boolean): void {
    if (enabled) this.cameraCollisionDisabled.delete(handle);
    else this.cameraCollisionDisabled.add(handle);
  }

  /** Enable/disable a collider (e.g. the player's while seated, so the car doesn't collide with it). */
  setColliderEnabled(handle: number, enabled: boolean): void {
    const collider = this.world.getCollider(handle);
    if (enabled) {
      const groups = this.disabledQueryColliders.get(handle);
      if (groups !== undefined) collider.setCollisionGroups(groups);
      this.disabledQueryColliders.delete(handle);
    } else {
      if (!this.disabledQueryColliders.has(handle)) this.disabledQueryColliders.set(handle, collider.collisionGroups());
      collider.setCollisionGroups(0);
    }
    collider.setEnabled(enabled);
  }

  /** Make a collider a sensor (detected but applies no contact force) or solid again. */
  setColliderSensor(handle: number, sensor: boolean): void {
    this.world.getCollider(handle).setSensor(sensor);
  }

  /** Set a body's linear velocity (Z-up). */
  setLinvel(handle: number, velocity: Vec3): void {
    this.world.getRigidBody(handle).setLinvel({ x: velocity[0], y: velocity[1], z: velocity[2] }, true);
  }

  /** Script teleports apply immediately; interpolated moves advance through Rapier's kinematic target. */
  setObjectColliderPose(handle: number, position: Vec3, quaternion: Quat, teleport: boolean): void {
    const body = this.world.getRigidBody(handle);
    const p = { x: position[0], y: position[1], z: position[2] };
    const q = { w: quaternion[3], x: quaternion[0], y: quaternion[1], z: quaternion[2] };
    if (teleport) {
      this.platformSupport.invalidate(handle);
      body.setTranslation(p, true);
      body.setRotation(q, true);
    }
    body.setNextKinematicTranslation(p);
    body.setNextKinematicRotation(q);
  }

  /**
   * One drive frame of a quad rider (CQuadBike::ProcessControlInputs/ProcessAI lean forces). The quad is registered on
   * its first call from its `!QUADBIKE` handling; the rider times out a quarter second after the last call, so leaving
   * the quad needs no explicit release. Bodies without bike handling are ignored.
   */
  setQuadRider(
    controller: VehicleController,
    handling: VehicleHandling,
    input: QuadRiderInput,
    steerAngle: number,
  ): void {
    const handle = controller.chassis().handle;
    if (this.externallyDrivenVehicles.has(handle) || !handling.bike) return;
    let quad = this.quads.get(handle);
    if (!quad) {
      // First rider frame: retune the wheels to the quad bundle. The spawned controller holds the shared car
      // calibration (the spawn call has no quad kind/handling), and the car spring leaves the 400 kg quad ~1.7 mm
      // of brake-droop headroom — see QUAD_SUSPENSION_STIFFNESS. Rapier's setters are live: the next controller
      // update (this world steps every vehicle each step) applies them, so the retune settles while the rider
      // mounts. Remote copies are refused above and never retune.
      const suspension = quadSuspensionTuning();
      for (let i = 0; i < controller.numWheels(); i += 1) {
        controller.setWheelSuspensionStiffness(i, suspension.stiffness);
        controller.setWheelSuspensionCompression(i, suspension.compression);
        controller.setWheelSuspensionRelaxation(i, suspension.relaxation);
        controller.setWheelMaxSuspensionTravel(i, suspension.travel);
        controller.setWheelMaxSuspensionForce(i, suspension.maxForce);
      }
      quad = new QuadDynamics(
        this.world.getRigidBody(handle),
        handling.bike,
        handling.centerOfMass ?? [0, 0, 0],
        handling.steeringLock,
        () => {
          // Native eCarWheel ground state: a fully relaxed suspension ratio (1.0) is an off-ground wheel and
          // Rapier reports exactly that as !wheelIsInContact (seam J8). Axles come from the chassis
          // connection's forward (+Y) sign; an unresolvable connection counts as rear.
          const front: boolean[] = [];
          const rear: boolean[] = [];
          for (let i = 0; i < controller.numWheels(); i += 1) {
            const connection = controller.wheelChassisConnectionPointCs(i);
            const touching = controller.wheelIsInContact(i);
            if (connection && connection.y > 0) front.push(touching);
            else rear.push(touching);
          }

          return { front, rear };
        },
      );
      this.quads.set(handle, quad);
    }
    quad.setRider(input, steerAngle);
  }

  /**
   * Apply total engine force across driven wheels (bike rear; cars all), and
   * total brake impulse across braked wheels. Rear-only selects the bike handbrake.
   * Front wheels receive steering in radians.
   */
  setVehicleControls(
    controller: VehicleController,
    wheels: readonly { front: boolean }[],
    engineForce: number,
    brake: number,
    steer: number,
    rearBrakeOnly = false,
  ): void {
    if (this.externallyDrivenVehicles.has(controller.chassis().handle)) return;
    const bike = this.bikes.get(controller);
    if (bike) bike.steer = steer;
    const count = bike ? Math.max(1, wheels.filter((wheel) => !wheel.front).length) : wheels.length || 1;
    const perEngine = engineForce / count;
    const brakeWheels = rearBrakeOnly ? wheels.filter((wheel) => !wheel.front).length : wheels.length;
    const perBrake = brake / (brakeWheels || 1);
    wheels.forEach((wheel, i) => {
      controller.setWheelEngineForce(i, bike && wheel.front ? 0 : perEngine);
      controller.setWheelBrake(i, rearBrakeOnly && wheel.front ? 0 : perBrake);
      controller.setWheelSteering(i, wheel.front ? steer : 0);
    });
  }

  /** A passenger's chassis follows received poses without running another driver's simulation. */
  setVehicleExternallyDriven(handle: number, external: boolean): void {
    if (this.externallyDrivenVehicles.has(handle) === external) return;
    const body = this.world.getRigidBody(handle);
    for (const controller of this.vehicles) {
      if (controller.chassis().handle !== handle) continue;
      for (let i = 0; i < controller.numWheels(); i += 1) {
        controller.setWheelEngineForce(i, 0);
        controller.setWheelBrake(i, 0);
        controller.setWheelSteering(i, 0);
      }
    }
    this.boats.get(handle)?.setControls(0, 0, 0);
    this.helis.get(handle)?.setPilot(false);
    this.planes.get(handle)?.setPilot(false);
    this.setBikeRiderActive(handle, false);
    if (external) this.externallyDrivenVehicles.add(handle);
    else this.externallyDrivenVehicles.delete(handle);
    body.setBodyType(
      external ? this.rapier.RigidBodyType.KinematicPositionBased : this.rapier.RigidBodyType.Dynamic,
      true,
    );
    body.resetForces(true);
    body.resetTorques(true);
    const pose = this.readBody(handle);
    this.holdBody(handle, pose.position, pose.quaternion);
  }

  step(dt: number): void {
    this.world.timestep = dt;
    for (const vehicle of this.vehicles) {
      if (this.externallyDrivenVehicles.has(vehicle.chassis().handle)) continue;
      // Seated riders become sensors. Their capsules must never act as a suspension road surface.
      vehicle.updateVehicle(dt, this.rapier.QueryFilterFlags.EXCLUDE_SENSORS, undefined, this.queryColliderEnabled);
    }
    for (const [controller, bike] of this.bikes) {
      if (this.externallyDrivenVehicles.has(bike.body.handle)) continue;
      if (!bike.riderActive) continue;
      const angular = bike.body.angvel(),
        rotation = bike.body.rotation(),
        velocity = bike.body.linvel();
      const q = new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w);
      const localVelocity = new Vector3(velocity.x, velocity.y, velocity.z).applyQuaternion(q.clone().invert());
      const balance = computeBikeBalanceTorque({
        angularVelocity: [angular.x, angular.y, angular.z],
        forwardSpeed: localVelocity.y,
        grounded: bike.wheels.some((_, i) => controller.wheelIsInContact(i)),
        mass: bike.handling.mass,
        riderLean: bike.riderLean,
        rotation: [rotation.x, rotation.y, rotation.z, rotation.w],
        settings: bike.handling.bike!,
        steerAngle: bike.steer,
        turnMass: bike.handling.turnMass ?? bike.handling.mass,
        wheelbase: Math.abs(bike.wheels[0].connection[1] - bike.wheels[1].connection[1]),
      });
      bike.targetLean = balance.targetLean;
      bike.targetPitch = balance.targetPitch ?? 0;
      bike.body.applyTorqueImpulse(
        { x: balance.torque[0] * dt, y: balance.torque[1] * dt, z: balance.torque[2] * dt },
        true,
      );
    }
    for (const [handle, boat] of this.boats) {
      if (!this.externallyDrivenVehicles.has(handle)) boat.step(dt);
    }
    for (const [handle, heli] of this.helis) {
      if (!this.externallyDrivenVehicles.has(handle)) heli.step(dt);
    }
    for (const [handle, plane] of this.planes) {
      if (!this.externallyDrivenVehicles.has(handle)) plane.step(dt);
    }
    for (const [handle, quad] of this.quads) {
      if (!this.externallyDrivenVehicles.has(handle)) quad.step(dt);
    }
    const incoming = this.staticImpacts.beforeStep(dt);
    this.world.step(this.events);
    this.completedSteps += 1;
    this.staticImpacts.afterStep(incoming);
    this.events.drainContactForceEvents((event) => {
      const c1 = this.world.getCollider(event.collider1());
      const c2 = this.world.getCollider(event.collider2());
      let point: null | Vec3 = null;
      this.world.contactPair(c1, c2, (manifold) => {
        if (manifold.numSolverContacts() > 0) {
          const p = manifold.solverContactPoint(0); // world-space contact point
          point = [p.x, p.y, p.z];
        }
      });
      const impact: Impact = {
        bodyA: c1.parent()?.handle ?? null,
        bodyB: c2.parent()?.handle ?? null,
        force: event.maxForceMagnitude(),
        point,
      };
      // Two independent buffers so the vehicle-damage and breakable triggers each drain the same
      // contact-force events without one starving the other (no inter-system ordering coupling).
      this.impacts.push(impact);
      this.breakableImpacts.push(impact);
    });
  }

  /** Monotonic count of completed Rapier steps, for read-only runtime diagnostics. */
  completedStepCount(): number {
    return this.completedSteps;
  }

  /** Native Z-up camera clearance sweep; omitted authored collision never becomes a substitute shape. */
  sweepCamera(
    origin: Vec3,
    direction: Vec3,
    maxDistance: number,
    radius: number,
    excludeBodies: readonly number[] = [],
  ): null | number {
    if (radius <= 0 || maxDistance <= 0) return null;
    const hit = this.world.castShape(
      { x: origin[0], y: origin[1], z: origin[2] },
      { w: 1, x: 0, y: 0, z: 0 },
      { x: direction[0], y: direction[1], z: direction[2] },
      new this.rapier.Ball(radius),
      0,
      maxDistance,
      true,
      this.rapier.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      undefined,
      (collider): boolean => {
        const handle = collider.parent()?.handle;

        return (
          this.queryColliderEnabled(collider) &&
          (handle === undefined || (!this.cameraCollisionDisabled.has(handle) && !excludeBodies.includes(handle)))
        );
      },
    );

    return hit?.time_of_impact ?? null;
  }

  /** Drain the impacts collected since the last call (breakable props read these — plan 045). */
  takeBreakableImpacts(): readonly Impact[] {
    const impacts = this.breakableImpacts;
    this.breakableImpacts = [];

    return impacts;
  }

  /** Drain the impacts collected since the last call (vehicle collision damage reads these). */
  takeImpacts(): readonly Impact[] {
    const impacts = this.impacts;
    this.impacts = [];

    return impacts;
  }

  /** Immediately move a body to a world position (Z-up) — e.g. seating the player in a car. */
  teleport(handle: number, position: Vec3): void {
    this.platformSupport.invalidate(handle);
    const body = this.world.getRigidBody(handle);
    const p = { x: position[0], y: position[1], z: position[2] };
    body.setTranslation(p, true);
    // Match the kinematic target so the next step doesn't pull the body back (no jitter).
    body.setNextKinematicTranslation(p);
  }

  vehicleDynamicsOf(handle: number):
    | BoatDynamicsSnapshot
    | HeliDynamicsSnapshot
    | null
    | PlaneDynamicsSnapshot
    | QuadDynamicsSnapshot
    | {
        forwardSpeed: number;
        kind: 'bike';
        riderActive: boolean;
        riderLean: number;
        steer: number;
        targetLean: number;
        targetPitch: number;
        waterContacts: number;
        wheelContacts: number;
      } {
    const boat = this.boats.get(handle);
    if (boat) return boat.snapshot();
    const heli = this.helis.get(handle);
    if (heli) return heli.snapshot();
    const plane = this.planes.get(handle);
    if (plane) return plane.snapshot();
    const quad = this.quads.get(handle);
    if (quad) return quad.snapshot();
    for (const [controller, bike] of this.bikes) {
      if (bike.body.handle !== handle) continue;
      const rotation = bike.body.rotation(),
        velocity = bike.body.linvel();
      const localVelocity = new Vector3(velocity.x, velocity.y, velocity.z).applyQuaternion(
        new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w).invert(),
      );

      return {
        forwardSpeed: localVelocity.y,
        kind: 'bike',
        riderActive: bike.riderActive,
        riderLean: bike.riderLean,
        steer: bike.steer,
        targetLean: bike.targetLean,
        targetPitch: bike.targetPitch,
        waterContacts: 0,
        wheelContacts: bike.wheels.filter((_, index) => controller.wheelIsInContact(index)).length,
      };
    }

    return null;
  }

  /** The local driver's fresh press against a registered vehicle copy (kinematic copy-yield source). */
  vehiclePressOf(handle: number): null | VehiclePress {
    return this.staticImpacts.vehiclePressOf(handle);
  }

  /** Signed forward speed (units/s) of a raycast vehicle (+ = forward). */
  vehicleSpeed(controller: VehicleController): number {
    return controller.currentVehicleSpeed();
  }

  /** Specialized vehicles require real usable COL; a visual half-extents box is not a substitute. */
  private addAuthoredVehicleHull(body: RapierBody, shape: ModelColliders['shape'] | null, mass: number): void {
    const spheres = (shape?.spheres ?? []).filter(
      (sphere) => Number.isFinite(sphere.radius) && sphere.radius > 0 && sphere.center.every(Number.isFinite),
    );
    const boxes = (shape?.boxes ?? []).filter(
      (box) =>
        box.min.every(Number.isFinite) &&
        box.max.every(Number.isFinite) &&
        box.max.every((value, axis) => value > box.min[axis]),
    );
    if (spheres.length + boxes.length > 0 && shape) {
      this.addVehicleHull(body, { ...shape, boxes, spheres }, mass, [0, 0, 0], shape);

      return;
    }
    const vertices = shape?.vertices;
    if (vertices && hasConvexHullVolume(vertices)) {
      // Rapier may return a non-null descriptor for degenerate input; createCollider is the final validation.
      const hull = this.rapier.ColliderDesc.convexHull(vertices);
      if (hull) {
        this.world.createCollider(this.vehicleCollider(hull, mass), body);

        return;
      }
    }
    throw new Error('A specialized vehicle requires usable authored collision; no placeholder hull');
  }

  private addBox(body: RapierBody, box: ColliderBox, index: number): number {
    const hx = (box.max[0] - box.min[0]) / 2;
    const hy = (box.max[1] - box.min[1]) / 2;
    const hz = (box.max[2] - box.min[2]) / 2;
    if (hx <= 0 || hy <= 0 || hz <= 0) {
      return 0;
    }
    const cx = (box.max[0] + box.min[0]) / 2;
    const cy = (box.max[1] + box.min[1]) / 2;
    const cz = (box.max[2] + box.min[2]) / 2;
    const collider = this.world.createCollider(
      this.rapier.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz),
      body,
    );
    this.colliderSurfaces.primitive(collider.handle, 'box', index, box.surface);

    return 1;
  }

  /**
   * Chassis fallback when the COL has no convex primitives: a convex hull of the vertices, else a
   * car-sized `halfExtents` box. Rapier's `convexHull` returns a NON-null but invalid desc for
   * empty/degenerate input — `createCollider` then throws "expected instance of OA" — so we only
   * attempt it with enough points and box-fall-back if it still rejects (a no-COL modded DFF, e.g.
   * the cheetah/yosemite "locked" vehicles, otherwise crashes the spawn).
   */
  private addConvexChassis(
    body: RapierBody,
    vertices: Float32Array,
    mass: number,
    halfExtents: [number, number, number],
  ): void {
    const finish = (desc: ReturnType<Rapier['ColliderDesc']['cuboid']>): ReturnType<Rapier['ColliderDesc']['cuboid']> =>
      desc.setMass(mass).setFriction(CHASSIS_FRICTION).setCollisionGroups(VEHICLE_GROUPS);

    const hull = vertices.length >= 12 ? this.rapier.ColliderDesc.convexHull(vertices) : null;
    if (hull) {
      try {
        this.world.createCollider(finish(hull), body);

        return;
      } catch {
        // degenerate vertices: convexHull yielded an invalid desc — fall through to the box.
      }
    }
    const [hx, hy, hz] = halfExtents;
    this.world.createCollider(finish(this.rapier.ColliderDesc.cuboid(hx, hy, hz)), body);
  }

  private addShapes(body: RapierBody, shape: ModelColliders['shape']): number {
    let count = this.addTrimesh(body, shape);
    for (const [index, box] of shape.boxes.entries()) {
      count += this.addBox(body, box, index);
    }
    for (const [index, sphere] of shape.spheres.entries()) {
      count += this.addSphere(body, sphere, index);
    }

    return count;
  }

  private addSphere(body: RapierBody, sphere: ColliderSphere, index: number): number {
    if (sphere.radius <= 0) {
      return 0;
    }
    const [x, y, z] = sphere.center;
    const collider = this.world.createCollider(
      this.rapier.ColliderDesc.ball(sphere.radius).setTranslation(x, y, z),
      body,
    );
    this.colliderSurfaces.primitive(collider.handle, 'sphere', index, sphere.surface);

    return 1;
  }

  private addTrimesh(body: RapierBody, shape: ColliderShape): number {
    const { indices, vertices } = shape;
    if (vertices.length === 0 || indices.length === 0) {
      return 0;
    }
    try {
      const collider = this.world.createCollider(this.rapier.ColliderDesc.trimesh(vertices, indices), body);
      this.colliderSurfaces.triangles(collider.handle, indices.length / 3, shape.triangleSurfaces);

      return 1;
    } catch {
      return 0; // skip a degenerate trimesh rather than fail the whole region
    }
  }

  /**
   * Build the dynamic chassis collider from the COL's convex primitives (spheres +
   * boxes), giving each shape an **equal** share of `mass` (not volume-weighted) so a
   * single oversized COL sphere — e.g. the camper's big front sphere — can't drag the
   * centre of mass high/forward and make the car wobble. Each shape keeps its own
   * shape-based inertia (realistic, unlike a single box approximation). Falls back to a
   * convex hull of the vertices when a COL has no primitives, then a `halfExtents` box
   * when there's no usable hull either. The COL trimesh is omitted (it can't collide
   * with the static world trimesh).
   */
  private addVehicleHull(
    body: RapierBody,
    shape: ModelColliders['shape'] | null,
    mass: number,
    halfExtents: [number, number, number],
    sourceShape = shape,
  ): void {
    const spheres = (shape?.spheres ?? []).filter((sphere) => sphere.radius > 0);
    const boxes = (shape?.boxes ?? []).filter(
      (box) => box.max[0] > box.min[0] && box.max[1] > box.min[1] && box.max[2] > box.min[2],
    );
    if (spheres.length + boxes.length === 0) {
      this.addConvexChassis(body, shape?.vertices ?? new Float32Array(), mass, halfExtents);

      return;
    }

    const perShape = mass / (spheres.length + boxes.length); // equal share → COM = mean of centres
    for (const sphere of spheres) {
      const [x, y, z] = sphere.center;
      const desc = this.rapier.ColliderDesc.ball(sphere.radius).setTranslation(x, y, z);
      const collider = this.world.createCollider(this.vehicleCollider(desc, perShape), body);
      this.colliderSurfaces.primitive(
        collider.handle,
        'sphere',
        sourceShape?.spheres.indexOf(sphere) ?? -1,
        sphere.surface,
      );
    }
    for (const box of boxes) {
      const hx = (box.max[0] - box.min[0]) / 2;
      const hy = (box.max[1] - box.min[1]) / 2;
      const hz = (box.max[2] - box.min[2]) / 2;
      const cx = (box.max[0] + box.min[0]) / 2;
      const cy = (box.max[1] + box.min[1]) / 2;
      const cz = (box.max[2] + box.min[2]) / 2;
      const desc = this.rapier.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz);
      const collider = this.world.createCollider(this.vehicleCollider(desc, perShape), body);
      this.colliderSurfaces.primitive(collider.handle, 'box', sourceShape?.boxes.indexOf(box) ?? -1, box.surface);
    }
  }

  /** Native scalar turn mass is the current rotational-inertia approximation, independent of COL. */
  private configureVehicleMass(body: RapierBody, handling: VehicleHandling): void {
    const center = handling.centerOfMass ?? [0, 0, 0];
    const inertia = Math.max(1, handling.turnMass ?? handling.mass);
    for (let i = 0; i < body.numColliders(); i += 1) body.collider(i).setMass(0);
    body.setAdditionalMassProperties(
      handling.mass,
      { x: center[0], y: center[1], z: center[2] },
      { x: inertia, y: inertia, z: inertia },
      { w: 1, x: 0, y: 0, z: 0 },
      true,
    );
    body.recomputeMassPropertiesFromColliders();
  }

  private forgetColliderSurfaces(body: RapierBody): void {
    this.staticImpacts.forget(body.handle);
    for (let i = 0; i < body.numColliders(); i += 1) this.colliderSurfaces.forget(body.collider(i).handle);
  }

  private readonly queryColliderEnabled = (collider: { handle: number }): boolean =>
    !this.disabledQueryColliders.has(collider.handle);

  /** Streaming-fall probe (2026-11-01): handles currently excluded from queries. */
  disabledQueryHandles(): number[] {
    return [...this.disabledQueryColliders.keys()];
  }

  /** Streaming-fall probe: world census — enabled flags, sensors, shape types. */
  worldCensus(): {
    bodies: { disabled: number; enabled: number; fixed: number };
    colliders: { disabled: number; enabled: number; sensors: number; shapeTypes: Record<string, number> };
  } {
    const bodies = { disabled: 0, enabled: 0, fixed: 0 };
    const colliders = { disabled: 0, enabled: 0, sensors: 0, shapeTypes: {} as Record<string, number> };
    this.world.bodies.forEach((body) => {
      if (body.isEnabled()) bodies.enabled += 1;
      else bodies.disabled += 1;
      if (body.isFixed()) bodies.fixed += 1;
      for (let i = 0; i < body.numColliders(); i += 1) {
        const collider = body.collider(i);
        if (collider.isEnabled()) colliders.enabled += 1;
        else colliders.disabled += 1;
        if (collider.isSensor()) colliders.sensors += 1;
        const type = String(collider.shape.type);
        colliders.shapeTypes[type] = (colliders.shapeTypes[type] ?? 0) + 1;
      }
    });
    return { bodies, colliders };
  }

  /** Streaming-fall probe: where do the trimesh (shape.type 6) colliders actually sit? */
  trimeshProbe(): Array<{ handle: number; body: number; bodyPos: number[]; colPos: number[] }> {
    const out: Array<{ handle: number; body: number; bodyPos: number[]; colPos: number[] }> = [];
    this.world.bodies.forEach((body) => {
      const p = body.translation();
      for (let i = 0; i < body.numColliders(); i += 1) {
        const collider = body.collider(i);
        if (collider.shape.type !== 6 || out.length >= 24) continue;
        const cp = collider.translation();
        out.push({
          handle: collider.handle,
          body: body.handle,
          bodyPos: [Math.round(p.x), Math.round(p.y), Math.round(p.z)],
          colPos: [Math.round(cp.x), Math.round(cp.y), Math.round(cp.z)],
        });
      }
    });
    return out;
  }

  private stationaryFallSupport(handle: number): boolean {
    const body = this.world.getRigidBody(handle);
    if (body.isFixed()) return true;
    if (!body.isKinematic()) return false;
    const velocity = body.linvel();
    const angular = body.angvel();
    const position = body.translation();
    const next = body.nextTranslation();
    const rotation = body.rotation();
    const nextRotation = body.nextRotation();

    return (
      Math.hypot(velocity.x, velocity.y, velocity.z, angular.x, angular.y, angular.z) < 0.001 &&
      Math.hypot(next.x - position.x, next.y - position.y, next.z - position.z) < 0.00001 &&
      Math.abs(
        rotation.x * nextRotation.x +
          rotation.y * nextRotation.y +
          rotation.z * nextRotation.z +
          rotation.w * nextRotation.w,
      ) > 0.999999
    );
  }

  /**
   * A chassis collider desc: mass + friction + vehicle collision group, a little restitution
   * (bounce off walls), and contact-force events (so collisions report impacts for damage).
   */
  private vehicleCollider(
    desc: ReturnType<Rapier['ColliderDesc']['ball']>,
    mass: number,
  ): ReturnType<Rapier['ColliderDesc']['ball']> {
    return desc
      .setMass(mass)
      .setFriction(CHASSIS_FRICTION)
      .setCollisionGroups(VEHICLE_GROUPS)
      .setRestitution(CHASSIS_RESTITUTION)
      .setRestitutionCombineRule(this.rapier.CoefficientCombineRule.Max)
      .setActiveEvents(this.rapier.ActiveEvents.CONTACT_FORCE_EVENTS)
      .setContactForceEventThreshold(CONTACT_FORCE_THRESHOLD);
  }
}
