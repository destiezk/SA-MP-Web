/**
 * SERVER -> CLIENT PlayerFootSync (packet 207) parser.
 *
 * The netcode codec intentionally ships only the CLIENT -> SERVER decode for
 * sync packets (Appendix B); the server->client form is different (Appendix A):
 *
 *   [u16 PlayerID]                                (packet id byte stripped by the wire)
 *   bit LeftRight>0  [+ u16 LeftRight]            (conditional)
 *   bit UpDown>0     [+ u16 UpDown]               (conditional)
 *   u16 Keys, vec3 Position (raw f32 x3)
 *   compressed norm quat (4 sign bits + 3 x u16)  (writeGTAQuat)
 *   ONE byte: health/armour nibble pair           (writeCompressedPercentPair)
 *   u8 WeaponAdditionalKey, u8 SpecialAction
 *   compressed velocity (f32 magnitude [+ 3 x compressed f32],
 *     components omitted when magnitude <= 1e-5)
 *   bit surfing [+ u16 surfId + vec3 offset]      (id BEFORE offset server->client)
 *   bit anim   [+ u16 AnimationID + u16 AnimationFlags]
 *
 * This is the exact inverse of `PlayerFootSyncCodec.encode` in
 * src/netcode/core.ts, which is the byte-verified oracle for the tests.
 */
import type { PlayerFootSync } from "../netcode/core.js";
import { BitStream, type Quat, type Vector2, type Vector3 } from "../netcode/bitstream.js";
import { OBJECT_POOL_SIZE, VEHICLE_POOL_SIZE } from "../netcode/ids.js";
import { SurfingType, type PlayerSurfingData } from "../netcode/common.js";

export type RemoteFootSync = PlayerFootSync;

/**
 * writeCompressedVec3 omits the components when the magnitude is below this
 * epsilon (bitstream.ts keeps the constant private; mirrored here for reading).
 */
const COMPRESSED_VEC_MAGNITUDE_EPSILON = 0.00001;

/** Nibble -> percent, as the 0.3.7 client reconstructs it: 0xF = 100, else n*7. */
export function percentFromNibble(nibble: number): number {
  return nibble >= 0x0f ? 100 : nibble * 7;
}

/** Percent -> nibble (the encode side, documented for roundtrip tests). */
export function percentToNibble(v: number): number {
  const t = Math.trunc(v);
  return v >= 100 ? 0x0f : Math.trunc((t + 6) / 7) & 0x0f;
}

/**
 * Read a compressed velocity: f32 magnitude, then the 3 compressed unit
 * components only when the magnitude clears the epsilon guard (the inverse of
 * `writeCompressedVec3`; `readVector` lacks the epsilon and would desync).
 */
export function readCompressedVec3(bs: BitStream): Vector3 | null {
  const magnitude = bs.readF32();
  if (magnitude === null) return null;
  if (magnitude <= COMPRESSED_VEC_MAGNITUDE_EPSILON) return { x: 0, y: 0, z: 0 };
  const cx = bs.readCompressedF32();
  const cy = bs.readCompressedF32();
  const cz = bs.readCompressedF32();
  if (cx === null || cy === null || cz === null) return null;
  return { x: cx * magnitude, y: cy * magnitude, z: cz * magnitude };
}

/** Surfing u16 -> {type,id}, mirroring the codec's client->server decode. */
function surfingFromWireId(surfingID: number, offset: Vector3): PlayerSurfingData {
  let surfType: SurfingType = SurfingType.None;
  let surfId = surfingID;
  if (surfingID < 1) {
    surfType = SurfingType.None;
  } else if (surfingID < VEHICLE_POOL_SIZE) {
    surfType = SurfingType.Vehicle;
  } else if (surfingID < VEHICLE_POOL_SIZE + OBJECT_POOL_SIZE) {
    surfId = surfingID - VEHICLE_POOL_SIZE;
    surfType = SurfingType.Object;
  } else {
    surfType = SurfingType.None;
  }
  return { type: surfType, id: surfId, offset };
}

/** Nibble byte -> {health, armour} percentages. */
function readNibblePercentPair(bs: BitStream): Vector2 | null {
  const byte = bs.readU8();
  if (byte === null) return null;
  return { x: percentFromNibble((byte >> 4) & 0x0f), y: percentFromNibble(byte & 0x0f) };
}

/**
 * Parse a server->client foot-sync body (`[u16 PlayerID][...]`, packet id byte
 * already stripped). Returns null on malformed/short input.
 */
export function parseIncomingFootSync(body: Uint8Array): RemoteFootSync | null {
  const bs = BitStream.wrap(body);
  const PlayerID = bs.readU16();
  if (PlayerID === null) return null;

  const lrPresent = bs.readBit();
  if (lrPresent === null) return null;
  let LeftRight: number | null = 0;
  if (lrPresent) LeftRight = bs.readU16();

  const udPresent = bs.readBit();
  if (udPresent === null) return null;
  let UpDown: number | null = 0;
  if (udPresent) UpDown = bs.readU16();

  const Keys = bs.readU16();
  const Position = bs.readVec3();
  const Rotation: Quat | null = bs.readNormQuat();
  const HealthArmour = readNibblePercentPair(bs);
  const WeaponAdditionalKey = bs.readU8();
  const SpecialAction = bs.readU8();
  const Velocity = readCompressedVec3(bs);
  if (Keys === null || LeftRight === null || UpDown === null || Position === null || Rotation === null ||
    HealthArmour === null || WeaponAdditionalKey === null || SpecialAction === null || Velocity === null) {
    return null;
  }

  let SurfingData: PlayerSurfingData = { type: SurfingType.None, id: 0, offset: { x: 0, y: 0, z: 0 } };
  const surfing = bs.readBit();
  if (surfing === null) return null;
  if (surfing) {
    const surfingID = bs.readU16();
    const offset = bs.readVec3();
    if (surfingID === null || offset === null) return null;
    SurfingData = surfingFromWireId(surfingID, offset);
  }

  let AnimationID: number | null = 0;
  let AnimationFlags: number | null = 0;
  const animated = bs.readBit();
  if (animated === null) return null;
  if (animated) {
    AnimationID = bs.readU16();
    AnimationFlags = bs.readU16();
  }
  if (AnimationID === null || AnimationFlags === null) return null;

  return {
    PlayerID,
    LeftRight,
    UpDown,
    Keys,
    WeaponAdditionalKey,
    SpecialAction,
    Position,
    Rotation,
    HealthArmour,
    Velocity,
    AnimationID,
    AnimationFlags,
    SurfingData,
  };
}
