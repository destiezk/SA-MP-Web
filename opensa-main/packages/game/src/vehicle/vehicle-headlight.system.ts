import type { Camera, Object3D } from 'three';

import type { HeadlightConfig } from '../interfaces/config.interface';
import type { EnterableVehicle, EnterVehicleSystem } from './enter-vehicle.system';

import { VehicleLampSystem } from './vehicle-lamp.system';

/** Occupied local car lamps, with a live per-vehicle server override when supplied. */
export class VehicleHeadlightSystem extends VehicleLampSystem {
  readonly name = 'vehicle-headlights';

  constructor(
    enter: EnterVehicleSystem,
    isNight: () => boolean,
    root: Object3D,
    config: () => HeadlightConfig,
    glowLayer: number,
    camera: Camera,
    lightOverride?: (vehicle: EnterableVehicle) => boolean | null,
  ) {
    super(
      {
        automaticOn: isNight,
        braking: () => enter.isBraking(),
        override: () => {
          const active = enter.getActive();

          return active ? (lightOverride?.(active) ?? null) : null;
        },
        target: () => (enter.isSeated() ? enter.getActive() : null),
      },
      root,
      config,
      glowLayer,
      camera,
    );
  }
}
