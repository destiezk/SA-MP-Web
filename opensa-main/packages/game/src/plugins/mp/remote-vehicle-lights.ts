import type { Camera, Object3D } from 'three';

import type { HeadlightConfig } from '../../interfaces/config.interface';
import type { VehicleLampBroken, VehicleLampTarget } from '../../vehicle/vehicle-lamp.system';
import type { RemoteVehicleEntity } from './remote-vehicle';

import { vehicleKind } from '../../vehicle/vehicle-kind';
import { VehicleLampSystem } from '../../vehicle/vehicle-lamp.system';
import { vehicleParameterOverride } from '../../vehicle/vehicle-parameter-policy';
import { decodeVehicleDamageStatus } from './vehicle-damage-status';

export interface RemoteVehicleLampOptions {
  camera: Camera;
  config: () => HeadlightConfig;
  glowLayer: number;
  /** Host verifies the current entity/model/stream lifetime, including async replacements. */
  isCurrent: () => boolean;
  /**
   * False when the model's native render path ignores the damage manager's light status (bikes,
   * see {@link remoteLightDamageApplies}). Unset means it applies. The host should resolve the
   * answer once per vehicle, not per frame.
   */
  lightDamageApplies?: () => boolean;
  localInterior: () => number;
  root: Object3D;
}

/** Explicit RPC24 lamps for one remote render model. Unset preserves the current
 * remote-unlit fallback; this does not infer occupancy, engine state or braking.
 */
export class RemoteVehicleLampSystem extends VehicleLampSystem {
  readonly name = 'remote-vehicle-lamps';

  constructor(entity: RemoteVehicleEntity, target: VehicleLampTarget, options: RemoteVehicleLampOptions) {
    super(
      {
        automaticOn: () => false,
        broken: brokenLampReader(entity, options.lightDamageApplies),
        override: () => vehicleParameterOverride(entity.paramsOf()?.lights),
        target: () =>
          options.isCurrent() &&
          entity.wrapper.visible &&
          target.object.parent === entity.wrapper &&
          !entity.isClaimed() &&
          entity.interiorOf() === options.localInterior()
            ? target
            : null,
      },
      options.root,
      options.config,
      options.glowLayer,
      options.camera,
    );
  }
}

/**
 * Whether RPC 106 light damage can darken a lamp on a vehicle of this vehicles.ide `type`.
 * [JUDGEMENT] Native `CBike::PreRender` calls `DoVehicleLights` with flags 4
 * (`VEHICLE_LIGHTS_IGNORE_DAMAGE`, call at 0x6BD65F) so a bike lamp never reads the damage
 * manager, while `CAutomobile::PreRender` passes 0 (0x6ABCB9) and honours it. Bikes and bicycles
 * are therefore exempt; every other type keeps the automobile behaviour, which for quads, monster
 * trucks, trailers, aircraft and boats was not checked. See
 * samp-web/docs/vehicle-lights-evidence-2026-11-05/README.md.
 */
export function remoteLightDamageApplies(vehicleType: string | undefined): boolean {
  const kind = vehicleType === undefined ? 'car' : vehicleKind(vehicleType);

  return kind !== 'bike' && kind !== 'bicycle';
}

/**
 * Broken lamps from the stored RPC 106 LightStatus, read every frame by the lamp system, so the
 * result is cached per light byte (the only part of the status the lamps use): the full decode
 * runs once per distinct byte per vehicle, and an unchanged byte returns the same object.
 * [JUDGEMENT] Reproduces the native quirk: `CVehicle::DoVehicleLights` (0x6E1A60) queries
 * `GetLightStatus` four times with lights 1, 0, 3, 3 (FR, FL, then RR and RL both via
 * LIGHT_REAR_LEFT), so the rear-right lamp follows the rear-left status and its own bit has no
 * effect. See samp-web/docs/vehicle-lights-evidence-2026-11-05/README.md.
 */
function brokenLampReader(
  entity: RemoteVehicleEntity,
  applies: (() => boolean) | undefined,
): () => null | VehicleLampBroken {
  let key = -1;
  let cached: null | VehicleLampBroken = null;

  return () => {
    if (applies?.() === false) return null;
    const status = entity.damageStatusOf();
    if (status === null) return null;
    const byte = status.LightStatus & 0xff;
    if (byte !== key) {
      const { frontLeft, frontRight, rearLeft } = decodeVehicleDamageStatus(status).lightsBroken;
      cached = { frontLeft, frontRight, rearLeft, rearRight: rearLeft };
      key = byte;
    }

    return cached;
  };
}
