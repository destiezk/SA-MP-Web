/**
 * SERVER -> CLIENT PlayerVehicleSync (packet 200) parser.
 *
 * Inverse of `PlayerVehicleSyncCodec.encode` in src/netcode/vehicle.ts:
 *
 *   [u16 PlayerID][u16 VehicleID]        (packet id byte stripped by the wire)
 *   u16 LeftRight, u16 UpDown, u16 Keys  (UNconditional server->client)
 *   compressed norm quat (4 sign bits + 3 x u16)
 *   vec3 Position (raw f32 x3)
 *   compressed velocity (f32 magnitude [+ 3 x compressed f32])
 *   u16 Health                           (f32 client->server, u16 back)
 *   ONE byte: player health/armour nibble pair
 *   u8 AdditionalKeyWeapon
 *   bit Siren, bit LandingGear
 *   bit HydraThrustAngle>0 [+ u32]
 *   bit HasTrailer [+ u16 TrailerID]
 */
import type { PlayerVehicleSync } from "../netcode/vehicle.js";
import { BitStream } from "../netcode/bitstream.js";
import { percentFromNibble, readCompressedVec3 } from "./incoming-foot.js";

export type RemoteVehicleSync = PlayerVehicleSync;

/**
 * Parse a server->client vehicle-sync body (`[u16 PlayerID][...]`, packet id
 * byte already stripped). Returns null on malformed/short input.
 */
export function parseIncomingVehicleSync(body: Uint8Array): RemoteVehicleSync | null {
  const bs = BitStream.wrap(body);
  const PlayerID = bs.readU16();
  const VehicleID = bs.readU16();
  const LeftRight = bs.readU16();
  const UpDown = bs.readU16();
  const Keys = bs.readU16();
  const Rotation = bs.readNormQuat();
  const Position = bs.readVec3();
  const Velocity = readCompressedVec3(bs);
  const Health = bs.readU16();
  const HealthArmourByte = bs.readU8();
  const AdditionalKeyWeapon = bs.readU8();
  if (PlayerID === null || VehicleID === null || LeftRight === null || UpDown === null || Keys === null ||
    Rotation === null || Position === null || Velocity === null || Health === null ||
    HealthArmourByte === null || AdditionalKeyWeapon === null) {
    return null;
  }

  const sirenBit = bs.readBit();
  const gearBit = bs.readBit();
  if (sirenBit === null || gearBit === null) return null;

  let HydraThrustAngle: number | null = 0;
  const hydraPresent = bs.readBit();
  if (hydraPresent === null) return null;
  if (hydraPresent) HydraThrustAngle = bs.readU32();

  let TrailerID: number | null = 0;
  const hasTrailer = bs.readBit();
  if (hasTrailer === null) return null;
  if (hasTrailer) TrailerID = bs.readU16();
  if (HydraThrustAngle === null || TrailerID === null) return null;

  return {
    PlayerID,
    VehicleID,
    LeftRight,
    UpDown,
    Keys,
    Rotation,
    Position,
    Velocity,
    Health,
    PlayerHealthArmour: {
      x: percentFromNibble((HealthArmourByte >> 4) & 0x0f),
      y: percentFromNibble(HealthArmourByte & 0x0f),
    },
    AdditionalKeyWeapon,
    Siren: sirenBit ? 1 : 0,
    LandingGear: gearBit ? 1 : 0,
    TrailerID,
    HasTrailer: hasTrailer,
    HydraThrustAngle,
  };
}
