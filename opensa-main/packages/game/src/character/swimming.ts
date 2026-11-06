import type { Vec3 } from '../interfaces/world-adapter.interface';

export interface SwimmingInput {
  ascend: boolean;
  dive: boolean;
  dt: number;
  enabled: boolean;
  grounded: boolean;
  /** Actual supporting collision height; null when the downward query has no hit. */
  groundHeight: null | number;
  interior: number;
  /** Optional camera elevation in radians, positive looking upward. */
  lookPitch?: number;
  /** Camera-relative intent already transformed into native world XY. */
  move: readonly [number, number];
  /** Native Z-up capsule/root position. The controller never changes this position. */
  position: Vec3;
  sprint: boolean;
  velocity: Vec3;
}

export interface SwimmingOptions {
  diveDuration?: number;
  drowningDamagePerSecond?: number;
  /** Client tuning in seconds; native lung statistics/animation root-motion are not yet emulated. */
  maxBreathSeconds?: number;
  /** Exterior native water.dat sampler; unknown/dry locations must return null. */
  waterHeightAt: (x: number, y: number) => null | number;
}

export interface SwimmingSnapshot {
  active: boolean;
  breathFraction: number;
  breathSeconds: number;
  clip: null | string;
  pitch: number;
  state: SwimmingState;
  submerged: boolean;
  waterHeight: null | number;
}

export type SwimmingState = 'ascent' | 'dive' | 'dry' | 'sprint' | 'swim' | 'tread' | 'underwater';

export type SwimmingStep = SwimmingSnapshot & {
  /** Desired movement only: the caller MUST resolve it through the real capsule controller. */
  displacement: Vec3;
  drowningDamage: number;
  velocity: Vec3;
};

// Native TaskSimpleSwim::ProcessSwimmingResistance uses .55 m tread, .4 m breast,
// .2 m crawl root immersion, a .65 m surface check and -35 degrees initial dive.
// Mean root speeds and dive duration are measured from the source-identical native IFP banks.
// Spring response, underwater sprint playback multiplier and lung duration remain client tuning.
const IMMERSION = { sprint: 0.2, swim: 0.4, tread: 0.55 } as const;
const HEAD_OFFSET = 0.65;
const MAX_STEP = 0.1;
export const SWIMMING_NATIVE_MOTION = {
  breastSpeed: 3.0107421875 / 1.3,
  crawlSpeed: 2.5048828125 / 0.9,
  diveDuration: 1.0666667222976685,
  underwaterSpeed: 2.4951171875 / 1.5,
} as const;
// Full upright-capsule wading clearance is client collision tuning, not a native depth claim.
const SHALLOW_DEPTH = 2 * HEAD_OFFSET;
const CLIPS: Record<Exclude<SwimmingState, 'dry'>, string> = {
  ascent: 'swim_under',
  dive: 'swim_dive_under',
  sprint: 'swim_crawl',
  swim: 'swim_breast',
  tread: 'swim_tread',
  underwater: 'swim_glide',
};

/** Stateful water locomotion planner. Collision resolution and damage application remain with the caller. */
export class SwimmingController {
  private breath: number;
  private readonly capacity: number;
  private current: SwimmingSnapshot;
  private readonly damageRate: number;
  private diveHeld = false;
  private diveTime = 0;
  private readonly duration: number;
  private readonly waterHeightAt: SwimmingOptions['waterHeightAt'];

  constructor(options: SwimmingOptions) {
    this.capacity = positive(options.maxBreathSeconds, 20);
    this.duration = positive(options.diveDuration, SWIMMING_NATIVE_MOTION.diveDuration);
    this.damageRate = positive(options.drowningDamagePerSecond, 10);
    this.waterHeightAt = options.waterHeightAt;
    this.breath = this.capacity;
    this.current = this.describe('dry', null, false, 0);
  }

  reset(): void {
    this.breath = this.capacity;
    this.diveHeld = false;
    this.diveTime = 0;
    this.current = this.describe('dry', null, false, 0);
  }

  snapshot(): SwimmingSnapshot {
    return { ...this.current };
  }

  step(input: SwimmingInput): SwimmingStep {
    if (!Number.isFinite(input.dt) || input.dt <= 0) {
      return { ...this.current, displacement: [0, 0, 0], drowningDamage: 0, velocity: [0, 0, 0] };
    }
    const dt = Math.min(input.dt, MAX_STEP);
    const water = this.sampleWater(input);
    // No sea-level fallback. Unknown water, interiors and collision-supported shallows use land movement.
    if (water === null || this.shouldWalk(input, water)) {
      this.breath = Math.min(this.capacity, this.breath + dt * 2);
      this.diveHeld = input.dive;
      this.diveTime = 0;
      this.current = this.describe('dry', water, false, 0);

      return { ...this.current, displacement: [0, 0, 0], drowningDamage: 0, velocity: [0, 0, 0] };
    }
    const rawLength = Math.hypot(...input.move);
    const moving = Number.isFinite(rawLength) && rawLength > 0.001;
    const magnitude = moving ? Math.min(1, rawLength) : 0;
    const direction: readonly [number, number] = moving
      ? [input.move[0] / rawLength, input.move[1] / rawLength]
      : [0, 0];
    const state = this.selectState(input, water, dt, moving);
    const { pitch, velocity } = swimmingVelocity(input, state, water, dt, direction, magnitude);
    const underwater = state === 'underwater' || state === 'ascent' || state === 'dive';
    const submerged = input.position[2] + HEAD_OFFSET < water;
    // Native HandlePlayerBreath recovers at twice its depletion rate. Actual oxygen/damage
    // integrates only elapsed submerged time, including the fractional step when air runs out.
    const depletion = submerged ? (input.sprint && moving ? 2 : 1) : 0;
    const exhaustedSeconds = depletion ? Math.max(0, dt - this.breath / depletion) : 0;
    this.breath = depletion ? Math.max(0, this.breath - dt * depletion) : Math.min(this.capacity, this.breath + dt * 2);
    this.current = this.describe(
      state,
      water,
      submerged,
      state === 'dive' ? (-35 * Math.PI) / 180 : underwater ? pitch : 0,
    );
    if (state === 'underwater' && moving && input.sprint) this.current.clip = 'swim_under';

    return {
      ...this.current,
      displacement: [velocity[0] * dt, velocity[1] * dt, velocity[2] * dt],
      drowningDamage: exhaustedSeconds * this.damageRate,
      velocity,
    };
  }

  /** Release water controls/pose without refilling oxygen (freeze or seating). */
  suspend(): void {
    this.diveHeld = false;
    this.diveTime = 0;
    this.current = this.describe('dry', null, false, 0);
  }

  private describe(
    state: SwimmingState,
    waterHeight: null | number,
    submerged: boolean,
    pitch: number,
  ): SwimmingSnapshot {
    return {
      active: state !== 'dry',
      breathFraction: this.breath / this.capacity,
      breathSeconds: this.breath,
      clip: state === 'dry' ? null : CLIPS[state],
      pitch,
      state,
      submerged,
      waterHeight,
    };
  }

  private sampleWater(input: SwimmingInput): null | number {
    if (!input.enabled || input.interior !== 0 || ![...input.position, ...input.velocity].every(Number.isFinite))
      return null;
    const value = this.waterHeightAt(input.position[0], input.position[1]);

    return value !== null && Number.isFinite(value) ? value : null;
  }

  private selectState(input: SwimmingInput, water: number, dt: number, moving: boolean): Exclude<SwimmingState, 'dry'> {
    const wasUnder = ['ascent', 'dive', 'underwater'].includes(this.current.state);
    if (input.dive && !this.diveHeld && !wasUnder) this.diveTime = this.duration;
    this.diveHeld = input.dive;
    if (this.diveTime > 0 && !input.ascend) {
      this.diveTime = Math.max(0, this.diveTime - dt);

      return 'dive';
    }
    if (input.ascend && input.position[2] < water - IMMERSION.tread - 0.1) {
      this.diveTime = 0;

      return 'ascent';
    }
    if ((wasUnder && input.position[2] + HEAD_OFFSET < water) || input.position[2] < water - 2) return 'underwater';
    this.diveTime = 0;

    return moving ? (input.sprint ? 'sprint' : 'swim') : 'tread';
  }

  private shouldWalk(input: SwimmingInput, water: number): boolean {
    const shallow =
      input.grounded &&
      input.groundHeight !== null &&
      Number.isFinite(input.groundHeight) &&
      input.position[2] + HEAD_OFFSET >= water &&
      water - input.groundHeight <= SHALLOW_DEPTH;

    return shallow || (!this.current.active && input.position[2] > water + 0.15);
  }
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function positive(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function swimmingVelocity(
  input: SwimmingInput,
  state: Exclude<SwimmingState, 'dry'>,
  water: number,
  dt: number,
  direction: readonly [number, number],
  magnitude: number,
): { pitch: number; velocity: Vec3 } {
  const underwater = state === 'underwater' || state === 'ascent' || state === 'dive';
  const pitch = Number.isFinite(input.lookPitch) ? clamp(input.lookPitch!, (-Math.PI * 4) / 9, (Math.PI * 4) / 9) : 0;
  const speed =
    state === 'sprint'
      ? SWIMMING_NATIVE_MOTION.crawlSpeed
      : underwater
        ? SWIMMING_NATIVE_MOTION.underwaterSpeed * (input.sprint ? 1.5 : 1)
        : state === 'swim'
          ? SWIMMING_NATIVE_MOTION.breastSpeed
          : 0;
  const scale = underwater && state !== 'dive' ? Math.cos(pitch) : 1;
  const alpha = 1 - Math.exp(-6 * dt);
  const vx = input.velocity[0] + (direction[0] * magnitude * speed * scale - input.velocity[0]) * alpha;
  const vy = input.velocity[1] + (direction[1] * magnitude * speed * scale - input.velocity[1]) * alpha;
  let vz: number;
  switch (state) {
    case 'ascent':
      vz = Math.min(2.5, (water - IMMERSION.tread - input.position[2]) / dt);
      break;
    case 'dive':
      vz = -1.7;
      break;
    case 'underwater':
      vz = input.dive ? -1.7 : magnitude > 0 ? Math.sin(pitch) * speed * magnitude : 0.12;
      break;
    default:
      vz = clamp((water - IMMERSION[state] - input.position[2]) * 5, -2, 3);
  }

  return { pitch, velocity: [vx, vy, vz] };
}
