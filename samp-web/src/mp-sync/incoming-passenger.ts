/**
 * SERVER -> CLIENT PlayerPassengerSync (packet 211 relay) parser.
 *
 * While a player rides as a passenger, their client sends packet 211 INSTEAD of
 * foot sync (207). When the sync is accepted, the server re-broadcasts it to
 * everyone streamed in EXCEPT the passenger (player_pool.hpp
 * PlayerPassengerSyncHandler stores it with `passengerSync.PlayerID =
 * player.poolID`, the sync tick then `PacketHelper::broadcastSyncPacket(
 * player->passengerSync_, *player)`), prefixing the passenger's id (open.mp
 * Shared/NetCode/vehicle.hpp PlayerPassengerSync::write):
 *
 *   [u16 PlayerID=passenger]                  (packet id byte stripped by the wire)
 *   u16 VehicleID, u16 DriveBySeatAdditionalKeyWeapon
 *   u8 health, u8 armour   (TWO raw bytes — not the nibble pair of 207/200)
 *   u16 LeftRight, u16 UpDown, u16 Keys, vec3 Position (raw f32 x3)
 *
 * `DriveBySeatAdditionalKeyWeapon` is the C++ bitfield union (omp-sdk
 * Server/Components/Vehicles/vehicles.hpp VehiclePassengerSyncPacket): bits 0-5
 * SeatID (the SA-MP seat index; the server rejects SeatID 0 — drivers ride
 * packet 200, so relays always carry a passenger seat), bit 6 DriveBy, bit 7
 * Cuffed, bits 8-13 WeaponID, bits 14-15 AdditionalKey.
 *
 * This parser is the exact inverse of `PlayerPassengerSyncCodec.encode` in
 * src/netcode/vehicle.ts (which writes the same bytes behind the packet id
 * byte) — that encode is the byte-verified oracle for the tests.
 */
import type { PlayerPassengerSync } from "../netcode/vehicle.js";
import { BitStream } from "../netcode/bitstream.js";

export type RemotePassengerSync = PlayerPassengerSync;

/**
 * The SA-MP seat index from the union's low 6 bits (0 = driver, 1 = front
 * passenger, 2+ = rear rows; relays never carry 0 — the server rejects them).
 */
export function passengerSeatId(data: Pick<RemotePassengerSync, "DriveBySeatAdditionalKeyWeapon">): number {
  return data.DriveBySeatAdditionalKeyWeapon & 0x3f;
}

/** Bit 6 of the 211 union: the passenger is drive-by AIMING out of the car. */
export function passengerDriveBy(data: Pick<RemotePassengerSync, "DriveBySeatAdditionalKeyWeapon">): boolean {
  return ((data.DriveBySeatAdditionalKeyWeapon >> 6) & 1) === 1;
}

/**
 * Parse a server->client passenger-sync body (`[u16 passengerId][...]`, packet
 * id byte already stripped; 26 bytes total). Returns null on malformed/short
 * input.
 */
export function parseIncomingPassengerSync(body: Uint8Array): RemotePassengerSync | null {
  const bs = BitStream.wrap(body);
  const PlayerID = bs.readU16();
  const VehicleID = bs.readU16();
  const DriveBySeatAdditionalKeyWeapon = bs.readU16();
  const health = bs.readU8();
  const armour = bs.readU8();
  const LeftRight = bs.readU16();
  const UpDown = bs.readU16();
  const Keys = bs.readU16();
  const Position = bs.readVec3();
  if (
    PlayerID === null || VehicleID === null || DriveBySeatAdditionalKeyWeapon === null ||
    health === null || armour === null || LeftRight === null || UpDown === null || Keys === null ||
    Position === null
  ) {
    return null;
  }
  return {
    PlayerID,
    VehicleID,
    DriveBySeatAdditionalKeyWeapon,
    HealthArmour: { x: health, y: armour },
    LeftRight,
    UpDown,
    Keys,
    Position,
  };
}
