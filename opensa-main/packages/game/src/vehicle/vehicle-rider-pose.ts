import type { VehicleKind } from '../interfaces/world-adapter.interface';

/** Bank names come from vehicles.ide; all ride clips retain their original IFP names. */
export function vehicleRiderPose(
  kind: VehicleKind,
  animationGroup?: string,
): {
  bank?: string;
  enter?: string;
  exit?: string;
  /** The pillion's clip (QUAD_passenger, quad.ifp anim-group slot ANIM_ID_BIKE_PASSENGER). */
  passenger?: string;
  ride: string;
} {
  if (kind === 'boat') return { ride: 'drive_boat' };
  // CQuadBike rides the `quad` ride-anim group (exe 0x6CE370, quad.ifp: QUAD_ride / QUAD_geton_LHS / QUAD_getoff_LHS).
  if (kind === 'quad')
    return {
      bank: 'quad.ifp',
      enter: 'quad_geton_lhs',
      exit: 'quad_getoff_lhs',
      passenger: 'quad_passenger',
      ride: 'quad_ride',
    };
  if (kind !== 'bike' && kind !== 'bicycle') return { ride: 'car_sit' };
  const group =
    animationGroup && /^(?:bike[sdhv]|bmx|choppa|mtb)$/.test(animationGroup)
      ? animationGroup
      : kind === 'bicycle'
        ? 'bmx'
        : 'bikes';

  return { bank: `${group}.ifp`, enter: `${group}_jumponl`, exit: `${group}_getofflhs`, ride: `${group}_ride` };
}
