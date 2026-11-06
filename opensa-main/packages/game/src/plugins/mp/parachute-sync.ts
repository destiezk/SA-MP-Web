import type { ParachuteSnapshot } from '../../character/parachute';

import { parachuteWireIdOf } from '../../character/parachute';

/** Map the local descent phase to the SA-MP animation table (PLAYER_PARACHUTE
 * excerpt PLCHUTE_1791/1915, 2693, 3733/3870; see held-parachute dossier).
 * The local planner reuses canopy steering clip names for freefall: sending
 * those names in freefall would incorrectly open a remote's canopy. */
export function parachuteAnimationId(snapshot: null | ParachuteSnapshot): null | number {
  if (snapshot === null || snapshot.phase === 'land') return null;
  let clip = snapshot.clip;
  if (snapshot.phase === 'freefall') {
    if (clip === 'para_steerl') clip = 'fall_skydive_l';
    else if (clip === 'para_steerr') clip = 'fall_skydive_r';
    if (!['fall_skydive', 'fall_skydive_accel', 'fall_skydive_l', 'fall_skydive_r'].includes(clip)) return null;
  } else if (!['para_open', 'para_float', 'para_decel', 'para_steerl', 'para_steerr'].includes(clip)) {
    return null;
  }

  return parachuteWireIdOf(clip);
}
