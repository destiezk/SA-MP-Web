/** Opacity 0..1 per label for one step. */
export interface PlaceNameAlphas {
  vehicle: number;
  zone: number;
}

export interface PlaceNameChannel {
  /** Fade timer, 0..1000 ms (the native `m_*FadeTimer`). */
  fadeMs: number;
  /** The name last triggered (native `m_p*LastName`): a different name starts a label. */
  last: null | string;
  /** The text being drawn (native `m_*ToPrint`). */
  printed: string;
  state: PlaceNameState;
  /** Time since the label was triggered (native `m_*NameTimer`). */
  timerMs: number;
}

export interface PlaceNames {
  vehicle: PlaceNameChannel;
  /** The accepted zone name (native `m_pZoneName`), null before one is accepted / in no zone. */
  zone: PlaceNameChannel & { name: null | string };
}

export interface PlaceNamesInput {
  /** The player is in a plane or helicopter: the area name is not drawn (its state does not advance). */
  aircraft: boolean;
  /** Milliseconds since the previous step. */
  dtMs: number;
  /** A bottom-right or white middle big message is on screen: the area name fades out. */
  messageUp: boolean;
  /** The local player's vehicle name, or null on foot. */
  vehicle: null | string;
  /** The district name at the player, '' when in no zone. */
  zone: string;
}

/**
 * The native area-name and vehicle-name fade machines, ported from gta-reversed `CHud::DrawAreaName`
 * (Hud.cpp:421-545) and `CHud::DrawVehicleName` (Hud.cpp:1250-1346). Both are the same five-state timeline:
 * fade in over 1 s, hold until 3 s have passed since the name was triggered, fade out over 1 s; a name that
 * changes while one is up switches (fade the old one out, then fade the new one in).
 *
 * - The zone name is only accepted while the zone label is idle (`CHud::SetZoneName`, Hud.cpp:303-315), so a zone
 *   change during the label is shown after it ends, if the new zone differs from the one last printed.
 * - Starting one label fades the other out (Hud.cpp:434-438, 1264-1268).
 * - The zone label is not drawn at all (its state frozen) while the player is in a plane or helicopter
 *   (`CHud::DrawAfterFade`, Hud.cpp:399-405) and fades out while a bottom-right or white middle big message
 *   is up (Hud.cpp:519-522).
 *
 * Judgement: the per-step time is the caller's wall-clock delta, capped at {@link MAX_STEP_MS} (the native
 * timestep is clamped by CTimer too); the camera-fade conditions in the zone branches are not modelled.
 */
export type PlaceNameState = 'fade-in' | 'fade-out' | 'hidden' | 'show' | 'switch';

/** A longer gap (a sleeping tab) counts as this much, like CTimer's clamped timestep. */
export const MAX_STEP_MS = 100;
const HOLD_MS = 3000;
const FADE_MS = 1000;

export function createPlaceNames(): PlaceNames {
  return { vehicle: channel(), zone: { ...channel(), name: null } };
}

/** Whether another step can change anything: a label is up, or an input is waiting to start one. */
export function placeNamesActive(
  names: PlaceNames,
  input: Pick<PlaceNamesInput, 'aircraft' | 'vehicle' | 'zone'>,
): boolean {
  const vehicleWaiting = input.vehicle !== names.vehicle.last;
  const zoneWaiting =
    !input.aircraft && names.zone.state === 'hidden' && input.zone !== '' && input.zone !== names.zone.last;

  return names.vehicle.state !== 'hidden' || names.zone.state !== 'hidden' || vehicleWaiting || zoneWaiting;
}

/** One native frame: vehicle label first (CHud::Draw), then the area label (CHud::DrawAfterFade). */
export function stepPlaceNames(names: PlaceNames, input: PlaceNamesInput): PlaceNameAlphas {
  const dt = Number.isFinite(input.dtMs) ? Math.min(Math.max(input.dtMs, 0), MAX_STEP_MS) : 0;
  if (names.zone.state === 'hidden') {
    names.zone.name = input.zone === '' ? null : input.zone; // CHud::SetZoneName only while idle
  }
  const vehicle = stepVehicle(names, input.vehicle, dt);
  const zone = input.aircraft ? 0 : stepZone(names, input.messageUp, dt);

  return { vehicle: vehicle / 255, zone: zone / 255 };
}

/**
 * The shared state switch of both labels; returns the 0..255 alpha. The vehicle label keeps its fade timer
 * through `show`, the zone label pins it to 1000 there (Hud.cpp:462-463 vs 1288-1293).
 */
function advance(label: PlaceNameChannel, dt: number, isVehicle: boolean): number {
  switch (label.state) {
    case 'fade-in':
      label.fadeMs += dt;
      if (label.fadeMs > FADE_MS) {
        label.fadeMs = FADE_MS;
        label.state = 'show';
      }

      return (label.fadeMs / FADE_MS) * 255;
    case 'fade-out':
      label.fadeMs -= dt;
      if (label.fadeMs < 0) {
        label.fadeMs = 0;
        label.state = 'hidden';
      }

      return (label.fadeMs / FADE_MS) * 255;
    case 'show':
      if (!isVehicle) label.fadeMs = FADE_MS;
      if (label.timerMs > HOLD_MS) {
        label.state = 'fade-out';
        label.fadeMs = FADE_MS;
      }

      return 255;
    case 'switch':
      label.fadeMs -= dt;
      if (label.fadeMs < 0) {
        label.fadeMs = 0;
        label.state = 'fade-in';
        if (isVehicle) label.timerMs = 0;
        label.printed = label.last ?? label.printed;
      }

      return (label.fadeMs / FADE_MS) * 255;
    default:
      return 0;
  }
}

function channel(): PlaceNameChannel {
  return { fadeMs: 0, last: null, printed: '', state: 'hidden', timerMs: 0 };
}

function stepVehicle(names: PlaceNames, name: null | string, dt: number): number {
  const label = names.vehicle;
  if (name === null) {
    label.state = 'hidden';
    label.timerMs = 0;
    label.fadeMs = 0;
    label.last = null;

    return 0;
  }
  if (name !== label.last) {
    if (label.state === 'hidden') {
      label.state = 'fade-in';
      label.timerMs = 0;
      label.fadeMs = 0;
      label.printed = name;
      if (names.zone.state === 'show' || names.zone.state === 'fade-in') names.zone.state = 'fade-out';
    } else {
      label.state = 'switch';
      label.timerMs = 0;
    }
    label.last = name;
  }
  if (label.state === 'hidden') return 0;
  const alpha = advance(label, dt, true);
  label.timerMs += dt;

  return alpha;
}

function stepZone(names: PlaceNames, messageUp: boolean, dt: number): number {
  const label = names.zone;
  if (label.name === null) return 0;
  if (label.name !== label.last) {
    if (label.state === 'hidden') {
      label.state = 'fade-in';
      label.timerMs = 0;
      label.fadeMs = 0;
      label.printed = label.name;
      if (names.vehicle.state === 'show' || names.vehicle.state === 'fade-in') names.vehicle.state = 'fade-out';
    } else {
      label.state = 'switch';
      label.timerMs = 0;
    }
    label.last = label.name;
  }
  if (label.state === 'hidden') return 0;
  const alpha = advance(label, dt, false);
  if (messageUp) {
    label.state = 'fade-out'; // Hud.cpp:519-522: nothing is drawn this frame and the timer does not advance

    return 0;
  }
  label.timerMs += dt;

  return alpha;
}
