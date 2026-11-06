/**
 * Incoming (server->client) unoccupied-vehicle sync, packet 209.
 *
 * Wire shape is DIRECTIONAL (Shared/NetCode/vehicle.hpp PlayerUnoccupiedSync):
 * the client->server form the server READS has no player prefix (the sender is
 * implicit), while the RELAY the server WRITES to other players prefixes
 * `PlayerID` — the player whose client simulates the driverless car. This
 * parser reads the relay form; the outgoing client form is composed in
 * `samp-session.ts` (encodeUnoccupiedSync).
 *
 *   u16 PlayerID, u16 VehicleID, u8 SeatID,
 *   vec3 Roll, vec3 Rotation, posVec3 Position, velVec3 Velocity,
 *   vec3 AngularVelocity, f32 Health
 *
 * Roll and Rotation are ORTHONORMAL BASIS COLUMNS of the orientation — the
 * server reconstructs the quaternion as quat_cast(transpose(mat3(Roll,
 * Rotation, cross(Roll, Rotation)))) and validates |len-1| < 1e-6 and
 * |dot| < 1e-6 on input (player_pool.hpp PlayerUnoccupiedSyncHandler). SeatID
 * 0 = a nearby player simulates the car; > 0 = a passenger of that exact
 * vehicle/seat pushes it.
 */
import { BitStream } from "../netcode/bitstream.js";

export interface RemoteUnoccupiedSync {
  /** The player whose client simulates the car (the relay prefix; 0 never on the wire). */
  PlayerID: number;
  VehicleID: number;
  SeatID: number;
  Roll: { x: number; y: number; z: number };
  Rotation: { x: number; y: number; z: number };
  Position: { x: number; y: number; z: number };
  Velocity: { x: number; y: number; z: number };
  AngularVelocity: { x: number; y: number; z: number };
  Health: number;
}

/** Parse the server->client relay form (packet id byte already stripped). */
export function parseIncomingUnoccupiedSync(body: Uint8Array): RemoteUnoccupiedSync | null {
  const bs = new BitStream(body);
  const PlayerID = bs.readU16();
  const VehicleID = bs.readU16();
  const SeatID = bs.readU8();
  const Roll = bs.readVec3();
  const Rotation = bs.readVec3();
  const Position = bs.readPosVec3();
  const Velocity = bs.readVelVec3();
  const AngularVelocity = bs.readVec3();
  const Health = bs.readF32();
  if (
    PlayerID === null || VehicleID === null || SeatID === null || Roll === null || Rotation === null ||
    Position === null || Velocity === null || AngularVelocity === null || Health === null
  ) {
    return null;
  }
  return { PlayerID, VehicleID, SeatID, Roll, Rotation, Position, Velocity, AngularVelocity, Health };
}
