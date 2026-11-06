/**
 * SA-MP ClientCheck (RPC 103) — challenge parsing and the honest-answer policy
 * (roadmap slice 5.2). Pure functions only; the session (samp-session.ts) owns
 * the wire and the counters.
 *
 * WIRE LAYOUT (both directions, byte-exact, cross-confirmed by two independent
 * sources):
 * - Server -> client challenge (9 bytes): u8 Type, u32 Address, u16 Offset,
 *   u16 Count — open.mp Shared/NetCode/core.hpp:1530-1545 `ClientCheck::write`,
 *   identical to the read order of the vanilla client handler
 *   (SA-MP-main saco/net/netrpc.cpp:936-943).
 * - Client -> server reply (6 bytes): u8 Type, u32 Address, u8 Results —
 *   core.hpp `ClientCheck::read`, identical to the vanilla reply builder
 *   FUNC_10011990 (netrpc.cpp:915-923: BYTE type, DWORD value, BYTE result).
 * - RPC id 103 on OrderingChannel_SyncRPC: core.hpp:1530
 *   `NetworkPacketBase<103, ...>`; RPC_ClientCheck "\x67" = 103 in the RakNet
 *   SAMPRPC.h of both the reference reconstruction
 *   (reference-samp-source/vendor/upstream/raknet/SAMPRPC.h:59) and the
 *   decompilation (SA-MP-main raknet/SAMPRPC.h:59).
 *
 * WHAT THE VANILLA CLIENT ANSWERS (SA-MP-main saco/net/netrpc.cpp:925-1043;
 * the samp.dll-layer reconstruction still carries this handler as an
 * unreconstructed stub — reference-samp-source/client/saco/net/netrpc.cpp:48 —
 * so these semantics are decompilation-sourced, with the byte-verified trees
 * agreeing on the id and both wire layouts):
 *
 *   guard (all types): offset > 256 || count > 256 || count < 2 -> silent
 *   return, NO reply (netrpc.cpp:944).
 *   0x46 (70): model-info checksum — Checksum(CBaseModelInfo + offset, count)
 *   of the model `address`; reply (0x46, address, sum; 0 when the model is
 *   invalid).
 *   2: state probe — in a vehicle: reply (2, vehicle.dwPhysFlags, 2); on
 *   foot: (2, ped.dwPhysFlags, 1); no ped: (2, challenge address, 0).
 *   0x47 (71): like 0x46 but the client first forces the model load
 *   (request/process, up to 1000 ms wait); reply (0x47, address, sum).
 *   5: absolute-memory checksum of the running gta_sa.exe image, only when
 *   0x400000 <= address <= 0x856E00; reply (5, address, sum), NO reply when
 *   outside the range.
 *   0x45 (69): samp.dll-relative checksum, only when address <= 0xC3500;
 *   reply (0x45, address, sum), NO reply when larger.
 *   0x48 (72): timing probe; reply (0x48, (GetTime() & 0xFFFFFFF) |
 *   0x30000000, 0) where RakNet::GetTime() is milliseconds since the client's
 *   RakNet instance started (SA-MP-main raknet/GetTime.cpp:38-62).
 *   any other type: silent return, NO reply.
 *
 *   Checksum (netrpc.cpp:100-105): byteSum ^= (byte & 0xCC) over count bytes.
 *
 * HONEST-REPLY POLICY (samp-web/docs/HISTORY.md#clientcheck-2026-10-28): the browser
 * client answers exactly what it can compute truthfully. Only 0x48 qualifies —
 * our networking uptime is a real measurement of this client. Every other
 * type checksums NATIVE process memory (samp.dll / gta_sa.exe image bytes,
 * CBaseModelInfo structs, ped/vehicle dwPhysFlags) that does not exist here;
 * fabricating those bytes would be a spoof. Those types stay unanswered,
 * counted under {@link SampSession.clientCheck}.
 */

import { BitStream } from "../netcode/bitstream.js";

/** RPC 103 challenge the server sends us (core.hpp `ClientCheck::write`). */
export type ClientCheckChallenge = {
  readonly type: number;
  readonly address: number;
  readonly offset: number;
  readonly count: number;
};

/** RPC 103 reply we send back (core.hpp `ClientCheck::read`). */
export type ClientCheckReply = {
  readonly type: number;
  readonly address: number;
  readonly results: number;
};

/** Why a challenge stays unanswered (each maps to a counter bucket). */
export type ClientCheckSkipReason =
  | "malformed"
  | "vanilla-guard"
  | "native-memory"
  | "entity-flags"
  | "unknown-type";

/** One of: send the reply, or stay silent for the recorded reason. */
export type ClientCheckDecision =
  | { readonly action: "reply"; readonly reply: ClientCheckReply }
  | { readonly action: "ignore"; readonly reason: ClientCheckSkipReason };

/** Diagnostic counters the session keeps for RPC 103 (see {@link ClientCheckSkipReason}). */
export type ClientCheckStats = {
  received: number;
  replied: number;
  unanswered: number;
  byReason: Record<ClientCheckSkipReason, number>;
};

/** Vanilla check-type discriminators (netrpc.cpp:946-1043). */
export const CLIENT_CHECK_TYPE = {
  /** samp.dll-relative memory checksum (address <= 0xC3500). */
  SampDll: 0x45,
  /** Native model-info checksum (address = a model id). */
  ModelInfo: 0x46,
  /** Native model-info checksum after forcing the model load (address = a model id). */
  ModelInfoLoad: 0x47,
  /** Ped/vehicle entity state + raw dwPhysFlags echo. */
  EntityFlags: 2,
  /** Running gta_sa.exe image checksum (0x400000 <= address <= 0x856E00). */
  GameMemory: 5,
  /** Timing probe (the only one the browser client can answer honestly). */
  Timing: 0x48,
} as const;

/**
 * Decode the server challenge (9 bytes: 1 + 4 + 2 + 2). Returns null on a
 * short body — the vanilla handler would read garbage, so short bodies never
 * reach the decision.
 */
export function decodeClientCheckChallenge(body: Uint8Array): ClientCheckChallenge | null {
  const bs = new BitStream(body);
  const type = bs.readU8();
  const address = bs.readU32();
  const offset = bs.readU16();
  const count = bs.readU16();
  if (type === null || address === null || offset === null || count === null) return null;
  return { type, address, offset, count };
}

/** Encode the reply (1 + 4 + 1 bytes: Type, Address, Results — little endian). */
export function encodeClientCheckReply(reply: ClientCheckReply): Uint8Array {
  const bs = new BitStream();
  bs.writeU8(reply.type);
  bs.writeU32(reply.address);
  bs.writeU8(reply.results);
  return bs.toBytes();
}

/**
 * The honest 0x48 timing answer: our networking uptime in milliseconds,
 * reduced and tagged exactly like the vanilla client
 * (`(GetTime() & 0xFFFFFFF) | 0x30000000`, netrpc.cpp:1041).
 */
export function honestTimingReply(uptimeMs: number): ClientCheckReply {
  return {
    type: CLIENT_CHECK_TYPE.Timing,
    address: ((uptimeMs & 0xfffffff) | 0x30000000) >>> 0,
    results: 0,
  };
}

/**
 * The honest-answer decision for one challenge, `uptimeMs` = this client's
 * networking uptime (ms since the session started its wire flow). Byte-for-byte
 * it mirrors the vanilla handler's observable behaviour: where the vanilla
 * client would reply, we reply only when the value is honestly computable;
 * everything else stays silent exactly where the evidence says a silent skip is
 * the vanilla behaviour (guard, unknown type) and is recorded as a documented
 * gap otherwise (native memory we do not possess).
 */
export function decideClientCheck(challenge: ClientCheckChallenge, uptimeMs: number): ClientCheckDecision {
  // Vanilla guard, applies to EVERY type including 0x48 (netrpc.cpp:944):
  // offset/count beyond 256 or a too-short window -> silent return.
  if (challenge.offset > 256 || challenge.count > 256 || challenge.count < 2) {
    return { action: "ignore", reason: "vanilla-guard" };
  }
  switch (challenge.type) {
    case CLIENT_CHECK_TYPE.Timing:
      return { action: "reply", reply: honestTimingReply(uptimeMs) };
    case CLIENT_CHECK_TYPE.SampDll:
    case CLIENT_CHECK_TYPE.ModelInfo:
    case CLIENT_CHECK_TYPE.ModelInfoLoad:
    case CLIENT_CHECK_TYPE.GameMemory:
      // Checksums over native samp.dll / gta_sa.exe / model-info memory the
      // browser client does not run or possess. Honest answer: none.
      return { action: "ignore", reason: "native-memory" };
    case CLIENT_CHECK_TYPE.EntityFlags:
      // The reply carries the NATIVE entity's dwPhysFlags (and its state byte
      // 1/2). We have no native ped/vehicle structs; echoing the challenge
      // address would be a partial fabrication.
      return { action: "ignore", reason: "entity-flags" };
    default:
      // Vanilla falls through silently for unknown types (netrpc.cpp:1043).
      return { action: "ignore", reason: "unknown-type" };
  }
}

/** Session-facing convenience: parse + decide in one step (null = malformed). */
export function handleClientCheckBody(
  body: Uint8Array,
  uptimeMs: number,
): { challenge: ClientCheckChallenge; decision: ClientCheckDecision } | null {
  const challenge = decodeClientCheckChallenge(body);
  if (challenge === null) return null;
  return { challenge, decision: decideClientCheck(challenge, uptimeMs) };
}
