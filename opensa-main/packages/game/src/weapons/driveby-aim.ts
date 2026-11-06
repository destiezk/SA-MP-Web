import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { WeaponCombatContext } from './passenger-combat';

export interface DriveByAim {
  /** Unit direction the ray is spread around (== packet 203 camFront); null without an authored muzzle. */
  readonly direction: null | Vec3;
  readonly source: DriveByAimSource;
}

export interface DriveByAimInput {
  /** Hold of the aim button (WeaponSystem.controlIntent().aim). */
  readonly aiming: boolean;
  /** Authored fixed-side barrel direction (GTA Z-up), null while the muzzle is unavailable. */
  readonly fixed: null | Readonly<Vec3>;
  /** Config flag; false keeps the fixed-side barrel exactly. */
  readonly freeAim: boolean;
  /** Camera look direction already converted to GTA Z-up. */
  readonly look: Readonly<Vec3>;
  readonly maxAngleRad?: number;
}

export type DriveByAimSource = 'authored-fixed' | 'camera-free' | 'none';

export interface OccupantCombatInput {
  readonly aim: DriveByAim;
  readonly context: WeaponCombatContext;
  readonly eligible: boolean;
  readonly fixedDirection: null | Readonly<Vec3>;
  readonly identity: null | string;
  readonly intent: Readonly<{ aim: boolean; fire: boolean }>;
  readonly role: 'driver' | 'passenger' | null;
}

export interface OccupantCombatSnapshot {
  readonly context: {
    readonly aimSource: DriveByAimSource;
    readonly direction: null | Vec3;
    readonly fixedDirection: null | Vec3;
    readonly generation: null | number;
    readonly kind: 'blocked' | 'driveby' | 'on-foot';
    readonly origin: null | Vec3;
    readonly role: 'driver' | 'passenger' | null;
    readonly seat: null | number;
    readonly vehicleId: null | number;
    readonly weaponName: null | string;
  };
  readonly eligible: boolean;
  readonly identity: null | string;
  readonly intent: { aim: boolean; fire: boolean };
  readonly role: 'driver' | 'passenger' | null;
}

/** [JUDGEMENT] The window arc is not evidenced by the authored GangDriveby clips; this is a conservative cone about the
 * authored fixed-side barrel (steering-driveby-2026-11-05 (historical report, removed) DEFECT-2). */
export const DRIVE_BY_FREE_AIM_MAX_ANGLE_RAD = (75 * Math.PI) / 180;

/** Rotate a unit direction toward `axis` until it lies inside the cone; the result is always a unit vector. */
export function clampToCone(direction: Readonly<Vec3>, axis: Readonly<Vec3>, maxAngleRad: number): Vec3 {
  const cos = Math.max(-1, Math.min(1, dot(direction, axis)));
  if (Math.acos(cos) <= maxAngleRad) return [...direction];
  const side: Vec3 = [direction[0] - axis[0] * cos, direction[1] - axis[1] * cos, direction[2] - axis[2] * cos];
  const length = Math.hypot(...side);
  if (length < 1e-9) return [...axis]; // opposite the axis: no unique rotation plane
  const [c, s] = [Math.cos(maxAngleRad), Math.sin(maxAngleRad)];

  return [0, 1, 2].map((i) => axis[i] * c + (side[i] / length) * s) as Vec3;
}

/** Camera-free aim only while the aim button is held and the flag is on; otherwise the fixed-side barrel. */
export function driveByAim(input: DriveByAimInput): DriveByAim {
  const fixed = unit(input.fixed);
  const idle = input.aiming ? 'authored-fixed' : 'none';
  if (fixed === null) return { direction: null, source: idle };
  const look = unit(input.look);
  if (!input.freeAim || !input.aiming || look === null) return { direction: fixed, source: idle };

  return {
    direction: clampToCone(look, fixed, input.maxAngleRad ?? DRIVE_BY_FREE_AIM_MAX_ANGLE_RAD),
    source: 'camera-free',
  };
}

/** `window.__opensaCombat.snapshot().occupantCombat`: the diagnostic the steering gate reads (patch.md). */
export function occupantCombatSnapshot(input: OccupantCombatInput): OccupantCombatSnapshot {
  const context = input.context;
  const driveBy = context.kind === 'passenger' ? context : null;

  return {
    context: {
      aimSource: input.aim.source,
      direction: driveBy === null ? null : [...driveBy.direction],
      fixedDirection: input.fixedDirection === null ? null : [...input.fixedDirection],
      generation: driveBy?.generation ?? null,
      kind: context.kind === 'passenger' ? 'driveby' : context.kind,
      origin: driveBy === null ? null : [...driveBy.origin],
      role: driveBy === null ? null : input.role,
      seat: driveBy?.seat ?? null,
      vehicleId: driveBy?.vehicleId ?? null,
      weaponName: driveBy?.weaponName ?? null,
    },
    eligible: input.eligible,
    identity: input.identity,
    intent: { ...input.intent },
    role: input.role,
  };
}

function dot(a: Readonly<Vec3>, b: Readonly<Vec3>): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function unit(value: null | Readonly<Vec3>): null | Vec3 {
  if (value === null || !value.every(Number.isFinite)) return null;
  const length = Math.hypot(...value);

  return length > 1e-9 ? [value[0] / length, value[1] / length, value[2] / length] : null;
}
