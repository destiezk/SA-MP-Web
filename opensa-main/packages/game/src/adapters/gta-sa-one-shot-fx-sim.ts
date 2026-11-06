import type { FxEmitter, FxKeyframe } from '@opensa/renderware/parsers/text/fxp.parser';

import { sampleFxTrack } from '@opensa/renderware/parsers/text/fxp.parser';

/**
 * CPU simulation of ONE emitter prim of an `effects.fxp` system played once (explosions, camera flash).
 *
 * Why CPU and not the GPU-looped map-emitter shader (`build-particles.ts`): that path assumes a steady looping stream
 * (`age = fract(t/life + phase)`, no friction), which cannot show a burst. The authored explosion prims are bursts with
 * strong friction (`vel *= friction^(dt*50)`, gta-reversed `FxInfoFriction::GetValue`), so they are stepped here.
 * Budget: emission rates are keyed in SECONDS (`FxInfoEmRate::GetValue` samples at the raw system time), and the
 * explosion rate keys fall to 0 after 0.1 s (0.01 s for debris), so one explosion is only ~30..110 particles per prim.
 *
 * Per-step rules (all from gta-reversed `FxInfo*::GetValue`; `TIMEMODEPRT 1` = key time is the particle's age 0..1):
 *   vel += force(age) * dt;  vel *= friction(age)^(dt*50);  pos += vel * dt
 * Judgement seams (labelled, not recovered): the emission volume (sphere `emsize.radius` + box), the cone distribution
 * (uniform solid angle between `emangle.min/max` around `emdir`), `bias` = +-uniform spread, wind and sprite rotation
 * are not simulated, sprite size is the point diameter (same convention as the map emitters).
 */

/** Seconds between samples of the emission-rate integral. */
const EMISSION_STEP = 0.001;
/** Longest emission window honoured (a malformed key time must not allocate megabytes). */
const MAX_EMISSION_WINDOW = 10;
/** Largest integration sub-step (s). */
const MAX_SUBSTEP = 1 / 30;
/** Default cone half-angle (deg) when the prim has no EMANGLE info — same as the map emitters. */
const DEFAULT_ANGLE_MAX = 15;

export interface OneShotOptions {
  /** Emission window (s) for constant-rate prims; `FxSystem` does not carry the authored LENGTH. */
  length?: number;
  /** Per-layer particle cap; the emission is scaled down evenly beyond it (default 120). */
  maxParticles?: number;
}

export const DEFAULT_MAX_PARTICLES = 120;

/** One simulated prim: structure-of-arrays state + the per-particle render attributes the layer uploads. */
export class LayerSim {
  /** RGBA 0..1 per particle (alpha 0 while unborn/dead). */
  readonly colors: Float32Array;
  readonly count: number;
  /** Seconds until the last particle has died. */
  readonly lifetime: number;
  /** Positions relative to the system origin (GTA Z-up). */
  readonly positions: Float32Array;
  /** Sprite diameter per particle in world units (0 while unborn/dead). */
  readonly sizes: Float32Array;

  /** True once every particle has died (the layer can be disposed). */
  get finished(): boolean {
    return this.time >= this.lifetime;
  }
  private readonly emitter: FxEmitter;
  private readonly lives: Float32Array;
  private readonly sizeRandom: Float32Array;
  private readonly spawns: Float32Array;
  private time = 0;

  private readonly velocities: Float32Array;

  private constructor(emitter: FxEmitter, times: readonly number[], random: () => number) {
    this.emitter = emitter;
    this.count = times.length;
    this.positions = new Float32Array(this.count * 3);
    this.velocities = new Float32Array(this.count * 3);
    this.sizes = new Float32Array(this.count);
    this.colors = new Float32Array(this.count * 4);
    this.spawns = Float32Array.from(times);
    this.lives = new Float32Array(this.count);
    this.sizeRandom = new Float32Array(this.count);
    let lifetime = 0;
    for (let i = 0; i < this.count; i += 1) {
      lifetime = Math.max(lifetime, this.initParticle(i, times[i] ?? 0, random));
    }
    this.lifetime = lifetime;
  }

  /** Build the sim of one prim, or null when it emits nothing / is not drawable. */
  static create(emitter: FxEmitter, random: () => number, options: OneShotOptions = {}): LayerSim | null {
    const rate = emitter.tracks.get('emrate.rate');
    if (!isDrawableEmitter(emitter) || rate === undefined) {
      return null;
    }
    const times = emissionTimes(rate, options.length ?? 0.1, options.maxParticles ?? DEFAULT_MAX_PARTICLES);

    return times.length === 0 ? null : new LayerSim(emitter, times, random);
  }

  /** Advance by `dt` seconds and refresh `positions`/`sizes`/`colors`. */
  step(dt: number): void {
    const t0 = this.time;
    const t1 = t0 + Math.max(0, dt);
    this.time = t1;
    for (let i = 0; i < this.count; i += 1) {
      const spawn = this.spawns[i] ?? 0;
      const life = this.lives[i] ?? 1;
      const from = Math.max(t0, spawn);
      const to = Math.min(t1, spawn + life);
      if (to > from) {
        this.integrate(i, from, to, spawn, life);
      }
      this.render(i, spawn, life, t1);
    }
  }

  private colour(channel: string, age: number, fallback: number): number {
    const keys = this.emitter.tracks.get(`colour.${channel}`) ?? this.emitter.tracks.get(`colourbright.${channel}`);

    return keys !== undefined && keys.length > 0 ? sampleFxTrack(keys, age) : fallback;
  }

  private initParticle(index: number, spawn: number, random: () => number): number {
    const track = (name: string, fallback: number): number => this.value(name, spawn, fallback);
    const life = Math.max(0.1, track('emlife.life', 1) + (random() * 2 - 1) * track('emlife.bias', 0));
    const speed = Math.max(0, track('emspeed.speed', 1) + (random() * 2 - 1) * track('emspeed.bias', 0));
    const [dx, dy, dz] = unitVector(track('emdir.dirx', 0), track('emdir.diry', 0), track('emdir.dirz', 1));
    const angleMin = (track('emangle.min', 0) * Math.PI) / 180;
    const angleMax = (track('emangle.max', DEFAULT_ANGLE_MAX) * Math.PI) / 180;
    // Uniform solid angle between the two cone angles around the emission direction.
    const cosMin = Math.cos(angleMin);
    const cosMax = Math.cos(Math.max(angleMin, angleMax));
    const cosTheta = cosMax + (cosMin - cosMax) * random();
    const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
    const phi = random() * Math.PI * 2;
    const [ux, uy, uz] = perpendicular(dx, dy, dz);
    const vx = dy * uz - dz * uy;
    const vy = dz * ux - dx * uz;
    const vz = dx * uy - dy * ux;
    const cx = Math.cos(phi) * sinTheta;
    const sy = Math.sin(phi) * sinTheta;
    const o = index * 3;
    this.velocities[o] = (dx * cosTheta + ux * cx + vx * sy) * speed;
    this.velocities[o + 1] = (dy * cosTheta + uy * cx + vy * sy) * speed;
    this.velocities[o + 2] = (dz * cosTheta + uz * cx + vz * sy) * speed;
    // Emission volume: a ball of `emsize.radius` plus the min/max box.
    const radius = track('emsize.radius', 0) * Math.cbrt(random());
    const ballZ = random() * 2 - 1;
    const ballR = Math.sqrt(Math.max(0, 1 - ballZ * ballZ));
    const ballPhi = random() * Math.PI * 2;
    const box = (axis: string): number => {
      const lo = track(`emsize.sizemin${axis}`, 0);
      const hi = track(`emsize.sizemax${axis}`, 0);

      return lo + (hi - lo) * random();
    };
    this.positions[o] = Math.cos(ballPhi) * ballR * radius + box('x');
    this.positions[o + 1] = Math.sin(ballPhi) * ballR * radius + box('y');
    this.positions[o + 2] = ballZ * radius + box('z');
    this.lives[index] = life;
    this.spawns[index] = spawn;
    this.sizeRandom[index] = random() * 2 - 1;

    return spawn + life;
  }

  private integrate(index: number, from: number, to: number, spawn: number, life: number): void {
    const o = index * 3;
    const substeps = Math.max(1, Math.ceil((to - from) / MAX_SUBSTEP));
    const h = (to - from) / substeps;
    for (let k = 0; k < substeps; k += 1) {
      const age = (from + (k + 0.5) * h - spawn) / life;
      const friction = this.value('friction.friction', age, 1) ** (h * 50);
      let vx = (this.velocities[o] ?? 0) + this.value('force.forcex', age, 0) * h;
      let vy = (this.velocities[o + 1] ?? 0) + this.value('force.forcey', age, 0) * h;
      let vz = (this.velocities[o + 2] ?? 0) + this.value('force.forcez', age, 0) * h;
      vx *= friction;
      vy *= friction;
      vz *= friction;
      this.velocities[o] = vx;
      this.velocities[o + 1] = vy;
      this.velocities[o + 2] = vz;
      this.positions[o] = (this.positions[o] ?? 0) + vx * h;
      this.positions[o + 1] = (this.positions[o + 1] ?? 0) + vy * h;
      this.positions[o + 2] = (this.positions[o + 2] ?? 0) + vz * h;
    }
  }

  private render(index: number, spawn: number, life: number, now: number): void {
    const c = index * 4;
    if (now < spawn || now > spawn + life) {
      this.sizes[index] = 0;
      this.colors[c + 3] = 0;

      return;
    }
    const age = Math.min(1, Math.max(0, (now - spawn) / life));
    const base =
      this.value('size.sizex', age, 0.5) + (this.sizeRandom[index] ?? 0) * this.value('size.sizexbias', age, 0);
    this.sizes[index] = Math.max(0.02, base);
    this.colors[c] = this.colour('red', age, 255) / 255;
    this.colors[c + 1] = this.colour('green', age, 255) / 255;
    this.colors[c + 2] = this.colour('blue', age, 255) / 255;
    this.colors[c + 3] = Math.min(1, Math.max(0, this.colour('alpha', age, 255) / 255));
  }

  private value(name: string, t: number, fallback: number): number {
    const keys = this.emitter.tracks.get(name);

    return keys !== undefined && keys.length > 0 ? sampleFxTrack(keys, t) : fallback;
  }
}

/**
 * Spawn times (s) of one prim: the rate track integrated over the window, one particle per accumulated unit.
 * When the integral exceeds `maxParticles` the rate is scaled down so exactly the cap spawns (shape preserved).
 */
export function emissionTimes(rate: readonly FxKeyframe[], length: number, maxParticles: number): number[] {
  const window = emissionWindow(rate, length);
  const steps = Math.ceil(window / EMISSION_STEP);
  let total = 0;
  for (let i = 0; i < steps; i += 1) {
    total += Math.max(0, sampleFxTrack(rate, (i + 0.5) * EMISSION_STEP)) * EMISSION_STEP;
  }
  const scale = total > maxParticles ? maxParticles / total : 1;
  const times: number[] = [];
  let accumulated = 0;
  for (let i = 0; i < steps; i += 1) {
    const t = (i + 0.5) * EMISSION_STEP;
    accumulated += Math.max(0, sampleFxTrack(rate, t)) * EMISSION_STEP * scale;
    while (accumulated >= 1 && times.length < maxParticles) {
      times.push(t);
      accumulated -= 1;
    }
  }

  return times;
}

/** Seconds the rate track keeps emitting: the last key time, or `length` for a constant (single-key) rate. */
export function emissionWindow(rate: readonly FxKeyframe[], length: number): number {
  const last = rate[rate.length - 1];
  const window = rate.length > 1 && last !== undefined ? last.time : length;

  return Math.min(Math.max(window, 0), MAX_EMISSION_WINDOW);
}

/** Heat-haze prims are screen distortion — not drawable as sprites. */
export function isDrawableEmitter(emitter: FxEmitter): boolean {
  return !emitter.name.toLowerCase().includes('heathaze') && (emitter.tracks.get('emrate.rate')?.length ?? 0) > 0;
}

/** Any unit vector perpendicular to the unit vector (x, y, z). */
function perpendicular(x: number, y: number, z: number): [number, number, number] {
  const [px, py, pz] = Math.abs(z) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const cx = y * pz - z * py;
  const cy = z * px - x * pz;
  const cz = x * py - y * px;

  return unitVector(cx, cy, cz);
}

/** A unit vector along (x, y, z); +Z when the input is (near) zero. */
function unitVector(x: number, y: number, z: number): [number, number, number] {
  const length = Math.hypot(x, y, z);

  return length < 1e-6 ? [0, 0, 1] : [x / length, y / length, z / length];
}
