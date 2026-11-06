/**
 * Port of Shared/NetCode/gangzone.hpp (open.mp).
 */
import { BitStream, colourFromABGR } from "./bitstream.js";
import type { Colour, Vector2 } from "./bitstream.js";
import { colourToABGR } from "./bitstream.js";
import type { NetCodec } from "./common.js";
import { NetworkPacketType, OrderingChannel, RPC } from "./ids.js";

const RPC_KIND = NetworkPacketType.RPC;

export interface ShowGangZone { ID: number; Min: Vector2; Max: Vector2; Col: Colour; }
export const ShowGangZoneCodec: NetCodec<ShowGangZone> = {
  name: "ShowGangZone",
  id: RPC.ShowGangZone,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ID = bs.readI16();
    const Min = bs.readVEC2();
    const Max = bs.readVEC2();
    const abgr = bs.readU32();
    if (ID === null || Min === null || Max === null || abgr === null) return null;
    return { ID, Min, Max, Col: colourFromABGR(abgr) };
  },
  encode(p, bs = new BitStream()) {
    bs.writeI16(p.ID);
    bs.writeVec2(p.Min);
    bs.writeVec2(p.Max);
    bs.writeU32(colourToABGR(p.Col));
    return bs;
  },
};

export interface HideGangZone { ID: number; }
export const HideGangZoneCodec: NetCodec<HideGangZone> = {
  name: "HideGangZone",
  id: RPC.HideGangZone,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ID = bs.readI16();
    return ID === null ? null : { ID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeI16(p.ID);
    return bs;
  },
};

export interface FlashGangZone { ID: number; Col: Colour; }
export const FlashGangZoneCodec: NetCodec<FlashGangZone> = {
  name: "FlashGangZone",
  id: RPC.FlashGangZone,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ID = bs.readI16();
    const abgr = bs.readU32();
    if (ID === null || abgr === null) return null;
    return { ID, Col: colourFromABGR(abgr) };
  },
  encode(p, bs = new BitStream()) {
    bs.writeI16(p.ID);
    bs.writeU32(colourToABGR(p.Col));
    return bs;
  },
};

export interface StopFlashGangZone { ID: number; }
export const StopFlashGangZoneCodec: NetCodec<StopFlashGangZone> = {
  name: "StopFlashGangZone",
  id: RPC.StopFlashGangZone,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ID = bs.readI16();
    return ID === null ? null : { ID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeI16(p.ID);
    return bs;
  },
};

export const gangzoneCodecs: NetCodec<never>[] = [
  ShowGangZoneCodec,
  HideGangZoneCodec,
  FlashGangZoneCodec,
  StopFlashGangZoneCodec,
] as unknown as NetCodec<never>[];
