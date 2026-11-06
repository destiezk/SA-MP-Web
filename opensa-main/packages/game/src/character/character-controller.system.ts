import { query } from 'bitecs';
import { type PerspectiveCamera, Vector3 } from 'three';

import type { System } from '../core/system';
import type { EcsWorld } from '../ecs/world';
import type { InputState } from '../input';
import type { Config } from '../interfaces/config.interface';
import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { CharacterController, CharacterMove, PhysicsWorld } from '../physics/physics-world';
import type { WorldBounds } from '../plugins/mp/world-bounds';
import type { SwimmingController, SwimmingSnapshot } from './swimming';

import { PlayerControlled, RigidBody, Transform, Velocity } from '../ecs/components';
import { limitMotion } from '../plugins/mp/world-bounds';
import { CROUCH_BACKWARD_SPEED, CROUCH_FORWARD_SPEED, CrouchingController, type CrouchingSnapshot } from './crouching';
import { FallingController, type FallingLanding, type FallingSnapshot } from './falling';
import { ParachuteDescent, parachuteLink } from './parachute';

/** Gravity integrated into the kinematic body's vertical velocity (Z-up). */
const DEFAULT_GRAVITY_Z = -9.81;

/** Planar distance (m) at which a scripted {@link CharacterControllerSystem.runTo} target is reached. */
const ARRIVE_DISTANCE = 0.6;

/**
 * Drives the player's **kinematic capsule** from the keyboard while playing.
 * Movement is **camera-relative** (W goes where the camera looks). Each fixed
 * step it builds a desired velocity — horizontal **accelerated** toward the input
 * target (ramp-up, turn momentum, reduced air control), vertical from gravity +
 * jump — asks the {@link CharacterController} for the collision-corrected move
 * (slides along obstacles, climbs steps, snaps to ground), and writes the result
 * + grounded state to the ECS {@link Velocity}.
 */
export class CharacterControllerSystem implements System {
  readonly name = 'character-controller';

  /** True once the player has reached a {@link runTo} target (until the next `runTo`). */
  get arrived(): boolean {
    return this.autoArrived;
  }
  private autoArrived = false;
  private autoIndex = 0;
  private autoPath: Vec3[] = [];
  private readonly camera: PerspectiveCamera;
  private readonly config: Readonly<Config>;
  private readonly controller: CharacterController;
  private controlPermission: (() => boolean) | null = null;
  private crouchEligibility: (() => null | string) | null = null;
  private readonly crouching = new CrouchingController();
  private enabled = true;
  private readonly falling = new FallingController();
  private readonly forward = new Vector3();
  private gravityZ: (() => number) | null = null;
  private readonly input: InputState;
  private onLanding: ((landing: FallingLanding) => void) | null = null;
  /** Freefall/canopy planner (native PLAYER_PARACHUTE port); armed comes through {@link parachuteLink}. */
  private readonly parachute = new ParachuteDescent();
  private parachuteToken: null | string = null;
  private parachuteConsumption: null | { capture: () => null | string; consume: (token: string) => void } = null;
  private onParachuteFatal: null | (() => void) = null;
  private readonly physics: PhysicsWorld;
  private placementPending = false;
  private readonly right = new Vector3();
  private swimming: null | {
    controller: SwimmingController;
    interior: () => number;
    onDamage: (amount: number) => void;
  } = null;

  private readonly world: EcsWorld;

  private worldBounds: (() => null | WorldBounds) | null = null;

  constructor(
    world: EcsWorld,
    physics: PhysicsWorld,
    input: InputState,
    config: Readonly<Config>,
    controller: CharacterController,
    camera: PerspectiveCamera,
  ) {
    this.world = world;
    this.physics = physics;
    this.input = input;
    this.config = config;
    this.controller = controller;
    this.camera = camera;
  }

  /** External life/script/weapon restrictions; null permits an ordinary grounded duck task. */
  configureCrouching(eligibility: (() => null | string) | null): void {
    this.crouchEligibility = eligibility;
  }

  /** Script permission does not own vehicle/life task enablement or destination loading suspension. */
  configureControlPermission(permission: (() => boolean) | null): void {
    this.controlPermission = permission;
  }

  /** Receives every physical descending landing, including harmless contacts. */
  configureFalling(onLanding: (landing: FallingLanding) => void): void {
    this.onLanding = onLanding;
  }

  /** Signed GTA Z-up acceleration in m/s². Null restores the existing default; no velocity is reset. */
  configureGravity(accelerationZ: (() => number) | null): void {
    this.gravityZ = accelerationZ;
  }

  configureSwimming(controller: SwimmingController, interior: () => number, onDamage: (amount: number) => void): void {
    this.swimming = { controller, interior, onDamage };
  }

  /** Server world-bounds rectangle (SetPlayerWorldBounds) for on-foot motion; null/absent means unbounded. */
  configureWorldBounds(bounds: (() => null | WorldBounds) | null): void {
    this.worldBounds = bounds;
  }

  crouchingSnapshot(): CrouchingSnapshot {
    return this.crouching.snapshot();
  }

  fallingSnapshot(): FallingSnapshot {
    return this.falling.snapshot();
  }

  fixedUpdate(step: number): void {
    if (!Number.isFinite(step) || step <= 0) return;
    if (
      !this.enabled ||
      this.placementPending ||
      this.controlPermission?.() === false ||
      this.config.gameState !== 'play'
    ) {
      this.resetFalling();
      this.crouching.step(this.input.isActive('crouch'), 'control-disabled');
      parachuteLink.snapshot = null; // a stale descent must not pose a gated (seated/dead) ped

      return; // gated (e.g. while the player is scripted into a car)
    }
    const { movement } = this.config;
    const players = query(this.world, [PlayerControlled, RigidBody, Velocity]);
    this.updateCrouching(players);
    const { jump, target } = this.desiredMove(players);
    const moving = target.x !== 0 || target.y !== 0;
    const gravity = this.gravityAcceleration();

    for (const eid of players) {
      if (this.swim(eid, step)) continue;
      if (this.para(eid, step)) continue;
      const grounded = Velocity.grounded[eid] === 1;
      // Horizontal: accelerate toward the target (decelerate toward rest with no input),
      // at a reduced rate in the air → ramp-up, turn momentum, momentum into jumps.
      const rate = (moving ? movement.accel : movement.deceleration) * (grounded ? 1 : movement.airControl) * step;
      approach(eid, target.x, target.y, rate);
      // Vertical: reset on the ground (jump impulse if requested), then integrate gravity.
      let vz = grounded ? (jump ? movement.jumpSpeed : 0) : Velocity.z[eid];
      vz += gravity * step;
      this.limitToWorldBounds(eid, step);

      const move = this.physics.moveCharacter(this.controller, RigidBody.handle[eid], RigidBody.collider[eid], [
        Velocity.x[eid] * step,
        Velocity.y[eid] * step,
        vz * step,
      ]);
      this.recordLanding(RigidBody.handle[eid], move, vz);
      Velocity.grounded[eid] = move.grounded ? 1 : 0;
      Velocity.z[eid] = move.grounded && vz < 0 ? 0 : vz; // landed → stop accumulating fall speed
    }
  }

  /** Preserve momentum when an unseated rider becomes an ordinary colliding character. */
  inheritVelocity(velocity: Vec3): void {
    if (!velocity.every(Number.isFinite)) return;
    this.resetFalling();
    this.resetCrouching();
    for (const eid of query(this.world, [PlayerControlled, Velocity])) {
      Velocity.x[eid] = velocity[0];
      Velocity.y[eid] = velocity[1];
      Velocity.z[eid] = velocity[2];
      Velocity.grounded[eid] = 0;
    }
  }

  /** Lifecycle cancellation consumes a currently held key rather than queuing re-entry. */
  resetCrouching(): void {
    this.crouching.reset(this.input.isActive('crouch'));
  }

  resetFalling(): void {
    this.falling.reset();
  }

  /** Forget any freefall/canopy descent (teleports, lifecycle resets); the link clears with it. */
  resetParachute(): void {
    this.parachute.reset();
    this.parachuteToken = null;
    parachuteLink.snapshot = null;
  }

  /** Inject inventory access without coupling the movement planner to the weapon system. */
  setParachuteConsumption(hooks: { capture: () => null | string; consume: (token: string) => void }): void {
    this.parachuteConsumption = hooks;
  }

  /** Native PLCHUTE_2483 stage-2 die operation, independent of damage values. */
  configureParachuteFatal(onFatal: () => void): void {
    this.onParachuteFatal = onFatal;
  }

  resetSwimming(): void {
    this.swimming?.controller.reset();
  }

  /**
   * Drive the player along a world-space path (Z-up), ignoring the keyboard until
   * the last point is reached. Pass `[]` to restore manual control.
   */
  runPath(points: readonly Vec3[]): void {
    this.autoPath = [...points];
    this.autoIndex = 0;
    this.autoArrived = points.length === 0;
  }

  /** Enable/disable manual + scripted control (e.g. while the player is seated in a car). */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.resetFalling();
      this.resetCrouching();
      this.resetParachute(); // lifecycle cancellation, never a deployed-landing consumption
      this.swimming?.controller.suspend();
      this.autoPath = [];
      // Stop the body so stale velocity doesn't drive facing/locomotion when control returns.
      for (const eid of query(this.world, [PlayerControlled, Velocity])) {
        Velocity.x[eid] = 0;
        Velocity.y[eid] = 0;
        Velocity.z[eid] = 0;
      }
    }
  }

  /** Loading suspension is independent of script, spectate and vehicle control ownership. */
  setPlacementPending(pending: boolean): void {
    this.placementPending = pending;
    if (pending) {
      this.resetFalling();
      this.resetCrouching();
      this.swimming?.controller.suspend();
      for (const eid of query(this.world, [PlayerControlled, Velocity])) {
        Velocity.x[eid] = 0;
        Velocity.y[eid] = 0;
        Velocity.z[eid] = 0;
      }
    }
  }

  swimmingSnapshot(): null | SwimmingSnapshot {
    return this.swimming?.controller.snapshot() ?? null;
  }

  /** Planar velocity (Z-up) for a forward/right input at `speed`, relative to the camera. */
  private cameraRelativeMove(forwardInput: number, rightInput: number, speed: number): { x: number; y: number } {
    // Camera look direction (scene Y-up) projected to the ground, converted to
    // GTA Z-up: (x, y, z) → (x, −z, 0). Right = forward × up(0,0,1).
    this.camera.getWorldDirection(this.forward);
    this.forward.set(this.forward.x, -this.forward.z, 0);
    if (this.forward.lengthSq() < 1e-6) {
      this.forward.set(0, 1, 0); // looking straight down/up — pick a stable axis
    }
    this.forward.normalize();
    this.right.set(this.forward.y, -this.forward.x, 0);

    let x = this.forward.x * forwardInput + this.right.x * rightInput;
    let y = this.forward.y * forwardInput + this.right.y * rightInput;
    const length = Math.hypot(x, y);
    if (length > 0) {
      x = (x / length) * speed;
      y = (y / length) * speed;
    }

    return { x, y };
  }

  /** Desired planar velocity + jump for this step — scripted auto-run if active, else player input. */
  private desiredMove(players: ArrayLike<number>): { jump: boolean; target: { x: number; y: number } } {
    const { movement } = this.config;
    if (this.autoIndex < this.autoPath.length && players.length > 0) {
      // Scripted auto-run (e.g. around to a car door) — ignore manual input until arrival.
      return { jump: false, target: this.moveToward(players[0], movement.runSpeed) };
    }
    const move = this.input.move();
    const target = this.cameraRelativeMove(
      move.y,
      move.x,
      this.crouching.snapshot().active
        ? Math.min(movement.walkSpeed, move.y < 0 ? CROUCH_BACKWARD_SPEED : CROUCH_FORWARD_SPEED)
        : this.input.isActive('run')
          ? movement.runSpeed
          : movement.walkSpeed,
    );

    return { jump: !this.crouching.snapshot().active && this.input.isActive('jump'), target };
  }

  private gravityAcceleration(): number {
    const provided = this.gravityZ?.() ?? DEFAULT_GRAVITY_Z;

    return Number.isFinite(provided) && Number.isFinite(Math.fround(provided)) ? provided : DEFAULT_GRAVITY_Z;
  }

  /** Stop horizontal motion that would carry the body further outside the server's rectangle. */
  private limitToWorldBounds(eid: number, step: number): void {
    const bounds = this.worldBounds?.() ?? null;
    if (!bounds) return;
    const position = this.physics.readBody(RigidBody.handle[eid]).position;
    const wantX = Velocity.x[eid] * step;
    const wantY = Velocity.y[eid] * step;
    const [dx, dy] = limitMotion([position[0], position[1]], [wantX, wantY], bounds);
    if (dx !== wantX) Velocity.x[eid] = dx / step;
    if (dy !== wantY) Velocity.y[eid] = dy / step;
  }

  /** Planar velocity toward the current path waypoint; advances/flags arrival as points are reached. */
  private moveToward(eid: number, speed: number): { x: number; y: number } {
    const target = this.autoPath[this.autoIndex];
    const dx = target[0] - Transform.x[eid];
    const dy = target[1] - Transform.y[eid];
    const distance = Math.hypot(dx, dy);
    if (distance < ARRIVE_DISTANCE) {
      this.autoIndex += 1;
      if (this.autoIndex >= this.autoPath.length) {
        this.autoPath = [];
        this.autoArrived = true;

        return { x: 0, y: 0 };
      }

      return this.moveToward(eid, speed); // head to the next waypoint
    }

    return { x: (dx / distance) * speed, y: (dy / distance) * speed };
  }

  private recordLanding(body: number, move: CharacterMove, velocityZ: number): void {
    const position = this.physics.readBody(body).position;
    const landing = this.falling.step(
      move.grounded,
      velocityZ,
      [position[0] + move.movement[0], position[1] + move.movement[1], position[2] + move.movement[2]],
      move.fallDamageSupported === true,
    );
    if (landing) this.onLanding?.(landing);
  }

  private swim(eid: number, step: number): boolean {
    if (!this.swimming) return false;
    const position = this.physics.readBody(RigidBody.handle[eid]).position;
    const floor = this.physics.raycast(position, [0, 0, -1], 3, RigidBody.handle[eid]);
    const intent = this.input.move();
    const move = this.cameraRelativeMove(intent.y, intent.x, Math.min(1, Math.hypot(intent.x, intent.y)));
    this.camera.getWorldDirection(this.forward);
    const result = this.swimming.controller.step({
      ascend: this.input.isActive('jump'),
      dive: this.input.isActive('dive'),
      dt: step,
      enabled: this.enabled,
      grounded: Velocity.grounded[eid] === 1,
      groundHeight: floor?.point[2] ?? null,
      interior: this.swimming.interior(),
      lookPitch: Math.asin(Math.max(-1, Math.min(1, this.forward.y))),
      move: [move.x, move.y],
      position,
      sprint: this.input.isActive('run'),
      velocity: [Velocity.x[eid], Velocity.y[eid], Velocity.z[eid]],
    });
    if (!result.active) return false;
    // SCM stage 5 (PLCHUTE_4769–5544): deployed water landing cleans up
    // immediately. Freefall entering water follows stage 7 without consumption.
    // The presentation snapshot is cleared while control or spawn placement is gated;
    // the planner and captured inventory token remain live across that suspension.
    if (this.parachute.canopyDeployed && this.parachuteToken !== null) {
      this.parachuteConsumption?.consume(this.parachuteToken);
    }
    if (this.parachute.active) this.resetParachute();
    this.resetCrouching();
    this.resetFalling();
    const applied = this.physics.moveCharacter(
      this.controller,
      RigidBody.handle[eid],
      RigidBody.collider[eid],
      result.displacement,
    );
    Velocity.x[eid] = applied.movement[0] / step;
    Velocity.y[eid] = applied.movement[1] / step;
    Velocity.z[eid] = applied.movement[2] / step;
    Velocity.grounded[eid] = applied.grounded ? 1 : 0;
    if (result.drowningDamage > 0) this.swimming.onDamage(result.drowningDamage);

    return true;
  }

  /**
   * Freefall/canopy branch (the swim precedent): the planner names the step's displacement and pose;
   * this resolves it through the real kinematic capsule and publishes the snapshot for the pose side.
   * Water keeps swim priority (the native water landing hands the ped to the swim task too); a chute
   * absorbs its own landing (fall tracking resets only while deployed), an undeployed ground hit is
   * handed back to the ordinary path with the fall damage trail intact.
   */
  private para(eid: number, step: number): boolean {
    const body = this.physics.readBody(RigidBody.handle[eid]);
    const position = body.position;
    const ground = this.physics.raycast(position, [0, 0, -1], 64, RigidBody.handle[eid]);
    const move = this.input.move();
    const result = this.parachute.step({
      armed: parachuteLink.armed,
      dt: step,
      facing: yawOf(body.quaternion),
      fire: this.input.isActive('fire'),
      groundDistance: ground ? position[2] - ground.point[2] : null,
      grounded: Velocity.grounded[eid] === 1,
      move: [move.x, move.y],
      velocity: [Velocity.x[eid], Velocity.y[eid], Velocity.z[eid]],
    });
    parachuteLink.snapshot = result.snapshot;
    if (result.snapshot?.phase === 'deploy' && this.parachuteToken === null) {
      this.parachuteToken = this.parachuteConsumption?.capture() ?? null;
    }
    if (result.consumed && this.parachuteToken !== null) this.parachuteConsumption?.consume(this.parachuteToken);
    if (result.severeImpact) this.onParachuteFatal?.();
    if (!result.snapshot) this.parachuteToken = null;
    if (!result.snapshot) return false;
    this.resetCrouching();
    if (result.snapshot.deployed) this.resetFalling();
    if (result.snapshot.phase === 'land' && result.snapshot.landing === 'soft') return false;
    const applied = this.physics.moveCharacter(
      this.controller,
      RigidBody.handle[eid],
      RigidBody.collider[eid],
      result.displacement,
    );
    Velocity.x[eid] = applied.movement[0] / step;
    Velocity.y[eid] = applied.movement[1] / step;
    Velocity.z[eid] = applied.movement[2] / step;
    Velocity.grounded[eid] = applied.grounded ? 1 : 0;

    return true;
  }

  /** Diagnostics: the live descent snapshot (the swimmingSnapshot precedent), null when inactive. */
  parachuteSnapshot(): ReturnType<ParachuteDescent['step']>['snapshot'] {
    return parachuteLink.snapshot;
  }

  private updateCrouching(players: ArrayLike<number>): void {
    let reason = this.crouchEligibility?.() ?? null;
    if (!reason && this.autoIndex < this.autoPath.length) reason = 'scripted-movement';
    if (!reason && this.swimming?.controller.snapshot().active) reason = 'swimming';
    if (!reason && (players.length === 0 || Velocity.grounded[players[0]] !== 1)) reason = 'airborne';
    const intent = this.input.move();
    this.crouching.step(
      this.input.isActive('crouch'),
      reason,
      this.input.isActive('run') && Math.hypot(intent.x, intent.y) > 0,
    );
  }
}

/** The on-foot body yaw (rotation about +Z) carried by the kinematic body's quaternion ([x,y,z,w]). */
function yawOf(quaternion: readonly [number, number, number, number]): number {
  const [x, y, z, w] = quaternion;
  if (![x, y, z, w].every(Number.isFinite)) return 0;

  return 2 * Math.atan2(z, w);
}

/** Move an entity's horizontal velocity toward (tx, ty) by at most `maxDelta` (planar). */
function approach(eid: number, tx: number, ty: number, maxDelta: number): void {
  const dx = tx - Velocity.x[eid];
  const dy = ty - Velocity.y[eid];
  const distance = Math.hypot(dx, dy);
  if (distance <= maxDelta || distance === 0) {
    Velocity.x[eid] = tx;
    Velocity.y[eid] = ty;

    return;
  }
  Velocity.x[eid] += (dx / distance) * maxDelta;
  Velocity.y[eid] += (dy / distance) * maxDelta;
}
