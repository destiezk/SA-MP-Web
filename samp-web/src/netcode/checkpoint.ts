/**
 * Port of Shared/NetCode/checkpoint.hpp (open.mp).
 */
import { BitStream } from "./bitstream.js";
import type { Vector3 } from "./bitstream.js";
import type { NetCodec } from "./common.js";
import { NetworkPacketType, OrderingChannel, RPC } from "./ids.js";

const RPC_KIND = NetworkPacketType.RPC;

export interface SetCheckpoint { position: Vector3; size: number; }
export const SetCheckpointCodec: NetCodec<SetCheckpoint> = {
  name: "SetCheckpoint",
  id: RPC.SetCheckpoint,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const position = bs.readVEC3();
    const size = bs.readFLOAT();
    if (position === null || size === null) return null;
    return { position, size };
  },
  encode(p, bs = new BitStream()) {
    bs.writeVec3(p.position);
    bs.writeF32(p.size);
    return bs;
  },
};

export interface DisableCheckpoint {}
export const DisableCheckpointCodec: NetCodec<DisableCheckpoint> = {
  name: "DisableCheckpoint",
  id: RPC.DisableCheckpoint,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode() {
    return {};
  },
  encode(_p, bs = new BitStream()) {
    return bs;
  },
};

export interface SetRaceCheckpoint {
  type: number;
  position: Vector3;
  nextPosition: Vector3;
  size: number;
}
export const SetRaceCheckpointCodec: NetCodec<SetRaceCheckpoint> = {
  name: "SetRaceCheckpoint",
  id: RPC.SetRaceCheckpoint,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const type = bs.readU8();
    const position = bs.readVEC3();
    const nextPosition = bs.readVEC3();
    const size = bs.readFLOAT();
    if (type === null || position === null || nextPosition === null || size === null) return null;
    return { type, position, nextPosition, size };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.type);
    bs.writeVec3(p.position);
    bs.writeVec3(p.nextPosition);
    bs.writeF32(p.size);
    return bs;
  },
};

export interface DisableRaceCheckpoint {}
export const DisableRaceCheckpointCodec: NetCodec<DisableRaceCheckpoint> = {
  name: "DisableRaceCheckpoint",
  id: RPC.DisableRaceCheckpoint,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode() {
    return {};
  },
  encode(_p, bs = new BitStream()) {
    return bs;
  },
};

export const checkpointCodecs: NetCodec<never>[] = [
  SetCheckpointCodec,
  DisableCheckpointCodec,
  SetRaceCheckpointCodec,
  DisableRaceCheckpointCodec,
] as unknown as NetCodec<never>[];
