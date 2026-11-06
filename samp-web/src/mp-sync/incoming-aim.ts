/**
 * SERVER -> CLIENT PlayerAimSync (packet 203 relay) parser.
 *
 * When a player's aim sync is accepted, the server re-broadcasts it to
 * everyone streamed in EXCEPT the aimer (player_pool.hpp
 * PlayerAimSyncHandler stores it with `aimSync.PlayerID = player.poolID`,
 * the sync tick then `PacketHelper::broadcastSyncPacket(player->aimSync_, …)`),
 * prefixing the aimer's id (open.mp Shared/NetCode/core.hpp PlayerAimSync::write):
 *
 *   [u16 PlayerID=aimer]                          (packet id byte stripped by the wire)
 *   u8 CamMode, vec3 CamFrontVector, vec3 CamPos, f32 AimZ, u8 ZoomWepState, u8 AspectRatio
 *
 * The relayed form is the client->server body (same field order — the C++
 * `read`/`write` share it) with just the u16 PlayerID prefix; the server may
 * rewrite an invalid CamMode to 4 before relaying. This parser is the exact
 * inverse of `PlayerAimSyncCodec.encode` in src/netcode/core.ts (which writes
 * the same bytes behind the packet id byte) — that encode is the
 * byte-verified oracle for the tests.
 */
import type { PlayerAimSync } from "../netcode/core.js";
import { BitStream } from "../netcode/bitstream.js";

/** One relayed aim sync (PlayerID = the aiming player). */
export type RemoteAimSync = PlayerAimSync;

/**
 * Parse a server->client aim-sync body (`[u16 aimerId][...]`, packet id byte
 * already stripped; 33 bytes total). Returns null on malformed/short input.
 */
export function parseIncomingAimSync(body: Uint8Array): RemoteAimSync | null {
  const bs = BitStream.wrap(body);
  const PlayerID = bs.readU16();
  const CamMode = bs.readU8();
  const CamFrontVector = bs.readVec3();
  const CamPos = bs.readVec3();
  const AimZ = bs.readF32();
  const ZoomWepState = bs.readU8();
  const AspectRatio = bs.readU8();
  if (
    PlayerID === null || CamMode === null || CamFrontVector === null || CamPos === null ||
    AimZ === null || ZoomWepState === null || AspectRatio === null
  ) {
    return null;
  }
  return { PlayerID, AimZ, CamFrontVector, CamPos, ZoomWepState, AspectRatio, CamMode };
}
