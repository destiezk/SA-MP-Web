/**
 * Port of Shared/NetCode/textlabel.hpp (open.mp).
 */
import { BitStream, colourFromRGBA, colourToRGBA } from "./bitstream.js";
import type { Colour, Vector3 } from "./bitstream.js";
import type { NetCodec } from "./common.js";
import { NetworkPacketType, OrderingChannel, RPC, TEXT_LABEL_POOL_SIZE } from "./ids.js";

const RPC_KIND = NetworkPacketType.RPC;

export interface PlayerShowTextLabel {
  PlayerTextLabel: boolean;
  TextLabelID: number;
  Col: Colour;
  Position: Vector3;
  DrawDistance: number;
  LOS: boolean;
  PlayerAttachID: number;
  VehicleAttachID: number;
  /** Huffman-compressed on the wire. */
  Text: string;
}
export const PlayerShowTextLabelCodec: NetCodec<PlayerShowTextLabel> = {
  name: "PlayerShowTextLabel",
  id: RPC.PlayerShowTextLabel,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const rawID = bs.readU16();
    const rgba = bs.readU32();
    const Position = bs.readVEC3();
    const DrawDistance = bs.readFLOAT();
    const LOS = bs.readU8();
    const PlayerAttachID = bs.readU16();
    const VehicleAttachID = bs.readU16();
    const Text = bs.readCompressedStr(1024); // HybridString<64> on the server; client buffer is 1024
    if (rawID === null || rgba === null || Position === null || DrawDistance === null || LOS === null ||
      PlayerAttachID === null || VehicleAttachID === null || Text === null) {
      return null;
    }
    return {
      PlayerTextLabel: rawID >= TEXT_LABEL_POOL_SIZE,
      TextLabelID: rawID >= TEXT_LABEL_POOL_SIZE ? rawID - TEXT_LABEL_POOL_SIZE : rawID,
      Col: colourFromRGBA(rgba),
      Position,
      DrawDistance,
      LOS: LOS !== 0,
      PlayerAttachID,
      VehicleAttachID,
      Text,
    };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerTextLabel ? TEXT_LABEL_POOL_SIZE + p.TextLabelID : p.TextLabelID);
    bs.writeU32(colourToRGBA(p.Col));
    bs.writeVec3(p.Position);
    bs.writeF32(p.DrawDistance);
    bs.writeU8(p.LOS ? 1 : 0);
    bs.writeU16(p.PlayerAttachID);
    bs.writeU16(p.VehicleAttachID);
    bs.writeCompressedStr(p.Text);
    return bs;
  },
};

export interface PlayerHideTextLabel {
  PlayerTextLabel: boolean;
  TextLabelID: number;
}
export const PlayerHideTextLabelCodec: NetCodec<PlayerHideTextLabel> = {
  name: "PlayerHideTextLabel",
  id: RPC.PlayerHideTextLabel,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const rawID = bs.readU16();
    if (rawID === null) return null;
    return {
      PlayerTextLabel: rawID >= TEXT_LABEL_POOL_SIZE,
      TextLabelID: rawID >= TEXT_LABEL_POOL_SIZE ? rawID - TEXT_LABEL_POOL_SIZE : rawID,
    };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerTextLabel ? TEXT_LABEL_POOL_SIZE + p.TextLabelID : p.TextLabelID);
    return bs;
  },
};

export const textlabelCodecs: NetCodec<never>[] = [
  PlayerShowTextLabelCodec,
  PlayerHideTextLabelCodec,
] as unknown as NetCodec<never>[];
