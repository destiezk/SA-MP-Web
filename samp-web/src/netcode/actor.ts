/**
 * Port of Shared/NetCode/actor.hpp (open.mp).
 */
import { BitStream } from "./bitstream.js";
import type { Vector3 } from "./bitstream.js";
import type { AnimationData, NetCodec } from "./common.js";
import { NetworkPacketType, OrderingChannel, RPC } from "./ids.js";

const RPC_KIND = NetworkPacketType.RPC;

export interface ShowActorForPlayer {
  ActorID: number;
  SkinID: number;
  CustomSkin: number;
  Position: Vector3;
  Angle: number;
  Health: number;
  Invulnerable: boolean;
  isDL: boolean;
}
export const ShowActorForPlayerCodec: NetCodec<ShowActorForPlayer> = {
  name: "ShowActorForPlayer",
  id: RPC.ShowActorForPlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ActorID = bs.readU16();
    const SkinID = bs.readU32();
    const CustomSkin = bs.readU32();
    const Position = bs.readVEC3();
    const Angle = bs.readFLOAT();
    const Health = bs.readFLOAT();
    const Invulnerable = bs.readU8();
    if (ActorID === null || SkinID === null || Position === null || Angle === null || Health === null || Invulnerable === null) {
      return null;
    }
    return {
      ActorID,
      SkinID,
      CustomSkin: CustomSkin ?? 0,
      Position,
      Angle,
      Health,
      Invulnerable: Invulnerable !== 0,
      isDL: CustomSkin !== null,
    };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.ActorID);
    bs.writeU32(p.SkinID);
    if (p.isDL) bs.writeU32(p.CustomSkin);
    bs.writeVec3(p.Position);
    bs.writeF32(p.Angle);
    bs.writeF32(p.Health);
    bs.writeU8(p.Invulnerable ? 1 : 0);
    return bs;
  },
};

export interface HideActorForPlayer { ActorID: number; }
export const HideActorForPlayerCodec: NetCodec<HideActorForPlayer> = {
  name: "HideActorForPlayer",
  id: RPC.HideActorForPlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ActorID = bs.readU16();
    return ActorID === null ? null : { ActorID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.ActorID);
    return bs;
  },
};

export interface ApplyActorAnimationForPlayer { ActorID: number; Anim: AnimationData; }
export const ApplyActorAnimationForPlayerCodec: NetCodec<ApplyActorAnimationForPlayer> = {
  name: "ApplyActorAnimationForPlayer",
  id: RPC.ApplyActorAnimationForPlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ActorID = bs.readU16();
    const lib = bs.readDynStr8();
    const name = bs.readDynStr8();
    const delta = bs.readFLOAT();
    const loop = bs.readBit();
    const lockX = bs.readBit();
    const lockY = bs.readBit();
    const freeze = bs.readBit();
    const time = bs.readU32();
    if (ActorID === null || lib === null || name === null || delta === null || loop === null ||
      lockX === null || lockY === null || freeze === null || time === null) {
      return null;
    }
    return { ActorID, Anim: { delta, loop, lockX, lockY, freeze, time, lib, name } };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.ActorID);
    bs.writeDynStr8(p.Anim.lib);
    bs.writeDynStr8(p.Anim.name);
    bs.writeF32(p.Anim.delta);
    bs.writeBit(p.Anim.loop);
    bs.writeBit(p.Anim.lockX);
    bs.writeBit(p.Anim.lockY);
    bs.writeBit(p.Anim.freeze);
    bs.writeU32(p.Anim.time);
    return bs;
  },
};

export interface ClearActorAnimationsForPlayer { ActorID: number; }
export const ClearActorAnimationsForPlayerCodec: NetCodec<ClearActorAnimationsForPlayer> = {
  name: "ClearActorAnimationsForPlayer",
  id: RPC.ClearActorAnimationsForPlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ActorID = bs.readU16();
    return ActorID === null ? null : { ActorID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.ActorID);
    return bs;
  },
};

export interface SetActorFacingAngleForPlayer { ActorID: number; Angle: number; }
export const SetActorFacingAngleForPlayerCodec: NetCodec<SetActorFacingAngleForPlayer> = {
  name: "SetActorFacingAngleForPlayer",
  id: RPC.SetActorFacingAngleForPlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ActorID = bs.readU16();
    const Angle = bs.readFLOAT();
    if (ActorID === null || Angle === null) return null;
    return { ActorID, Angle };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.ActorID);
    bs.writeF32(p.Angle);
    return bs;
  },
};

export interface SetActorPosForPlayer { ActorID: number; Pos: Vector3; }
export const SetActorPosForPlayerCodec: NetCodec<SetActorPosForPlayer> = {
  name: "SetActorPosForPlayer",
  id: RPC.SetActorPosForPlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ActorID = bs.readU16();
    const Pos = bs.readVEC3();
    if (ActorID === null || Pos === null) return null;
    return { ActorID, Pos };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.ActorID);
    bs.writeVec3(p.Pos);
    return bs;
  },
};

export interface SetActorHealthForPlayer { ActorID: number; Health: number; }
export const SetActorHealthForPlayerCodec: NetCodec<SetActorHealthForPlayer> = {
  name: "SetActorHealthForPlayer",
  id: RPC.SetActorHealthForPlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ActorID = bs.readU16();
    const Health = bs.readFLOAT();
    if (ActorID === null || Health === null) return null;
    return { ActorID, Health };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.ActorID);
    bs.writeF32(p.Health);
    return bs;
  },
};

export interface OnPlayerDamageActor {
  Unknown: boolean;
  ActorID: number;
  Damage: number;
  WeaponID: number;
  Bodypart: number;
}
export const OnPlayerDamageActorCodec: NetCodec<OnPlayerDamageActor> = {
  name: "OnPlayerDamageActor",
  id: RPC.OnPlayerDamageActor,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Unknown = bs.readBit();
    const ActorID = bs.readU16();
    const Damage = bs.readFLOAT();
    const WeaponID = bs.readU32();
    const Bodypart = bs.readU32();
    if (Unknown === null || ActorID === null || Damage === null || WeaponID === null || Bodypart === null) {
      return null;
    }
    return { Unknown, ActorID, Damage, WeaponID, Bodypart };
  },
};

export const actorCodecs: NetCodec<never>[] = [
  ShowActorForPlayerCodec,
  HideActorForPlayerCodec,
  ApplyActorAnimationForPlayerCodec,
  ClearActorAnimationsForPlayerCodec,
  SetActorFacingAngleForPlayerCodec,
  SetActorPosForPlayerCodec,
  SetActorHealthForPlayerCodec,
  OnPlayerDamageActorCodec,
] as unknown as NetCodec<never>[];
