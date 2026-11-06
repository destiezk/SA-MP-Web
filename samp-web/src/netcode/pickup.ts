/**
 * Port of Shared/NetCode/pickup.hpp (open.mp).
 */
import { BitStream } from "./bitstream.js";
import type { Vector3 } from "./bitstream.js";
import type { NetCodec } from "./common.js";
import { NetworkPacketType, OrderingChannel, RPC } from "./ids.js";

const RPC_KIND = NetworkPacketType.RPC;

export interface PlayerCreatePickup {
  PickupID: number;
  Model: number;
  Type: number;
  Position: Vector3;
}
export const PlayerCreatePickupCodec: NetCodec<PlayerCreatePickup> = {
  name: "PlayerCreatePickup",
  id: RPC.PlayerCreatePickup,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PickupID = bs.readI32();
    const Model = bs.readI32();
    const Type = bs.readI32();
    const Position = bs.readVEC3();
    if (PickupID === null || Model === null || Type === null || Position === null) return null;
    return { PickupID, Model, Type, Position };
  },
  encode(p, bs = new BitStream()) {
    bs.writeI32(p.PickupID);
    bs.writeI32(p.Model);
    bs.writeI32(p.Type);
    bs.writeVec3(p.Position);
    return bs;
  },
};

export interface PlayerDestroyPickup { PickupID: number; }
export const PlayerDestroyPickupCodec: NetCodec<PlayerDestroyPickup> = {
  name: "PlayerDestroyPickup",
  id: RPC.PlayerDestroyPickup,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PickupID = bs.readI32();
    return PickupID === null ? null : { PickupID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeI32(p.PickupID);
    return bs;
  },
};

export interface OnPlayerPickUpPickup { PickupID: number; }
export const OnPlayerPickUpPickupCodec: NetCodec<OnPlayerPickUpPickup> = {
  name: "OnPlayerPickUpPickup",
  id: RPC.OnPlayerPickUpPickup,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PickupID = bs.readI32();
    return PickupID === null ? null : { PickupID };
  },
};

export const pickupCodecs: NetCodec<never>[] = [
  PlayerCreatePickupCodec,
  PlayerDestroyPickupCodec,
  OnPlayerPickUpPickupCodec,
] as unknown as NetCodec<never>[];
