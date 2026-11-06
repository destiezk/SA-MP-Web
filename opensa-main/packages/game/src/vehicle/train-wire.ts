/** Packet 200's final word is a float TrainSpeed / uint32 HydraThrustAngle union.
 * open.mp PlayerVehicleSync reads the word as UINT32, while vehicle.cpp reads
 * the TrainSpeed union member; SA-MP-main/bot/main.h INCAR_SYNC_DATA declares
 * the same union. This function only encodes the bits, not ownership or sync. */
export function trainSpeedWire(speed: number): number {
  if (!Number.isFinite(speed)) throw new Error('Invalid train speed');
  const bytes = new DataView(new ArrayBuffer(4));
  bytes.setFloat32(0, speed, true);
  return bytes.getUint32(0, true);
}

/** Inverse of {@link trainSpeedWire}: reads the packet-200 union word as a float32
 * TrainSpeed. Null for a non-uint32 value or a NaN/infinity bit pattern. Whether a
 * given sender fills the word with a train speed is a sender property (see
 * train-capture.ts); this only decodes the bits. */
export function trainSpeedFromWire(word: number): number | null {
  if (!Number.isInteger(word) || word < 0 || word > 0xffffffff) return null;
  const bytes = new DataView(new ArrayBuffer(4));
  bytes.setUint32(0, word, true);
  const speed = bytes.getFloat32(0, true);
  return Number.isFinite(speed) ? speed : null;
}
