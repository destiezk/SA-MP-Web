/**
 * open.mp netcode registry.
 *
 * Aggregates every ported codec and provides lookup by RPC id / packet id
 * plus encode/decode helpers.
 *
 * Wire framing reminders:
 * - RPCs travel inside RakNet RPC envelopes (RakNet ID_RPC, id 20); the RPC
 *   id is part of that envelope, NOT part of the codec body.  `encodeRpc`
 *   therefore returns just the body.
 * - User packets are `[u8 packetId][body...]`.  `decodeUserPacket` expects
 *   the full packet INCLUDING the leading id byte and strips it (mirroring
 *   the server's `bs.SetReadOffset(8)`).
 * - A few ids are shared by several structs (client->server vs server->client
 *   variants, e.g. 101 chat, 128 class, 129 spawn).  Lookups return every
 *   codec registered for the id; the helper functions use the first codec
 *   that can handle the payload.
 */
import { BitStream } from "./bitstream.js";
import type { NetCodec } from "./common.js";
import { NetworkPacketType } from "./ids.js";

import { coreCodecs } from "./core.js";
import { vehicleCodecs } from "./vehicle.js";
import { actorCodecs } from "./actor.js";
import { checkpointCodecs } from "./checkpoint.js";
import { classCodecs } from "./class.js";
import { consoleCodecs } from "./console.js";
import { dialogCodecs } from "./dialog.js";
import { gangzoneCodecs } from "./gangzone.js";
import { menuCodecs } from "./menu.js";
import { objectCodecs } from "./object.js";
import { pickupCodecs } from "./pickup.js";
import { textdrawCodecs } from "./textdraw.js";
import { textlabelCodecs } from "./textlabel.js";
import { custommodelsCodecs } from "./custommodels.js";

export * from "./bitstream.js";
export * from "./ids.js";
export * from "./common.js";
export * from "./core.js";
export * from "./vehicle.js";
export * from "./actor.js";
export * from "./checkpoint.js";
export * from "./class.js";
export * from "./console.js";
export * from "./dialog.js";
export * from "./gangzone.js";
export * from "./menu.js";
export * from "./object.js";
export * from "./pickup.js";
export * from "./textdraw.js";
export * from "./textlabel.js";
export * from "./custommodels.js";

/** Every ported codec, in header order. */
export const allCodecs: NetCodec<never>[] = [
  ...coreCodecs,
  ...vehicleCodecs,
  ...actorCodecs,
  ...checkpointCodecs,
  ...classCodecs,
  ...consoleCodecs,
  ...dialogCodecs,
  ...gangzoneCodecs,
  ...menuCodecs,
  ...objectCodecs,
  ...pickupCodecs,
  ...textdrawCodecs,
  ...textlabelCodecs,
  ...custommodelsCodecs,
];

function buildIndex(kind: NetworkPacketType): Map<number, NetCodec<never>[]> {
  const map = new Map<number, NetCodec<never>[]>();
  for (const codec of allCodecs) {
    if (codec.kind !== kind) continue;
    const list = map.get(codec.id);
    if (list) list.push(codec);
    else map.set(codec.id, [codec]);
  }
  return map;
}

/** RPC id -> every codec registered under that id. */
export const byRpcId: ReadonlyMap<number, NetCodec<never>[]> = buildIndex(NetworkPacketType.RPC);

/** Packet id -> every codec registered under that id. */
export const byPacketId: ReadonlyMap<number, NetCodec<never>[]> = buildIndex(NetworkPacketType.Packet);

export function rpcCodec(id: number): NetCodec<never> | undefined {
  return byRpcId.get(id)?.[0];
}

export function packetCodec(id: number): NetCodec<never> | undefined {
  return byPacketId.get(id)?.[0];
}

/**
 * Encode the body of an RPC (without the RakNet envelope).  When several
 * codecs share the id, the first registered one that HAS an encode is used
 * (declaration order in the headers).
 */
export function encodeRpc<T>(id: number, value: T): Uint8Array {
  const codecs = byRpcId.get(id);
  const codec = codecs?.find((c) => c.encode);
  if (!codec || !codec.encode) {
    throw new Error(`no encodeable RPC codec for id ${id}`);
  }
  return (codec.encode as (v: T) => BitStream)(value).toBytes();
}

/**
 * Decode the body of an RPC received from the server.  Tries each codec
 * registered for the id (first that parses wins), so shared ids such as
 * 128/129 resolve automatically.
 */
export function decodeRpc(id: number, bytes: Uint8Array): unknown | null {
  const codecs = byRpcId.get(id);
  if (!codecs) return null;
  for (const codec of codecs) {
    if (!codec.decode) continue;
    const bs = BitStream.wrap(bytes);
    const out = codec.decode(bs);
    if (out !== null) return out;
  }
  return null;
}

/**
 * Decode a user packet (`[u8 id][body...]`, i.e. the payload of the RakNet
 * packet after the envelope).  Strips the id byte like the server does.
 */
export function decodeUserPacket(id: number, bytes: Uint8Array): unknown | null {
  if (bytes.length < 1) return null;
  if (bytes[0] !== id) return null;
  const codecs = byPacketId.get(id);
  if (!codecs) return null;
  const body = bytes.subarray(1);
  for (const codec of codecs) {
    if (!codec.decode) continue;
    const bs = BitStream.wrap(body);
    const out = codec.decode(bs);
    if (out !== null) return out;
  }
  return null;
}

/** Encode a full user packet including the leading id byte. */
export function encodePacket<T>(id: number, value: T): Uint8Array {
  const codecs = byPacketId.get(id);
  const codec = codecs?.find((c) => c.encode);
  if (!codec || !codec.encode) {
    throw new Error(`no encodeable packet codec for id ${id}`);
  }
  return (codec.encode as (v: T) => BitStream)(value).toBytes();
}
