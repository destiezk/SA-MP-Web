import type { Vec3 } from '../interfaces/world-adapter.interface';

export type DriveBySide = 'left' | 'right';

export interface PassengerCombatCandidate {
  readonly direction: Readonly<Vec3>;
  /** Includes life, interior, controls, stream generation and local passenger-claim permission. */
  readonly enabled: boolean;
  readonly excludedTargetIds: readonly number[];
  readonly generation: number;
  readonly origin: null | Readonly<Vec3>;
  readonly phase: string;
  readonly role: 'driver' | 'passenger';
  readonly seat: number;
  readonly side: DriveBySide;
  readonly vehicleId: number;
  readonly weaponName: null | string;
}

export interface PassengerCombatContext {
  readonly direction: Readonly<Vec3>;
  readonly excludedTargetIds: readonly number[];
  readonly generation: number;
  readonly kind: 'passenger';
  /** Actual authored weapon/hand world frame, already converted to GTA Z-up. */
  readonly origin: Readonly<Vec3>;
  readonly seat: number;
  readonly side: DriveBySide;
  readonly vehicleId: number;
  readonly weaponName: string;
}

export type PassengerDriveByCandidate = Omit<PassengerCombatCandidate, 'direction' | 'excludedTargetIds' | 'origin'>;

export type WeaponCombatContext = PassengerCombatContext | { readonly kind: 'blocked' } | { readonly kind: 'on-foot' };

/** Moving poses and freshly allocated candidate objects do not re-arm held controls. */
export function combatContextKey(context: WeaponCombatContext): string {
  return context.kind === 'passenger'
    ? `passenger:${context.vehicleId}:${context.generation}:${context.seat}:${context.weaponName}`
    : context.kind;
}

/** CPed::RemoveWeaponWhenEnteringVehicle (0x5E6370): ordinary cars select the SMG slot.
 * Jetpack handgun exceptions and scripted AI task weapon overrides are outside this slice. */
export function isPassengerDriveByWeapon(weapon: number | string): boolean {
  return typeof weapon === 'number' ? [28, 29, 32].includes(weapon) : ['MICRO_UZI', 'MP5', 'TEC9'].includes(weapon);
}

/** Host supplies actual seat lifecycle and authored muzzle; this never infers a window opening. */
export function passengerCombatContext(candidate: PassengerCombatCandidate): WeaponCombatContext {
  const length = Math.hypot(...candidate.direction);
  if (
    !passengerDriveByEligible(candidate) ||
    candidate.weaponName === null ||
    candidate.origin === null ||
    !candidate.origin.every(Number.isFinite) ||
    !candidate.direction.every(Number.isFinite) ||
    !Number.isFinite(length) ||
    length === 0 ||
    !['left', 'right'].includes(candidate.side)
  )
    return { kind: 'blocked' };

  return {
    direction: candidate.direction.map((value) => value / length) as Vec3,
    excludedTargetIds: [...candidate.excludedTargetIds],
    generation: candidate.generation,
    kind: 'passenger',
    origin: [...candidate.origin],
    seat: candidate.seat,
    side: candidate.side,
    vehicleId: candidate.vehicleId,
    weaponName: candidate.weaponName,
  };
}

/** Visual/model readiness is independent of muzzle availability, avoiding an invisible-model deadlock. */
export function passengerDriveByEligible(candidate: PassengerDriveByCandidate): boolean {
  return (
    candidate.enabled &&
    driveBySeat(candidate) &&
    candidate.phase === 'seated' &&
    Number.isInteger(candidate.vehicleId) &&
    candidate.vehicleId >= 1 &&
    candidate.vehicleId < 2000 &&
    Number.isInteger(candidate.generation) &&
    candidate.generation >= 0 &&
    candidate.weaponName !== null &&
    isPassengerDriveByWeapon(candidate.weaponName) &&
    ['left', 'right'].includes(candidate.side)
  );
}

/** Passenger seats 1..63 or the driver's seat 0 (steering-driveby-2026-11-05 (historical report, removed) DEFECT-1). The context kind
 * stays 'passenger' for the driver too, so WeaponSystem needs no change; only the name is a misnomer. */
function driveBySeat(candidate: PassengerDriveByCandidate): boolean {
  if (!Number.isInteger(candidate.seat)) return false;

  return candidate.role === 'driver'
    ? candidate.seat === 0
    : candidate.role === 'passenger' && candidate.seat >= 1 && candidate.seat <= 63;
}
