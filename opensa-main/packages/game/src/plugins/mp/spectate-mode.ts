import type { TrackedSpectate } from '@samp-web/client/samp-session.js';

/**
 * RPC 126 PlayerSpectatePlayer / 127 PlayerSpectateVehicle `SpecCamMode` (a raw u8 the server writes unchecked:
 * open.mp Natives.cpp `PlayerSpectateMode(mode)`, core.hpp:1482-1505).
 *
 * Evidenced: the constants (omp-server/qawno/include/omp_player.inc:474-485 — NORMAL 1, FIXED 2, SIDE 3),
 * and that the open.mp server turns spectating off itself when the spectated player disconnects
 * (player_pool.hpp:1848-1852; the client then receives RPC 124).
 * UNKNOWN: what FIXED and SIDE do to the camera. gta-reversed has no spectate code, and nothing ties these
 * three ids to a CCam mode (CCam::Process_Fixed exists, Cam.cpp:949, but SA-MP's mapping is not in any source here).
 * So only NORMAL is honoured, as the existing third-person follow of the target; every other value falls back to that
 * same follow and is reported as not honoured.
 */

export const SPECTATE_MODE_NORMAL = 1;
export const SPECTATE_MODE_FIXED = 2;
export const SPECTATE_MODE_SIDE = 3;

export type SpectateCameraPlan = Readonly<{
  /** `target`: follow the spectated entity; `self`: no usable target (not yet streamed, or gone). */
  follow: 'self' | 'target';
  /** True only when the requested mode was applied as asked (NORMAL on a live target). */
  honoured: boolean;
  kind: SpectateModeKind;
}>;

export type SpectateModeKind = 'fixed' | 'normal' | 'side' | 'unknown';

export function classifySpectateMode(raw: unknown): SpectateModeKind {
  switch (raw) {
    case SPECTATE_MODE_FIXED:
      return 'fixed';
    case SPECTATE_MODE_NORMAL:
      return 'normal';
    case SPECTATE_MODE_SIDE:
      return 'side';
    default:
      return 'unknown';
  }
}

/** The camera plan for the tracked spectate state, or null when not spectating. */
export function spectateCameraPlan(
  spec: Readonly<TrackedSpectate>,
  targetResolved: boolean,
): null | SpectateCameraPlan {
  if (!spec.enabled) return null;
  const kind = spec.target === null ? 'unknown' : classifySpectateMode(spec.target.mode);
  const follow = spec.target !== null && targetResolved ? 'target' : 'self';

  return { follow, honoured: follow === 'target' && kind === 'normal', kind };
}
