/**
 * Native aircraft presentation rules (samp-web/docs/NATIVE_EVIDENCE.md#aircraft-quads-2026-10-30): rotor/propeller spin, landing-gear
 * folding and the Hydra nozzle. Time is expressed in native frames (1/50 s). Every constant below is read from
 * gta_sa.exe (CHeli::ProcessFlyingCarStuff 0x6C4E60, CHeli::PreRender 0x6C5420, CPlane::ProcessFlyingCarStuff
 * 0x6CB7C0, CPlane::PreRender 0x6C94A0, CPlane::ProcessControlInputs 0x6CADD0); see the evidence folder.
 */

export const FRAMES_PER_SECOND = 50;

const TWO_PI = Math.PI * 2;

/** `m_fHeliRotorSpeed` ceiling for the spin-up (exe 0x8717AC). */
const HELI_ROTOR_FULL = 0.22;
/** Spin-up per native frame (0x858CDC) / RC helicopters (0x859CD8) and spin-down per frame (0x8717B0). */
const HELI_ROTOR_SPINUP = 0.001;
const HELI_ROTOR_SPINUP_RC = 0.003;
const HELI_ROTOR_SPINDOWN = 0.00055;
/** Main rotor speed multiplier of the Sparrow/Seasparrow/Maverick/Coast Maverick/Police Maverick (0x8D33A0). */
const HELI_MAIN_FAST = 1.66;
const HELI_MAIN_FAST_MODELS: ReadonlySet<string> = new Set(['maverick', 'polmav', 'seaspar', 'sparrow', 'vcnmav']);
/** Tail rotor multipliers (0x858F54, Leviathan doubles). */
const HELI_TAIL = 2.3;
const HELI_TAIL_LEVIATHAN = 2;
const RC_HELI_MODELS: ReadonlySet<string> = new Set(['rcgoblin', 'rcraider']);

/** CPlane propeller speeds (0x8D33CC-0x8D33D8) and the native ROC factor. */
const PROP_MIN = 0.05;
const PROP_STD = 0.18;
const PROP_MAX = 0.34;
const PROP_ROC = 0.01;
const PROP_DECAY_HIGH = 0.003;
const PROP_DECAY_LOW = 0.001;

/** `m_LandingGearAngle` moves 0.02 per native frame (0x871904). */
const GEAR_RATE = 0.02;

/** Hydra nozzle word limit (HARRIER_NOZZLE_ROTATE_LIMIT, 0x8D33C4) mapped to 90 degrees. */
const NOZZLE_LIMIT = 5000;

export type HeliRotorAngles = { main: number; tail: number };
export type GearPoseEntry = { angle: number; axis: 'x' | 'y'; node: string };

export function isRcHeli(model: string): boolean {
  return RC_HELI_MODELS.has(model);
}

/** One native-frame-scaled step of `m_fHeliRotorSpeed`; a driverless helicopter spins down to a stop. */
export function heliRotorSpeedStep(speed: number, dtFrames: number, spinning: boolean, rc: boolean): number {
  if (spinning) {
    return speed < HELI_ROTOR_FULL ? speed + (rc ? HELI_ROTOR_SPINUP_RC : HELI_ROTOR_SPINUP) * dtFrames : speed;
  }

  return Math.max(0, speed - HELI_ROTOR_SPINDOWN * dtFrames);
}

/** CHeli::PreRender: main -= dt*speed*K, tail -= dt*speed*2.3, both folded into (-2pi, 0]. */
export function heliRotorAngleStep(
  angles: Readonly<HeliRotorAngles>,
  dtFrames: number,
  speed: number,
  model: string,
): HeliRotorAngles {
  const mainScale = HELI_MAIN_FAST_MODELS.has(model) ? HELI_MAIN_FAST : 1;
  const tailScale = model === 'leviathn' ? HELI_TAIL_LEVIATHAN : HELI_TAIL;

  return {
    main: wrapNegative(angles.main - dtFrames * speed * mainScale),
    tail: wrapNegative(angles.tail - dtFrames * speed * tailScale),
  };
}

/** Throttle (-1 full brake .. 1 full throttle) to the propeller speed target (CPlane::ProcessFlyingCarStuff 0x6CC1A6). */
export function propSpeedTarget(throttle: number): number {
  const t = Math.max(-1, Math.min(1, throttle));

  return t > 0 ? PROP_STD + t * (PROP_MAX - PROP_STD) : PROP_STD + t * (PROP_STD - PROP_MIN);
}

/** Driven: close `ROC` of the gap per frame; driverless: decay 0.003/frame above idle, 0.001/frame below. */
export function propSpeedStep(speed: number, dtFrames: number, driven: boolean, throttle: number): number {
  if (driven) return speed + (propSpeedTarget(throttle) - speed) * dtFrames * PROP_ROC;
  if (speed <= PROP_DECAY_LOW * dtFrames) return 0;

  return speed - (speed > PROP_STD ? PROP_DECAY_HIGH : PROP_DECAY_LOW) * dtFrames;
}

/** CPlane::PreRender: the accumulated prop angle `[+0x9C8] += dt*propSpeed`, folded into [0, 2pi]. */
export function propAngleStep(angle: number, dtFrames: number, propSpeed: number): number {
  const next = angle + dtFrames * propSpeed;

  return next > TWO_PI ? next % TWO_PI : next;
}

/** Observer-side `|m_LandingGearAngle|`: 0 = extended, 1 = fully folded; native travel is 0.02 per frame. */
export function gearRetractionStep(retraction: number, dtFrames: number, retracted: boolean): number {
  const delta = GEAR_RATE * dtFrames;

  return retracted ? Math.min(1, retraction + delta) : Math.max(0, retraction - delta);
}

/** Per-model gear folding of CPlane::PreRender (jump table 0x6CAAE0): the nodes rotated by `|gear| * angle`. */
export function gearPose(model: string, retraction: number): GearPoseEntry[] {
  const fold = (node: string, axis: 'x' | 'y', angle: number): GearPoseEntry => ({
    angle: angle * retraction,
    axis,
    node,
  });
  const DEG85 = 1.4835299;
  const DEG130 = 2.268928;
  switch (model) {
    case 'rustler':
      return [fold('gear_l', 'y', -DEG85), fold('gear_r', 'y', DEG85)];
    case 'shamal':
    case 'at400':
      return [fold('gear_l', 'y', -DEG85), fold('gear_r', 'y', DEG85), fold('misc_a', 'x', DEG130)];
    case 'hydra':
      return [
        fold('gear_l', 'x', -Math.PI / 2),
        fold('gear_r', 'x', -Math.PI / 2),
        fold('misc_a', 'x', -1.3962634),
        fold('misc_b', 'x', DEG130),
      ];
    case 'nevada':
      return [fold('gear_l', 'x', 1.308997), fold('gear_r', 'x', 1.308997)];
    case 'androm':
      return [fold('gear_l', 'x', DEG130), fold('gear_r', 'x', DEG130), fold('misc_a', 'x', -DEG130)];
    default:
      return [];
  }
}

/** The 200 `HydraThrustAngle` u32 carries the nozzle word in its low half; 0..5000 maps to 0..90 degrees. */
export function hydraNozzleAngle(wire: number): number {
  const word = Math.min(NOZZLE_LIMIT, wire & 0xffff);

  return (word * (Math.PI / 2)) / NOZZLE_LIMIT;
}

function wrapNegative(angle: number): number {
  const wrapped = angle % TWO_PI;

  return wrapped === 0 ? 0 : wrapped > 0 ? wrapped - TWO_PI : wrapped;
}
