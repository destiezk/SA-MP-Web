/**
 * Master switch of the non-PED animation libraries (`ApplyAnimation` with a library other than `PED`).
 *
 * ON (slice 3.1): the host builds the library store and passes it to the rigs and the local owner, so
 * non-PED `ApplyAnimation` and the foot-sync animation-id / special-action library clips play through
 * the policy-gated store (PED-only callers behave exactly as before). Flipped after the flag-on unit
 * evidence (`animation-flag-on-2026-10-24 (historical report, removed)`); the browser gate of
 * `animation-library-wiring-2026-10-23 (historical report, removed)` follows, together with the Phase D countercase
 * of `samp-web/scripts/verify-owner-animation-browser.cjs` (which asserts `DANCING:DAN_Down_A` is NOT
 * retained while this is `false`).
 */
export const ANIMATION_LIBRARIES_ENABLED = true;
