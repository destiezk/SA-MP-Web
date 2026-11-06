import type { Object3D } from 'three';

import { animationOfId } from '../plugins/mp/animation-index';

/** Weapon 46 PARACHUTE — the pack slice's spine weapon (held-weapon-models HELD_SPINE_WEAPON_ID). */
export const PARACHUTE_WEAPON_ID = 46;
/** Weapon.dat name of 46 (non-firearm-weapons entry(46, 'PARACHUTE', ...)). */
export const PARACHUTE_WEAPON_NAME = 'PARACHUTE';
/** The open canopy object: model 3131 `PARACHUTE` (dll canopy create 0x100A7D90 pushes 0xC3B). */
export const PARACHUTE_MODEL_ID = 3131;

/**
 * Native freefall/canopy motion constants — the SA-MP vendor script's own globals, set once in the
 * INITIAL thread (`SA-MP-main/scm/main.txt` lines 1224-1229: `$1500 = 5.0 … $1505 = 32.0`) and read by
 * the PLAYER_PARACHUTE external script (evidence extract
 * `samp-web/docs/NATIVE_EVIDENCE.md#held-parachute-2026-10-30`).
 * Script velocity opcodes operate on the engine's m/s velocity vector, the same scale as the
 * character controller's ECS {@link Velocity}.
 */
export const PARACHUTE_MOTION = {
  /** $1500 — canopy ride forward speed (m/s along the facing). */
  canopyForward: 5.0,
  /** $1501 — canopy vertical speed neutral/forward ("float"). */
  canopyFloatVz: -5.0,
  /** $1503 — canopy vertical speed pulled back ("decel"). */
  canopyDecelVz: -1.5,
  /** $1504 — freefall terminal vertical speed cap. */
  freefallVzCap: -30.0,
  /** $1505 — freefall horizontal boost at a full dive (multiplies smoothedY/30). */
  freefallBoost: 32.0,
  /** PLCHUTE_406: freefall begins when falling faster than this (m/s). */
  entryVz: -10.0,
  /** PLCHUTE_406: …with more ground clearance than this (m). */
  entryGroundDistance: 20.0,
  /** Canopy landing: impacts harder than this play the front roll (PLCHUTE_5108 threshold −4). */
  landingRollVz: 4.0,
  /** PARA_OPEN_O object clip length — the deploy velocity interpolation window (dll 0x100A7D90: 1000). */
  deploySeconds: 1.0,
  /** Canopy open scale ramp: the script's 500 ms `08D2 scale_model` (PLCHUTE_3184). */
  openRampSeconds: 0.5,
  /** [JUDGEMENT] 1 s proxy for PARA_LAND_O reaching completion before cleanup. */
  landLingerSeconds: 1.0,
  /** Deploy animation is a one-shot (`loopA 0 … time -2`), everything else loops. */
  oneShotClips: ['para_open', 'fall_front'] as readonly string[],
} as const;

/** The pose clips the planner names (plain IFP keys, lowercased like the local controller's). */
export const PARACHUTE_CLIPS = {
  dive: 'fall_skydive_accel',
  freefall: 'fall_skydive',
  landRoll: 'fall_front',
  open: 'para_open',
  ride: 'para_float',
  steerLeft: 'para_steerl',
  steerRight: 'para_steerr',
  slow: 'para_decel',
  /** The pose system falls back to this PED-library clip while the PARACHUTE bank is not loaded — the
   * native plays the same PED clip until "PARACHUTE" finishes loading (PLCHUTE_605/736, IFP "PED"). */
  fallback: 'fall_skydive',
} as const;

/**
 * Wire ids of the PARACHUTE library (the foot-sync AnimationID records, 1-based samp.dll table;
 * `animationOfId` is the same table). `canopyDeployedOf` is the samp.dll ApplyParachuteAnim rule
 * (0x100A7EE0): PARA_OPEN creates the canopy (0x100A7D90), PARA_DECEL/FLOAT/STEERL/STEERR re-ensure
 * it, PARA_LAND_WATER keeps it for the water landing — the other ids never show one.
 */
export function parachuteWireIdOf(clip: string): null | number {
  for (let id = 1; id <= 1812; id += 1) {
    const animation = animationOfId(id);
    if (animation !== null && animation.library === 'parachute' && animation.name === clip) return id;
  }

  return null;
}

const CANOPY_DEPLOYED_IDS: ReadonlySet<number> = new Set(
  ['para_open', 'para_decel', 'para_float', 'para_steerl', 'para_steerr', 'para_land_water'].map(
    (clip) => parachuteWireIdOf(clip) ?? 0,
  ),
);

/** samp.dll rule P6 (0x100A7EE0, gated on the ped's current weapon being 46): whether this foot-sync
 * AnimationID shows the open canopy on the remote. Pure; the ids are the dll's own table. */
export function canopyDeployedOf(animationId: number): boolean {
  return CANOPY_DEPLOYED_IDS.has(animationId);
}

export type ParachutePhase = 'canopy' | 'deploy' | 'freefall' | 'land';

export interface ParachuteInput {
  /** Weapon 46 is the ped's current weapon (the pack slice's provider). */
  armed: boolean;
  /** Fixed step seconds. */
  dt: number;
  /** The ped's current facing yaw about +Z (the native seeds `1@ = Actor.Angle` at entry). */
  facing: number;
  /** Fire control level — the native deploy key (00E1 player pressed_key 17, PLCHUTE_2290). */
  fire: boolean;
  /** Downward ground clearance; null = unknown → the entry test fails closed. */
  groundDistance: null | number;
  grounded: boolean;
  /** Move axes in the engine convention: x = strafe right (+), y = forward (+). */
  move: readonly [number, number];
  /** Current velocity (m/s, Z-up). */
  velocity: readonly [number, number, number];
}

export interface ParachuteSnapshot {
  /** The pose clip for this frame (plain IFP name; the pose system falls back when absent). */
  clip: string;
  /** True while the canopy object is drawn (deploy → the land linger's end). */
  deployed: boolean;
  /** Facing yaw about +Z (radians) — the pose system applies it as rotation.z. */
  facing: number;
  /** Landing outcome of the final descent step (null while descending). */
  landing: null | 'roll' | 'soft';
  /** Canopy open scale progress 0..1 (the 500 ms ramp; 1 = fully open). */
  openProgress: number;
  /** Body pitch (radians) — the native per-frame `083E set_actor rotation 3@ 2@ 1@` x component. */
  pitch: number;
  /** Increments on every deploy; the canopy presentation re-arms its ramp on a change. */
  sequence: number;
  phase: ParachutePhase;
}

export interface ParachuteStep {
  /** Body displacement for this fixed step; collision resolution stays with the caller. */
  displacement: [number, number, number];
  /** Pose/visual state (null when the planner is inactive and ordinary movement resumes). */
  snapshot: null | ParachuteSnapshot;
  /** One-shot deployed-landing cleanup; never emitted by reset or undeployed ground contact. */
  consumed?: true;
  /** Native script requests death at a deployed impact faster than 10 m/s; host death integration is open. */
  severeImpact?: true;
}

/**
 * Canvas-host stays untouched (slice file ownership): the pose side publishes the armed state, the
 * movement side publishes the snapshot, the attachments system registers the canopy model loader.
 * Module-scope on purpose — the three owner systems are constructed independently by the host.
 */
export const parachuteLink: {
  /** Canopy model loader (model 3131); registered by the player-attachments system's deps. */
  host: null | { load: (modelId: number) => Promise<Object3D> };
  /** Written by the pose system each frame from the weapon provider. */
  armed: boolean;
  /** Written by the movement system each fixed step (null = inactive). */
  snapshot: null | ParachuteSnapshot;
} = { host: null, armed: false, snapshot: null };

/** Native scale conversions. The script reads the joystick axis as a signed int (±128 full throw,
 * deadzone 40) and divides by 4.267 into ±30 "speed units"; the engine's move axes are ±1 floats. */
const AXIS_UNITS = 30;
/** The script's raw deadzone 40 int units ≈ 40 / 4.267 ≈ 9.4 of the ±30 speed units. */
const AXIS_DEADZONE = 40 / 4.267;
/** The SA script's logical frame rate (`wait 0` = one frame; SA runs game logic at 30 Hz). */
const LOGIC_HZ = 30;

/**
 * The vendor PLAYER_PARACHUTE state machine, ported from the recovered script (see the module
 * constants for every cited line) with the samp.dll remote rules as corroboration. Pure TypeScript:
 * the caller resolves collision, water and rendering. Movement rates use the script's per-frame
 * factors mapped to continuous time at the 30 Hz logical rate — `k(fps)` = `1 − factor^(fps·dt)`
 * [JUDGEMENT: the discrete script loop expressed frame-rate independently].
 *
 * Phases: freefall (steer + dive, deploy on fire) → deploy (1 s PARA_OPEN_O interpolation) →
 * canopy (ride/steer) → land (roll clip or immediate soft resume). There is NO altitude-based
 * auto-deploy in the native script — the canopy opens only on the fire key (PLCHUTE_2290); hitting
 * the ground undeployed exits the planner and the ordinary fall-damage path applies (the script's
 * stage-2 death and the accepted falling slice agree on that seam by design).
 */
export class ParachuteDescent {
  private deploySeconds = 0;
  private deployed = false;
  private entryVelocity: readonly [number, number, number] = [0, 0, 0];
  private facing = 0;
  private landSeconds = 0;
  private landing: null | 'roll' | 'soft' = null;
  private lastDescentVz: null | number = null;
  private phase: null | ParachutePhase = null;
  private sequence = 0;
  private smoothedX = 0;
  private smoothedY = 0;

  /** True while a descent is live (the controller routes the step through this planner). */
  get active(): boolean {
    return this.phase !== null;
  }

  /** Planner state survives temporary presentation/control gates. */
  get canopyDeployed(): boolean {
    return this.deployed;
  }

  reset(): void {
    this.phase = null;
    this.deployed = false;
    this.landing = null;
    this.lastDescentVz = null;
  }

  step(input: ParachuteInput): ParachuteStep {
    if (!Number.isFinite(input.dt) || input.dt <= 0) return this.inactive();
    const axisX = clampAxis(input.move[0]);
    const axisY = clampAxis(-input.move[1]); // native forward = negative y (KEY_UP −128)
    if (this.phase === null) return this.enter(input, axisX, axisY);
    if (!input.armed) {
      this.reset();

      return this.inactive(); // dll 0x100A7D00: the canopy dies as soon as weapon 46 is gone
    }
    switch (this.phase) {
      case 'freefall':
        return this.stepFreefall(input, axisX, axisY);
      case 'deploy':
        return this.stepDeploy(input, axisX, axisY);
      case 'canopy':
        return this.stepCanopy(input, axisX, axisY);
      case 'land':
        return this.stepLand(input.dt);
    }
  }

  /** PLCHUTE_406: in the air, falling faster than −10 m/s with > 20 m of clearance. */
  private enter(input: ParachuteInput, axisX: number, axisY: number): ParachuteStep {
    const falling = input.velocity[2] < PARACHUTE_MOTION.entryVz;
    const clear =
      input.groundDistance !== null && input.groundDistance > PARACHUTE_MOTION.entryGroundDistance;
    if (!input.armed || input.grounded || !falling || !clear) return this.inactive();
    this.phase = 'freefall';
    this.deployed = false;
    this.landing = null;
    this.facing = Number.isFinite(input.facing) ? input.facing : this.facing;
    this.smoothedX = axisX;
    this.smoothedY = axisY;
    this.entryVelocity = [...input.velocity];

    return this.stepFreefall(input, axisX, axisY);
  }

  private stepFreefall(input: ParachuteInput, axisX: number, axisY: number): ParachuteStep {
    if (input.grounded) {
      // Undeployed ground contact: hand back to the ordinary path (fall damage tracks the flight).
      this.reset();

      return this.inactive();
    }
    if (input.fire) {
      this.phase = 'deploy';
      this.deploySeconds = 0;
      this.deployed = true;
      this.sequence += 1;
      this.entryVelocity = [...input.velocity];

      return this.stepDeploy(input, axisX, axisY);
    }
    this.smooth(axisX, axisY, input.dt);
    this.facing -= this.smoothedX * (dtRadians(input.dt) / 5); // PLCHUTE_1078: 1@ -= 2@/5
    const velocity = freefallVelocity(input.velocity, this.facing, this.smoothedY, input.dt);

    return {
      displacement: [velocity[0] * input.dt, velocity[1] * input.dt, velocity[2] * input.dt],
      snapshot: {
        clip: freefallClip(axisX, axisY),
        deployed: false,
        facing: this.facing,
        landing: null,
        openProgress: 0,
        pitch: pitchOf(this.smoothedY),
        phase: 'freefall',
        sequence: this.sequence,
      },
    };
  }

  /** PLCHUTE_2693-3184: steer damps, PARA_OPEN_O interpolates the velocity to the canopy ride. */
  private stepDeploy(input: ParachuteInput, axisX: number, axisY: number): ParachuteStep {
    // [JUDGEMENT] grounded approximates the script's measured post-collision vz > -0.1.
    // Use the last commanded pre-collision vz for the script's separate $1509 severity.
    if (input.grounded) return this.beginLand(this.lastDescentVz ?? input.velocity[2], input.dt);
    this.deploySeconds += input.dt;
    const progress = Math.min(1, this.deploySeconds / PARACHUTE_MOTION.deploySeconds);
    const target = canopyVelocity(this.facing, PARACHUTE_MOTION.canopyFloatVz);
    const x = this.entryVelocity[0] + (target[0] - this.entryVelocity[0]) * progress;
    const y = this.entryVelocity[1] + (target[1] - this.entryVelocity[1]) * progress;
    const z = this.entryVelocity[2] + (target[2] - this.entryVelocity[2]) * progress;
    this.lastDescentVz = z;
    if (progress >= 1) this.phase = 'canopy';

    return {
      displacement: [x * input.dt, y * input.dt, z * input.dt],
      snapshot: {
        clip: PARACHUTE_CLIPS.open,
        deployed: true,
        facing: this.facing,
        landing: null,
        openProgress: openProgressOf(progress),
        pitch: 0,
        phase: 'deploy',
        sequence: this.sequence,
      },
    };
  }

  private stepCanopy(input: ParachuteInput, axisX: number, axisY: number): ParachuteStep {
    if (input.grounded) return this.beginLand(this.lastDescentVz ?? input.velocity[2], input.dt);
    this.smooth(axisX, axisY, input.dt);
    this.facing -= this.smoothedX * (dtRadians(input.dt) / 15); // PLCHUTE_3419: 1@ -= 2@/15
    // Y-dominant past the deadzone with the native axis >= 0 is the pulled-back brake (PARA_DECEL,
    // $1503); forward and neutral both ride PARA_FLOAT ($1501).
    const braking = pastDeadzone(axisX, axisY) && dominant(axisX, axisY) === 'y' && axisY >= 0;
    const targetVz = braking ? PARACHUTE_MOTION.canopyDecelVz : PARACHUTE_MOTION.canopyFloatVz;
    // PLCHUTE_4046/3877: $1509 += (target − $1509)/20 per frame; horizontal is set directly.
    const alpha = 1 - Math.pow(1 - 1 / 20, LOGIC_HZ * input.dt);
    const ride = canopyVelocity(this.facing, targetVz);
    const vz = input.velocity[2] + (targetVz - input.velocity[2]) * alpha;
    this.lastDescentVz = vz;
    const clip = canopyClip(axisX, axisY);

    return {
      displacement: [ride[0] * input.dt, ride[1] * input.dt, vz * input.dt],
      snapshot: {
        clip,
        deployed: true,
        facing: this.facing,
        landing: null,
        openProgress: 1,
        pitch: 0,
        phase: 'canopy',
        sequence: this.sequence,
      },
    };
  }

  /** PLCHUTE_4967-5298: a deployed landing never falls back into the planner mid-frame. */
  private beginLand(impactVz: number, dt: number): ParachuteStep {
    if (impactVz < -10) {
      // PLCHUTE_5108 -> stage 2 requests death and cleanup. Cleanup is wired;
      // no death is synthesized here until its host integration is evidenced.
      this.reset();
      return { ...this.inactive(), consumed: true, severeImpact: true };
    }
    this.landing = -impactVz > PARACHUTE_MOTION.landingRollVz ? 'roll' : 'soft';
    this.phase = 'land';
    this.landSeconds = 0;

    return this.stepLand(dt);
  }

  private stepLand(dt: number): ParachuteStep {
    this.landSeconds += dt;
    if (this.landSeconds >= PARACHUTE_MOTION.landLingerSeconds) {
      this.reset();

      return { ...this.inactive(), consumed: true };
    }

    return {
      displacement: [0, 0, 0],
      snapshot: {
        clip: this.landing === 'soft' ? 'run_player' : PARACHUTE_CLIPS.landRoll,
        deployed: true,
        facing: this.facing,
        landing: this.landing,
        openProgress: 1,
        pitch: 0,
        phase: 'land',
        sequence: this.sequence,
      },
    };
  }

  /** PLCHUTE_977/3318: `axis += (joystick/4.267 − axis)/20` per script frame. */
  private smooth(axisX: number, axisY: number, dt: number): void {
    const alpha = 1 - Math.pow(1 - 1 / 20, LOGIC_HZ * dt);
    this.smoothedX += (axisX - this.smoothedX) * alpha;
    this.smoothedY += (axisY - this.smoothedY) * alpha;
  }

  private inactive(): ParachuteStep {
    return { displacement: [0, 0, 0], snapshot: null };
  }
}

/** Heading-locked ride velocity: forward = (−sin, cos)·speed (the controller's own facing convention). */
function canopyVelocity(facing: number, vz: number): [number, number, number] {
  return [-Math.sin(facing) * PARACHUTE_MOTION.canopyForward, Math.cos(facing) * PARACHUTE_MOTION.canopyForward, vz];
}

/**
 * PLCHUTE_1444: target = (−sin, cos)·(−smoothedY/30·$1505) [the script's 4@ is negative on a dive, so
 * the dive flies forward], blended at 1% per frame; vz only gets the $1504 terminal cap.
 */
function freefallVelocity(
  velocity: readonly [number, number, number],
  facing: number,
  smoothedY: number,
  dt: number,
): readonly [number, number, number] {
  const speed = (-smoothedY / AXIS_UNITS) * PARACHUTE_MOTION.freefallBoost;
  const targetX = -Math.sin(facing) * speed;
  const targetY = Math.cos(facing) * speed;
  const alpha = 1 - Math.pow(1 - 0.01, LOGIC_HZ * dt);
  const x = velocity[0] + (targetX - velocity[0]) * alpha;
  const y = velocity[1] + (targetY - velocity[1]) * alpha;
  const z = Math.max(velocity[2], PARACHUTE_MOTION.freefallVzCap);

  return [x, y, z];
}

function freefallClip(axisX: number, axisY: number): string {
  if (!pastDeadzone(axisX, axisY)) return PARACHUTE_CLIPS.freefall;
  if (dominant(axisX, axisY) === 'x') return axisX >= 0 ? PARACHUTE_CLIPS.steerRight : PARACHUTE_CLIPS.steerLeft;

  return axisY < 0 ? PARACHUTE_CLIPS.dive : PARACHUTE_CLIPS.freefall;
}

function canopyClip(axisX: number, axisY: number): string {
  if (!pastDeadzone(axisX, axisY)) return PARACHUTE_CLIPS.ride;
  if (dominant(axisX, axisY) === 'x') return axisX >= 0 ? PARACHUTE_CLIPS.steerRight : PARACHUTE_CLIPS.steerLeft;

  return axisY < 0 ? PARACHUTE_CLIPS.ride : PARACHUTE_CLIPS.slow;
}

/** PLCHUTE_5544: rotation x = smoothedY degrees (±30), forward dive = negative. */
function pitchOf(smoothedY: number): number {
  return (Math.max(-AXIS_UNITS, Math.min(AXIS_UNITS, smoothedY)) * Math.PI) / 180;
}

/** The 500 ms scale ramp sits in the second half of the 1 s deploy (PLCHUTE_2963-3184). */
function openProgressOf(progress: number): number {
  return Math.max(0, Math.min(1, (progress - 0.5) / 0.5));
}

function dominant(axisX: number, axisY: number): 'x' | 'y' {
  return Math.abs(axisX) > Math.abs(axisY) ? 'x' : 'y';
}

function pastDeadzone(axisX: number, axisY: number): boolean {
  return Math.abs(axisX) > AXIS_DEADZONE || Math.abs(axisY) > AXIS_DEADZONE;
}

function clampAxis(axis: number): number {
  if (!Number.isFinite(axis)) return 0;

  return Math.max(-1, Math.min(1, axis)) * AXIS_UNITS;
}

/** Per-frame script factors expressed per second: radians of heading per script frame = 1/5 or 1/15. */
function dtRadians(dt: number): number {
  return (LOGIC_HZ * dt * Math.PI) / 180;
}
