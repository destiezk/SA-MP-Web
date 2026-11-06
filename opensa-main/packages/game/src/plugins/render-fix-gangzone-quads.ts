/**
 * Whether server gang zones are also painted into the 3D world.
 *
 * Vanilla SA-MP shows gang zones on the RADAR/map only. The renderer's `GangZoneSystem` draws a translucent
 * quad at the local player's altitude + 0.6 m as a pre-radar stand-in; the radar now draws the zones itself
 * (ui/radar), and the quad is actively wrong: on RevolutionX ten stacked red zones at the spawn tinted the
 * ground and the ped's whole body pure red while walls above the quad stayed untinted
 * (render-artifacts-2026-10-23 (historical report, removed)). The quads are therefore opt-in for debugging: `?gangzonequads=1`.
 */
export function worldGangZoneQuadsEnabled(search: string): boolean {
  try {
    return new URLSearchParams(search).get('gangzonequads') === '1';
  } catch {
    return false;
  }
}
