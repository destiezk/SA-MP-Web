import type { VehicleDamageState } from '../plugins/mp/vehicle-damage-status';

/** Uniform [0, 1) random source standing in for `CGeneral::GetRandomNumber` (injectable for tests). */
export type RandomGate = () => number;

/** How a damageable part behaves under local crash damage (the native component groups). */
export type VehiclePartClass = 'door' | 'other' | 'panel';

/**
 * Doors: the six vanilla `CDamageManager` doors (`GetCarNodeIndexFromDoor` 0x6C26F0) —
 * bonnet, boot and the four side doors, named after the `buildVehicle` door atomics
 * (`door_{lf|rf|lr|rr}_ok`). The rear pairs are not addressable on the wire but crash locally.
 */
const DOOR_PART_NAMES: ReadonlySet<string> = new Set(['bonnet', 'boot', 'door_lf', 'door_lr', 'door_rf', 'door_rr']);

/**
 * Panels: the seven vanilla `ePanels` (`GetCarNodeIndexFromPanel` 0x6C26A0) — four wings,
 * windscreen, both bumpers — named after the `buildVehicle` `_ok`/`_dam` atomic pairs.
 */
const PANEL_PART_NAMES: ReadonlySet<string> = new Set([
  'bump_front',
  'bump_rear',
  'windscreen',
  'wing_lf',
  'wing_lr',
  'wing_rf',
  'wing_rr',
]);

/** The outcome of one qualifying collision's damage step on a part. */
export interface PartDamageProgress {
  /** Whether the part's damage state moved (the native `ApplyDamage`/`Progress*Damage` boolean). */
  changed: boolean;
  /** True exactly when the part reached its detached state (door `missing`, panel `openedDamaged`). */
  detached: boolean;
  /** The part's state after the step (`state` itself when `changed` is false). */
  state: VehicleDamageState;
}

/** Which native component group a part name belongs to (`GetComponentGroup` 0x6C2040 on the part vocabulary). */
export function vehiclePartClassOf(name: string): VehiclePartClass {
  if (DOOR_PART_NAMES.has(name)) return 'door';
  if (PANEL_PART_NAMES.has(name)) return 'panel';

  return 'other';
}

/** `CGeneral::GetRandomNumberInRange(0, 8)` passes iff it rolls 0 — a 1-in-8 gate (General.h range is [min, max)). */
const ONE_IN_EIGHT = 1 / 8;
/** The windscreen's stage-2 gate is `GetRandomNumberInRange(0, 2)` → 1-in-2. */
const ONE_IN_TWO = 1 / 2;

const unchanged = (state: VehicleDamageState): PartDamageProgress => ({ changed: false, detached: false, state });

/**
 * One qualifying collision on a door, the vanilla `CDamageManager::ProgressDoorDamage`
 * (0x6C2320): ok/opened → damaged, damaged → openedDamaged, openedDamaged → a 1-in-8
 * chance per hit to fall off (`DAMSTATE_NOTPRESENT` — `SetDoorDamage` 0x6B1600 spawns the
 * component and hides the node). Terminal states stay terminal. The native first step also
 * swings the door open (`pAuto->GetDoor(door).Open(0.0f)`); the swing is the separately
 * documented undrawn slice (samp-web/docs/HISTORY.md#local-twin-damage-2026-10-31).
 */
export function progressDoorDamage(state: VehicleDamageState, random: RandomGate): PartDamageProgress {
  switch (state) {
    case 'damaged':
      return { changed: true, detached: false, state: 'openedDamaged' };
    case 'ok':
    case 'opened':
      return { changed: true, detached: false, state: 'damaged' };
    case 'openedDamaged':
      return random() < ONE_IN_EIGHT ? { changed: true, detached: true, state: 'missing' } : unchanged(state);
    default:
      return unchanged(state);
  }
}

/**
 * One qualifying collision on a panel, the vanilla `CDamageManager::ProgressPanelDamage`
 * (0x6C23C0): ok/opened → damaged, then a chance gate per hit to `DAMSTATE_OPENED_DAMAGED`,
 * which for panels IS the detached state (`SetPanelDamage` 0x6B1480 spawns the component and
 * hides the node — panels never get a not-present state of their own). The windscreen's gate
 * is 1-in-2, every other panel 1-in-8.
 */
export function progressPanelDamage(
  state: VehicleDamageState,
  isWindscreen: boolean,
  random: RandomGate,
): PartDamageProgress {
  switch (state) {
    case 'damaged':
      return random() < (isWindscreen ? ONE_IN_TWO : ONE_IN_EIGHT)
        ? { changed: true, detached: true, state: 'openedDamaged' }
        : unchanged(state);
    case 'ok':
    case 'opened':
      // A panel's bare `opened` is not producible natively; the vanilla default branch advances
      // it (+1) exactly like `ok`.
      return { changed: true, detached: false, state: 'damaged' };
    default:
      return unchanged(state);
  }
}
