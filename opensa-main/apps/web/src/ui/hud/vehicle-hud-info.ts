/** The vehicle the local player is in, as the HUD shows it. */
export interface HudVehicle {
  aircraft: boolean;
  /** Resolved display name ("Infernus"); null when the GXT has none (the vehicle label is not drawn, the aircraft flag still holds). */
  name: null | string;
}

/**
 * What the HUD and radar need to know about a vehicle model, from its `vehicles.ide` row: the GXT key of its
 * display name (CHud::SetVehicleName is fed `CVehicleModelInfo::m_szGameName`, gta-reversed CurrentVehicle.cpp:25-27),
 * and its class (`IsSubPlane` / `IsSubHeli`, Vehicle.h:707-708, come from the type column).
 */
export interface VehicleHudInfo {
  /** Plane or helicopter (the area name is hidden in both, Hud.cpp:399-405), the Vortex included. */
  aircraft: boolean;
  /** GXT key of the display name, e.g. `INFERNU`. */
  gameName: string;
  /** IsSubPlane without the Vortex: the radar zooms by height (Radar.cpp:1623). */
  plane: boolean;
}

/** `ModelIndices::IsVortex` (ModelIndices.h:174): a plane-type row that does not take the plane radar branch. */
const VORTEX_MODEL_ID = 539;

/** SA-MP vehicle ModelID -> {@link VehicleHudInfo}, from parsed `vehicles.ide` rows. */
export function buildVehicleHudIndex(
  defs: Iterable<{ gameName: string; id: number; type: string }>,
): Map<number, VehicleHudInfo> {
  const index = new Map<number, VehicleHudInfo>();
  for (const def of defs) {
    if (index.has(def.id)) continue;
    const type = def.type.trim().toLowerCase();
    index.set(def.id, {
      aircraft: type === 'plane' || type === 'heli',
      gameName: def.gameName,
      plane: type === 'plane' && def.id !== VORTEX_MODEL_ID,
    });
  }

  return index;
}

/**
 * The HUD's view of a model: null only for an unknown model. A missing or blank GXT text gives `name: null` but keeps
 * `aircraft`, so the area name still hides inside a plane or helicopter whose name text is unavailable.
 */
export function hudVehicleOf(info: undefined | VehicleHudInfo, text: string | undefined): HudVehicle | null {
  if (info === undefined) return null;
  const name = text?.trim() ?? '';

  return { aircraft: info.aircraft, name: name === '' ? null : name };
}
