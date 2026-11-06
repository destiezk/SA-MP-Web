import { Quaternion, Vector3 } from 'three';

import type { BikeHandling, Vec3 } from '../interfaces/world-adapter.interface';
import type { Rapier } from './rapier';

import {
  capLeanPitch,
  quadAirSteerTurnDelta,
  quadLeanAngle,
  type QuadLeanFrame,
  type QuadLeanSettings,
  quadLeanTurnDelta,
  type QuadRiderInput,
  smoothQuadLean,
} from '../vehicle/quad-lean';

type Body = ReturnType<InstanceType<Rapier['World']>['createRigidBody']>;

/** The lean settings plus the wheelie/stoppie angles the ProcessControl damping branch modulation reads
 * (exe 0x6CDD82 / 0x6CDDF3; the native holds them as sines after ConvertBikeDataToGameUnits 0x6F5290). */
type QuadDampingSettings = QuadLeanSettings & Pick<BikeHandling, 'stoppieAngleDegrees' | 'wheelieAngleDegrees'>;

const FRAMES_PER_SECOND = 50;
/** The host refreshes the rider input every drive frame; a rider that stopped refreshing has left the quad. */
const RIDER_TIMEOUT_SECONDS = 0.25;
/**
 * `CQuadBike::ProcessControl` (exe 0x6CDCC0, local player only) damping constants (exe data block 0x871ABC..0x871ACC):
 * the base factor 0.995, the quadratic rate denominator K_x = 0.5 (front wheels touching branch) and K_y = 1.0 (roll,
 * never modified by the exe branches); the rates are damped in object space by `pow(f, dt)` and yaw is untouched.
 * The branch modulation of the pitch factor (A and K_x per wheel/pitch state) is ported in
 * {@link quadPitchDampingFactors}.
 */
const PITCH_DAMPING = 0.995;
const PITCH_RATE_DENOMINATOR = 0.5;
const ROLL_RATE_DENOMINATOR = 1;
/** exe 0x6CDD82..0x6CDDAD wheelie branch (fronts off ground, a rear touching, nose up): `A = 0.995 − min(0.07, |wheelieAng − fwd.z|·0.25)`. */
const WHEELIE_DAMPING_CAP = 0.07;
const WHEELIE_ANGLE_SCALE = 0.25;
/** exe 0x6CDDF3..0x6CDE1E stoppie branch (fronts on, rear timers at 1, nose down): `A = 0.995·(0.9 + min(0.1, |stoppieAng − fwd.z|·0.3))`. */
const STOPPIE_BASE_FACTOR = 0.9;
const STOPPIE_DAMPING_CAP = 0.1;
const STOPPIE_ANGLE_SCALE = 0.3;
/** CAutomobile's `m_WheelCounts` decay timer: ground contact resets it to 4 native frames, it decays by the time
 * step while the wheel is off ground (Automobile.cpp:706-716), and the stoppie branch (exe 0x6CDDC4/0x6CDDCC)
 * compares both rear timers against exactly 1.0 — a coincidence that only lands when a whole native frame elapsed
 * per step, like the exe's dt = 1.0 at 50 fps; at the world's 60 Hz tick it does not fire, as documented. */
const WHEEL_COUNT_CONTACT = 4;
const WHEEL_COUNT_STOPPIE = 1;
/** The dominant grounded factor pair (fronts touching, stoppie timers missed). */
const GROUNDED_PITCH_FACTORS: QuadPitchDampingFactors = { base: PITCH_DAMPING, denominator: PITCH_RATE_DENOMINATOR };
const NEUTRAL: QuadRiderInput = { accelerate: false, brakePedal: false, handbrake: false, lean: 0, steer: 0 };

/** Per-axle wheel ground contact of one quad sample (`m_fWheelsSuspensionCompression == 1` is a fully relaxed,
 * off-ground wheel; Rapier reports the same state as `!wheelIsInContact`). Wheels are classified by the sign of
 * their chassis connection's forward component. */
export interface QuadWheelContacts {
  /** Front-axle wheels in ground contact, in Rapier wheel order. */
  front: boolean[];
  /** Rear-axle wheels in ground contact, in Rapier wheel order. */
  rear: boolean[];
}

/** The ground/pitch sample the native damping branch selection reads (exe 0x6CDD21..0x6CDE28). */
export interface QuadPitchDampingGround {
  /** Front-axle wheel contact sample ({@link QuadWheelContacts.front}). */
  frontContacts: readonly boolean[];
  /** Rear-axle wheel contact sample ({@link QuadWheelContacts.rear}). */
  rearContacts: readonly boolean[];
  /** `m_WheelCounts` decay timers of the rear wheels, native frames since ground contact (Rapier wheel order). */
  rearWheelCounts: readonly number[];
  /** `sin(stoppieAngleDegrees)` — the exe's in-memory handling form (ConvertBikeDataToGameUnits 0x6F5290). */
  stoppieAngleSine: number;
  /** The pitch reference `m_matrix->GetForward().z`. */
  forwardZ: number;
  /** `sin(wheelieAngleDegrees)` — the exe's in-memory handling form (ConvertBikeDataToGameUnits 0x6F5290). */
  wheelieAngleSine: number;
}

/** The selected pitch damping `f_x = base / (1 + denominator·ω_x²)` of one native state. */
export interface QuadPitchDampingFactors {
  base: number;
  denominator: number;
}

/** The per-step ground sample; `forwardZ` is derived from the body orientation inside {@link dampQuadPitchRoll}. */
export type QuadDampingGround = Omit<QuadPitchDampingGround, 'forwardZ'>;

/**
 * The pitch-factor branch table of `CQuadBike::ProcessControl` (exe 0x6CDD21..0x6CDE28). Fronts off ground
 * (both compression ratios == 1.0): K_x = 0.995, with the wheelie reduction of the base when at least one rear
 * wheel still touches and the quad is nose up. Fronts touching: K_x = 0.5 unless the rear `m_WheelCounts` decay
 * timers sit exactly on 1.0 (the exe's stoppie-timer coincidence), which switches to K_x = 0.995 and scales the
 * base by `(0.9 + min(0.1, |stoppieAng − fwd.z|·0.3))` when nose down. Non-finite handling sines fall through to
 * the unreduced state (the exe always holds valid handling data; an incomplete `!` row must not poison the factor
 * with NaN).
 */
export function quadPitchDampingFactors(ground: QuadPitchDampingGround): QuadPitchDampingFactors {
  const frontsOff = ground.frontContacts.length > 0 && ground.frontContacts.every((touching) => !touching);
  if (frontsOff) {
    const wheelie =
      ground.rearContacts.some(Boolean) &&
      ground.forwardZ > 0 &&
      Number.isFinite(ground.wheelieAngleSine) &&
      Number.isFinite(ground.forwardZ);
    if (!wheelie) return { base: PITCH_DAMPING, denominator: PITCH_DAMPING };
    const reduction = Math.min(
      WHEELIE_DAMPING_CAP,
      Math.abs(ground.wheelieAngleSine - ground.forwardZ) * WHEELIE_ANGLE_SCALE,
    );

    return { base: PITCH_DAMPING - reduction, denominator: PITCH_DAMPING };
  }
  const stoppie =
    ground.rearWheelCounts.length > 0 &&
    ground.rearWheelCounts.every((count) => count === WHEEL_COUNT_STOPPIE) &&
    Number.isFinite(ground.stoppieAngleSine) &&
    Number.isFinite(ground.forwardZ);
  if (!stoppie) return GROUNDED_PITCH_FACTORS;
  if (ground.forwardZ < 0) {
    const factor = Math.min(
      STOPPIE_DAMPING_CAP,
      Math.abs(ground.stoppieAngleSine - ground.forwardZ) * STOPPIE_ANGLE_SCALE,
    );

    return { base: PITCH_DAMPING * (STOPPIE_BASE_FACTOR + factor), denominator: PITCH_DAMPING };
  }

  return { base: PITCH_DAMPING, denominator: PITCH_DAMPING };
}

export interface QuadDynamicsSnapshot {
  contacts: number;
  kind: 'quad';
  leanAngle: number;
  leanForward: number;
  rider: boolean;
}

/**
 * CQuadBike's local-player lean forces on a Rapier body (samp-web/docs/NATIVE_EVIDENCE.md#aircraft-quads-2026-10-30 §10): the rider's forward/back
 * lean is smoothed every step and feeds the native ProcessAI torques, applied as turn-speed deltas in native units
 * (1 native frame = 1/50 s; Rapier angular velocity = 50 x turn speed). Wheels, suspension and Rapier damping stay
 * the existing car setup; nothing here moves the body or touches a wheel.
 */
export class QuadDynamics {
  private input: QuadRiderInput = NEUTRAL;
  private lean = 0;
  private leanAngle = 0;
  /** Rear-wheel `m_WheelCounts` decay timers (native frames since ground contact), Rapier wheel order. */
  private rearWheelCounts: number[] = [];
  private riderSeconds = 0;
  private steerAngle = 0;

  constructor(
    private readonly body: Body,
    private readonly settings: QuadDampingSettings,
    private readonly centerOfMass: Vec3,
    private readonly steeringLockDegrees: number,
    private readonly contacts: () => QuadWheelContacts,
  ) {}

  /** One drive frame of rider input; `steerAngle` is the front-wheel angle (positive left). */
  setRider(input: QuadRiderInput, steerAngle: number): void {
    this.input = input;
    this.steerAngle = Number.isFinite(steerAngle) ? steerAngle : 0;
    this.riderSeconds = RIDER_TIMEOUT_SECONDS;
  }

  snapshot(): QuadDynamicsSnapshot {
    return {
      contacts: totalContacts(this.contacts()),
      kind: 'quad',
      leanAngle: this.leanAngle,
      leanForward: this.lean,
      rider: this.riderSeconds > 0,
    };
  }

  step(dt: number): void {
    const frames = dt * FRAMES_PER_SECOND;
    if (!Number.isFinite(frames) || frames <= 0) return;
    this.riderSeconds = Math.max(0, this.riderSeconds - dt);
    const contacts = this.contacts();
    this.rearWheelCounts = contacts.rear.map((touching, index) =>
      touching ? WHEEL_COUNT_CONTACT : Math.max((this.rearWheelCounts[index] ?? 0) - frames, 0),
    );
    const wheelGround: QuadDampingGround = {
      frontContacts: contacts.front,
      rearContacts: contacts.rear,
      rearWheelCounts: this.rearWheelCounts,
      stoppieAngleSine: sineOfDegrees(this.settings.stoppieAngleDegrees),
      wheelieAngleSine: sineOfDegrees(this.settings.wheelieAngleDegrees),
    };
    const rider = this.riderSeconds > 0;
    const input = rider ? this.input : NEUTRAL;
    // Native: disabled controls (and no rider) zero LeanFwd outright.
    this.lean = rider ? smoothQuadLean(this.lean, input.lean, frames) : 0;
    this.leanAngle = rider
      ? quadLeanAngle(this.leanAngle, this.settings, this.steerAngle, this.steeringLockDegrees, frames)
      : 0;
    if (!rider) return;
    const velocity = this.body.linvel();
    const angular = this.body.angvel();
    const rotation = this.body.rotation();
    const frame: QuadLeanFrame = {
      centerOfMass: this.centerOfMass,
      contactWheels: totalContacts(contacts),
      moveSpeed: [velocity.x / FRAMES_PER_SECOND, velocity.y / FRAMES_PER_SECOND, velocity.z / FRAMES_PER_SECOND],
      rotation: [rotation.x, rotation.y, rotation.z, rotation.w],
      turnSpeed: [angular.x / FRAMES_PER_SECOND, angular.y / FRAMES_PER_SECOND, angular.z / FRAMES_PER_SECOND],
    };
    const lean = capLeanPitch(quadLeanTurnDelta(frame, input, this.lean, this.settings, frames), frame);
    const air = quadAirSteerTurnDelta(frame, input, frames);
    const delta = new Vector3(lean[0] + air[0], lean[1] + air[1], lean[2] + air[2]);
    if (delta.lengthSq() > 0) {
      this.body.setAngvel(
        {
          x: angular.x + delta.x * FRAMES_PER_SECOND,
          y: angular.y + delta.y * FRAMES_PER_SECOND,
          z: angular.z + delta.z * FRAMES_PER_SECOND,
        },
        true,
      );
    }
    // Native frame order: the ProcessAI lean torques first, then the ProcessControl damping.
    this.dampPitchRoll(frames, wheelGround);
  }

  /** `CQuadBike::ProcessControl` (exe 0x6CDCC0): object-space pitch/roll damping, yaw untouched, rider quads only. */
  private dampPitchRoll(frames: number, ground: QuadDampingGround): void {
    if (this.body.isSleeping()) return;
    const angular = this.body.angvel();
    const rotation = this.body.rotation();
    const damped = dampQuadPitchRoll(
      [angular.x, angular.y, angular.z],
      [rotation.x, rotation.y, rotation.z, rotation.w],
      frames,
      ground,
    );
    this.body.setAngvel({ x: damped[0], y: damped[1], z: damped[2] }, true);
  }
}

function totalContacts(contacts: QuadWheelContacts): number {
  return contacts.front.filter((touching) => touching).length + contacts.rear.filter((touching) => touching).length;
}

/** The exe compares the handling wheelie/stoppie angles against `fwd.z` in the in-memory sine form. */
function sineOfDegrees(degrees: number): number {
  return Number.isFinite(degrees) ? Math.sin((degrees * Math.PI) / 180) : Number.NaN;
}

/** `CQuadBike::ProcessControl` (exe 0x6CDCC0, local player only): the pitch and roll rates are damped in object
 * space by `pow(f, dt)` with `f_x = A / (1 + K_x·ω_x²)` and `f_y = A / (1 + K_y·ω_y²)`; yaw is untouched.
 * Without `ground` (or for the degenerate-quaternion guard) the dominant grounded factors apply: A = 0.995
 * (exe 0x871ABC), K_x = 0.5 (exe 0x871AC0), K_y = 1.0 (exe 0x871AC4). With `ground`, the pitch factors come from
 * the exe's branch table ({@link quadPitchDampingFactors}); `forwardZ` is derived from the body orientation here
 * (the native `m_matrix->GetForward().z`). The exe's rate quadratic runs on turn speed (rad per native frame);
 * this port keeps the accepted quadratic on the given (Rapier, rad/s) rate — a stronger rate term, unchanged
 * decision J2. */
export function dampQuadPitchRoll(
  angvel: Vec3,
  rotation: readonly [number, number, number, number],
  frames: number,
  ground?: QuadDampingGround,
): Vec3 {
  if (![...angvel, ...rotation, frames].every(Number.isFinite) || frames <= 0) return [...angvel];
  const held = new Quaternion(rotation[0], rotation[1], rotation[2], rotation[3]);
  if (held.lengthSq() < 0.5) return [...angvel];
  const local = new Vector3(angvel[0], angvel[1], angvel[2]).applyQuaternion(held.clone().invert());
  const factors = ground
    ? quadPitchDampingFactors({
        ...ground,
        forwardZ: new Vector3(0, 1, 0).applyQuaternion(held).z,
      })
    : GROUNDED_PITCH_FACTORS;
  const pitchFactor = factors.base / (1 + factors.denominator * local.x * local.x);
  const rollFactor = PITCH_DAMPING / (1 + ROLL_RATE_DENOMINATOR * local.y * local.y);
  local.x *= Math.pow(pitchFactor, frames);
  local.y *= Math.pow(rollFactor, frames);
  const world = local.applyQuaternion(held);

  return [world.x, world.y, world.z];
}
