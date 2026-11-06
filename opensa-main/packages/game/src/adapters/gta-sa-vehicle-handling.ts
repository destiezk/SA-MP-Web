import type { BikeHandlingEntry, BoatHandlingEntry, HandlingEntry } from '@opensa/renderware';

import type { FlyingHandling, VehicleHandling } from '../interfaces/world-adapter.interface';

/** Retain source values here; individual physics controllers perform unit conversion. */
export function resolveGtaVehicleHandling(
  entry?: HandlingEntry,
  bike?: BikeHandlingEntry,
  boat?: BoatHandlingEntry,
  flying?: FlyingHandling,
): VehicleHandling {
  const number = (index: number, fallback: number): number => {
    const raw = entry?.fields[index];
    const value = raw === undefined || raw.trim() === '' ? NaN : Number(raw);

    return Number.isFinite(value) ? value : fallback;
  };

  // Driving defaults are useful for incomplete assets, but must never confer collision-damage support.
  const source = [0, 1, 3, 4, 5, 28].map((index) => number(index, NaN));
  const hasCollisionSource = source.every(Number.isFinite) && source[0] > 0 && source[1] > 0 && source[5] >= 0;

  return {
    ...(hasCollisionSource ? { collisionDamageMultiplier: source[5] } : {}),
    brakeDecel: number(16, 8.5),
    centerOfMass: [number(3, 0), number(4, 0), number(5, 0)],
    dragMultiplier: number(2, 2),
    engineAccel: number(12, 22),
    mass: number(0, 1500),
    maxVelocity: number(11, 160),
    percentSubmerged: number(6, 75),
    steeringLock: number(19, 30),
    suspensionLowerLimit: number(24, -0.35),
    suspensionUpperLimit: number(23, 0.35),
    tractionMultiplier: number(7, 1),
    turnMass: number(1, 3000),
    ...(flying ? { flying: { ...flying, speedRes: [...flying.speedRes], turnRes: [...flying.turnRes] } } : {}),
    ...(bike ? { bike: { ...bike } } : {}),
    ...(boat
      ? {
          boat: {
            aquaplaneForce: boat.aqPlaneForce,
            aquaplaneLimit: boat.aqPlaneLimit,
            aquaplaneOffset: boat.aqPlaneOffset,
            lookBehindCameraHeight: boat.lookBehindCameraHeight,
            moveResistance: [...boat.moveRes],
            thrustAppZ: boat.thrustAppZ,
            thrustY: boat.thrustY,
            thrustZ: boat.thrustZ,
            turnResistance: [...boat.turnRes],
            waveAudioMultiplier: boat.waveAudioMult,
          },
        }
      : {}),
  };
}
