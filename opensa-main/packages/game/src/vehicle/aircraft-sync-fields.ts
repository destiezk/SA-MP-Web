/**
 * Outgoing 200 aircraft fields (samp-web/docs/NATIVE_EVIDENCE.md#aircraft-quads-2026-10-30, SA-MP client `CVehicle::GetLandingGearState` /
 * `GetHydraThrusters`): the gear byte is 1 whenever `m_LandingGearAngle` (+0x9CC) is non-zero and 0 only when
 * the gear is fully extended; the Hydra u32 is the dword at +0x86C = nozzle word | previous nozzle word << 16.
 */
const NOZZLE_LIMIT = 5000;

export function landingGearWire(gearAngle: number): 0 | 1 {
  return Number.isFinite(gearAngle) && gearAngle !== 0 ? 1 : 0;
}

export function hydraThrustWire(nozzle: number, previousNozzle: number): number {
  const word = (value: number): number =>
    Number.isFinite(value) ? Math.max(0, Math.min(NOZZLE_LIMIT, Math.round(value))) : 0;

  return ((word(previousNozzle) << 16) | word(nozzle)) >>> 0;
}
