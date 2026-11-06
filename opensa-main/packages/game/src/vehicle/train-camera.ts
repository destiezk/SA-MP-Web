import type { VehicleKind } from '../interfaces/world-adapter.interface';

/** SA rail models: locomotives 537/538/449 and carriages 569/570/590. */
const RAIL_MODELS: ReadonlySet<number> = new Set([449, 537, 538, 569, 570, 590]);

/** Extra metres between the far end of the hull and the follow camera. [JUDGEMENT] */
export const TRAIN_FOLLOW_MARGIN = 2;

export function isRailVehicleModel(modelId: number): boolean {
  return RAIL_MODELS.has(modelId);
}

/**
 * Horizontal orbit radius (m) the follow camera must keep from a train's origin so that it stays outside the
 * hull. The origin is the middle of an 18 m locomotive, while the shared follow camera orbits at 7 m: at a low
 * pitch the camera is inside the single-sided body and shows its inner roof/fan faces as floating plates.
 * Returns 0 for unusable bounds (the camera then keeps its configured distance). [JUDGEMENT]
 */
export function trainFollowClearance(bounds: {
  readonly max: readonly [number, number, number];
  readonly min: readonly [number, number, number];
}): number {
  const reach = Math.max(Math.abs(bounds.min[1]), Math.abs(bounds.max[1]));
  if (!Number.isFinite(reach) || reach <= 0) return 0;

  return reach + TRAIN_FOLLOW_MARGIN;
}

/**
 * Follow-camera azimuth after the player climbs out. Other vehicles keep the aim "behind the player, looking
 * away from the car". A train's hull is 4.7 m tall and the exit point is 0.35 m from it, so that aim puts the
 * camera behind the player inside the hull collider and the sweep collapses onto the player's head: the ped is
 * invisible. Aiming along the hull axis keeps the camera beside the train. [JUDGEMENT]
 */
export function trainExitCameraAzimuth(input: { heading: number; kind: VehicleKind; outward: number }): number {
  return input.kind === 'train' ? input.heading : input.outward;
}
