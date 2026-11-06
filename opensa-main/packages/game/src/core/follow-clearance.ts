/**
 * `userData` key a followed object sets to the horizontal orbit radius (m) its camera must keep: a model much
 * longer than the configured follow distance (a train) would otherwise put the camera inside its own hull.
 */
export const FOLLOW_CLEARANCE_KEY = 'followClearance';
