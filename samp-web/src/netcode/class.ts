/**
 * Port of Shared/NetCode/class.hpp (open.mp).
 */
import { BitStream } from "./bitstream.js";
import type { Vector3 } from "./bitstream.js";
import type { NetCodec } from "./common.js";
import { NetworkPacketType, OrderingChannel, RPC } from "./ids.js";

const RPC_KIND = NetworkPacketType.RPC;

export interface PlayerRequestClass { Classid: number; }
export const PlayerRequestClassCodec: NetCodec<PlayerRequestClass> = {
  name: "PlayerRequestClass",
  id: RPC.PlayerRequestClass,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Classid = bs.readU16();
    return Classid === null ? null : { Classid };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.Classid);
    return bs;
  },
};

export interface PlayerRequestClassResponse {
  Selectable: number;
  TeamID: number;
  ModelID: number;
  CustomModelID: number;
  Unknown1: number;
  Spawn: Vector3;
  ZAngle: number;
  Weapons: number[]; // 3 x u32
  Ammos: number[]; // 3 x u32
  IsDL: boolean;
}
export const PlayerRequestClassResponseCodec: NetCodec<PlayerRequestClassResponse> = {
  name: "PlayerRequestClassResponse",
  id: RPC.PlayerRequestClassResponse,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  /**
   * NOTE: C++ read parses the NON-DL layout (no CustomModelID field) —
   * mirrors the header exactly.
   */
  decode(bs) {
    const Selectable = bs.readU8();
    const TeamID = bs.readU8();
    const ModelID = bs.readU32();
    const Unknown1 = bs.readU8();
    const Spawn = bs.readVEC3();
    const ZAngle = bs.readFLOAT();
    const Weapons = bs.readU32Array(3);
    const Ammos = bs.readU32Array(3);
    if (Selectable === null || TeamID === null || ModelID === null || Unknown1 === null ||
      Spawn === null || ZAngle === null || Weapons === null || Ammos === null) {
      return null;
    }
    return { Selectable, TeamID, ModelID, CustomModelID: 0, Unknown1, Spawn, ZAngle, Weapons, Ammos, IsDL: false };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.Selectable);
    bs.writeU8(p.TeamID);
    bs.writeU32(p.ModelID);
    if (p.IsDL) bs.writeU32(p.CustomModelID);
    bs.writeU8(p.Unknown1);
    bs.writeVec3(p.Spawn);
    bs.writeF32(p.ZAngle);
    bs.writeU32Array(p.Weapons.slice(0, 3));
    bs.writeU32Array(p.Ammos.slice(0, 3));
    return bs;
  },
};

export interface SetSpawnInfo {
  TeamID: number;
  ModelID: number;
  CustomModelID: number;
  Unknown1: number;
  Spawn: Vector3;
  ZAngle: number;
  Weapons: number[]; // 3 x u32
  Ammos: number[]; // 3 x u32
  isDL: boolean;
}
export const SetSpawnInfoCodec: NetCodec<SetSpawnInfo> = {
  name: "SetSpawnInfo",
  id: RPC.SetSpawnInfo,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const TeamID = bs.readU8();
    const ModelID = bs.readU32();
    const Unknown1 = bs.readU8();
    const Spawn = bs.readVEC3();
    const ZAngle = bs.readFLOAT();
    const Weapons = bs.readU32Array(3);
    const Ammos = bs.readU32Array(3);
    if (TeamID === null || ModelID === null || Unknown1 === null || Spawn === null || ZAngle === null ||
      Weapons === null || Ammos === null) {
      return null;
    }
    return { TeamID, ModelID, CustomModelID: 0, Unknown1, Spawn, ZAngle, Weapons, Ammos, isDL: false };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.TeamID);
    bs.writeU32(p.ModelID);
    if (p.isDL) bs.writeU32(p.CustomModelID);
    bs.writeU8(p.Unknown1);
    bs.writeVec3(p.Spawn);
    bs.writeF32(p.ZAngle);
    bs.writeU32Array(p.Weapons.slice(0, 3));
    bs.writeU32Array(p.Ammos.slice(0, 3));
    return bs;
  },
};

export interface PlayerRequestSpawn {}
export const PlayerRequestSpawnCodec: NetCodec<PlayerRequestSpawn> = {
  name: "PlayerRequestSpawn",
  id: RPC.PlayerRequestSpawn,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode() {
    return {};
  },
  encode(_p, bs = new BitStream()) {
    return bs;
  },
};

export interface PlayerRequestSpawnResponse { Allow: number; }
export const PlayerRequestSpawnResponseCodec: NetCodec<PlayerRequestSpawnResponse> = {
  name: "PlayerRequestSpawnResponse",
  id: RPC.PlayerRequestSpawnResponse,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Allow = bs.readU32();
    return Allow === null ? null : { Allow };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU32(p.Allow);
    return bs;
  },
};

export interface ImmediatelySpawnPlayer {}
export const ImmediatelySpawnPlayerCodec: NetCodec<ImmediatelySpawnPlayer> = {
  name: "ImmediatelySpawnPlayer",
  id: RPC.ImmediatelySpawnPlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const v = bs.readU32();
    return v === 2 ? {} : null;
  },
  encode(_p, bs = new BitStream()) {
    bs.writeU32(2);
    return bs;
  },
};

export const classCodecs: NetCodec<never>[] = [
  PlayerRequestClassCodec,
  PlayerRequestClassResponseCodec,
  SetSpawnInfoCodec,
  PlayerRequestSpawnCodec,
  PlayerRequestSpawnResponseCodec,
  ImmediatelySpawnPlayerCodec,
] as unknown as NetCodec<never>[];
