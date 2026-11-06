/**
 * Incoming (server->client) trailer sync, packet 210.
 *
 * Directional like 209 (Shared/NetCode/vehicle.hpp PlayerTrailerSync): the
 * CAB DRIVER's client sends the prefix-less form for the linked trailer; the
 * server's relay prefixes the driver's PlayerID.
 *
 *   u16 PlayerID, u16 VehicleID, posVec3 Position, vec4 Quat (W FIRST),
 *   velVec3 Velocity, vec3 TurnVelocity
 *
 * The raw `Vector4` quat is (w, x, y, z): vehicle.cpp rebuilds it with
 * `glm::quat(Quat[0], Quat[1], Quat[2], Quat[3])` — the (w, x, y, z)
 * constructor — and the relay echoes the same slots.
 */
import { BitStream } from "../netcode/bitstream.js";

export interface RemoteTrailerSync {
  /** The cab driver whose client sent the trailer state (the relay prefix). */
  PlayerID: number;
  VehicleID: number;
  Position: { x: number; y: number; z: number };
  Quat: { x: number; y: number; z: number; w: number };
  Velocity: { x: number; y: number; z: number };
  TurnVelocity: { x: number; y: number; z: number };
}

/** Parse the server->client relay form (packet id byte already stripped). */
export function parseIncomingTrailerSync(body: Uint8Array): RemoteTrailerSync | null {
  const bs = new BitStream(body);
  const PlayerID = bs.readU16();
  const VehicleID = bs.readU16();
  const Position = bs.readPosVec3();
  const Quat = bs.readGTAQuat();
  const Velocity = bs.readVelVec3();
  const TurnVelocity = bs.readVec3();
  if (PlayerID === null || VehicleID === null || Position === null || Quat === null || Velocity === null || TurnVelocity === null) {
    return null;
  }
  return { PlayerID, VehicleID, Position, Quat, Velocity, TurnVelocity };
}
