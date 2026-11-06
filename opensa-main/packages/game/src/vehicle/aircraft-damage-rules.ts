import type { DecodedVehicleDamageStatus } from '../plugins/mp/vehicle-damage-status';

/**
 * Aircraft damage presentation rules (docs/planes-2026-11-05, Wave 3). Evidence legend as in the planes dossier:
 * **exe** = the user's gta_sa.exe (SHA-256 a559aa77...cbd26, bytes read with `python3 -I`, never executed),
 * **reversed** = gta-reversed-master, **[JUDGEMENT]** = a labelled seam.
 *
 * What the client has for an aircraft's damage (no new wire): the vehicle health (RPC 164 seed, 147, the 200 stream's
 * Health) and the RPC 106 status. The plane DFFs carry NO `_dam` atomics (only `door_lf_ok`/`door_rf_ok`), so there
 * is no mesh to swap for wings/ailerons/elevators/rudder; the native plane damage presentation is the engine
 * smoke -> fire sequence of `CAutomobile::ProcessCarOnFireAndExplode` (0x6A7090, reversed Automobile.cpp:4857):
 *
 *   health < 250 && status != WRECKED && !drowning, for a PLANE or HELI:
 *     - every 2nd native frame a `SmokeHuge` particle at the vehicle position +-2 m (XY) with a random velocity
 *       (+-1.5 XY, 0..1 Z); RC aircraft use +-0.7 m and a smaller velocity;
 *     - `m_fBurnTimer` accumulates the frame time; past 2500 ms (STATUS_PLAYER / REMOTE_CONTROLLED) a `fire_large`
 *       system is created at DUMMY_ENGINE; past 5000 ms `BlowUpCar`;
 *     - otherwise (health back >= 250, wrecked, drowning) the burn timer resets and the fire is killed.
 *   `CVehicle::AddDamagedVehicleParticles` (0x6D2A80, the 250..650 overheat smoke of cars) returns at once for planes.
 *
 * The explosion at 5000 ms is NOT performed here: whether the wreck blows up is decided by the server's vehicle
 * death / explosion traffic, so the stage saturates at 'fire'.
 */

/** Smoke / fire begin strictly below this health (reversed Automobile.cpp:4892). */
export const AIRCRAFT_SMOKE_HEALTH = 250;
/** `m_fBurnTimer` past this creates `fire_large` (reversed Automobile.cpp:4947). */
export const AIRCRAFT_FIRE_BURN_MS = 2500;
/** `m_fBurnTimer` past this is the native `BlowUpCar` moment (reversed Automobile.cpp:4934); informational only. */
export const AIRCRAFT_BLOWUP_BURN_MS = 5000;
/** The smoke particle is added when the frame counter is even: one per 2 native frames = 25 per second. */
export const AIRCRAFT_SMOKE_PER_SECOND = 25;

const RC_AIRCRAFT: ReadonlySet<string> = new Set(['rcbaron', 'rcgoblin', 'rcraider']);

/** Every `CPlane` model of vehicles.ide (type `plane`), lower-case. */
const PLANE_MODELS: ReadonlySet<string> = new Set([
  'androm',
  'at400',
  'beagle',
  'cropdust',
  'dodo',
  'hydra',
  'nevada',
  'rcbaron',
  'rustler',
  'shamal',
  'skimmer',
  'stunt',
  'vortex',
]);

export interface AircraftDamageContext {
  /** `bIsDrowning`: a submerged aircraft neither smokes nor burns. */
  drowning?: boolean;
}

export type AircraftDamageStage = 'fire' | 'ok' | 'smoke' | 'wrecked';

export interface SmokeSpawn {
  /** Offset from the aircraft position (GTA Z-up, metres). */
  offset: readonly [number, number, number];
  /** Initial velocity (m/s, as passed to `AddParticle`). */
  velocity: readonly [number, number, number];
}

/**
 * The damage stage a health value stands for before the burn timer is considered. Non-finite health is treated as
 * pristine (a missing field must never ignite an aircraft); health 0 is the wreck (the explosion's business).
 */
export function aircraftDamageStageOf(health: number, context: AircraftDamageContext = {}): AircraftDamageStage {
  if (!Number.isFinite(health)) return 'ok';
  if (health <= 0) return 'wrecked';
  if (context.drowning === true || health >= AIRCRAFT_SMOKE_HEALTH) return 'ok';

  return 'smoke';
}

/** True for a `CPlane` model (its tyres cannot burst, see {@link withoutPlaneTyreDamage}). */
export function isPlaneModel(model: string): boolean {
  return PLANE_MODELS.has(model.toLowerCase());
}

export function isRcAircraft(model: string): boolean {
  return RC_AIRCRAFT.has(model.toLowerCase());
}

/**
 * How many smoke particles one frame of `dtSeconds` adds: 25 per second, carried in a fractional accumulator so the
 * rate holds for any frame time. Returns the whole count and the new remainder.
 */
export function smokeEmission(accumulator: number, dtSeconds: number): { count: number; remainder: number } {
  const dt = Number.isFinite(dtSeconds) ? Math.max(0, dtSeconds) : 0;
  const total = accumulator + dt * AIRCRAFT_SMOKE_PER_SECOND;
  const count = Math.floor(total);

  return { count, remainder: total - count };
}

/**
 * One native smoke particle: position `GetPosition() + Random(-s..s, -s..s, 0)`, velocity
 * `Random(-v..v, -v..v, 0..vz)` with s = 2 / v = 1.5 / vz = 1 (RC aircraft 0.7 / 0.5 / 0.4). `random` is a [0, 1)
 * source (injectable).
 */
export function smokeSpawnOf(rc: boolean, random: () => number): SmokeSpawn {
  const spread = rc ? 0.7 : 2;
  const speed = rc ? 0.5 : 1.5;
  const lift = rc ? 0.4 : 1;
  const signed = (limit: number): number => (random() * 2 - 1) * limit;

  return {
    offset: [signed(spread), signed(spread), 0],
    velocity: [signed(speed), signed(speed), random() * lift],
  };
}

/** The stage once the burn timer is applied: smoke becomes fire after {@link AIRCRAFT_FIRE_BURN_MS}. */
export function stageWithBurn(stage: AircraftDamageStage, burnMs: number): AircraftDamageStage {
  return stage === 'smoke' && burnMs > AIRCRAFT_FIRE_BURN_MS ? 'fire' : stage;
}

/** `m_fBurnTimer`: accumulates while smoking/burning, resets to 0 otherwise (reversed Automobile.cpp:4968). */
export function stepBurnTimer(timerMs: number, dtMs: number, stage: AircraftDamageStage): number {
  if (stage !== 'smoke' && stage !== 'fire') return 0;
  const step = Number.isFinite(dtMs) ? Math.max(0, dtMs) : 0;

  return timerMs + step;
}

/**
 * `CPlane::BurstTyre` (exe 0x6C9150, the 5 bytes `32 C0 C2 08 00` = `xor al,al; ret 8`, SHA-256
 * 8cad4061f7462df3586af0942fd0de860c94376587768a065839209dcaf67fd5) always refuses: a plane's tyre never bursts. An RPC 106 tyre nibble for a plane (the gear-up `WHEEL_STATUS_MISSING` states
 * are not a burst, and a script may set the bits at will) must therefore not squash its wheels. Other fields are kept.
 */
export function withoutPlaneTyreDamage(decoded: DecodedVehicleDamageStatus, model: string): DecodedVehicleDamageStatus {
  if (!isPlaneModel(model)) return decoded;
  const anyBurst = Object.values(decoded.burstTyres).some(Boolean);
  if (!anyBurst) return decoded;

  return {
    ...decoded,
    burstTyres: { frontLeft: false, frontRight: false, rearLeft: false, rearRight: false },
  };
}
