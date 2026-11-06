/**
 * Port of Shared/NetCode/textdraw.hpp (open.mp).
 */
import { BitStream, colourFromABGR } from "./bitstream.js";
import type { Colour, Vector2, Vector3 } from "./bitstream.js";
import { colourToABGR } from "./bitstream.js";
import type { NetCodec } from "./common.js";
import { GLOBAL_TEXTDRAW_POOL_SIZE, INVALID_TEXTDRAW, NetworkPacketType, OrderingChannel, RPC } from "./ids.js";

const RPC_KIND = NetworkPacketType.RPC;

export interface PlayerShowTextDraw {
  PlayerTextDraw: boolean;
  TextDrawID: number;
  UseBox: boolean;
  /** 2-bit alignment value shifted into flags. */
  Alignment: number;
  Proportional: boolean;
  LetterSize: Vector2;
  LetterColour: Colour;
  TextSize: Vector2;
  BoxColour: Colour;
  Shadow: number;
  Outline: number;
  BackgroundColour: Colour;
  Style: number;
  Selectable: boolean;
  Position: Vector2;
  Model: number;
  Rotation: Vector3;
  Zoom: number;
  Color1: number;
  Color2: number;
  Text: string;
}
export const PlayerShowTextDrawCodec: NetCodec<PlayerShowTextDraw> = {
  name: "PlayerShowTextDraw",
  id: RPC.PlayerShowTextDraw,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const rawID = bs.readU16();
    const flags = bs.readU8();
    const LetterSize = bs.readVEC2();
    const letterABGR = bs.readU32();
    const TextSize = bs.readVEC2();
    const boxABGR = bs.readU32();
    const Shadow = bs.readU8();
    const Outline = bs.readU8();
    const bgABGR = bs.readU32();
    const Style = bs.readU8();
    const Selectable = bs.readU8();
    const Position = bs.readVEC2();
    const Model = bs.readU16();
    const Rotation = bs.readVEC3();
    const Zoom = bs.readFLOAT();
    const Color1 = bs.readI16();
    const Color2 = bs.readI16();
    const Text = bs.readDynStr16();
    if (rawID === null || flags === null || LetterSize === null || letterABGR === null || TextSize === null ||
      boxABGR === null || Shadow === null || Outline === null || bgABGR === null || Style === null ||
      Selectable === null || Position === null || Model === null || Rotation === null || Zoom === null ||
      Color1 === null || Color2 === null || Text === null) {
      return null;
    }
    return {
      PlayerTextDraw: rawID >= GLOBAL_TEXTDRAW_POOL_SIZE,
      TextDrawID: rawID >= GLOBAL_TEXTDRAW_POOL_SIZE ? rawID - GLOBAL_TEXTDRAW_POOL_SIZE : rawID,
      UseBox: (flags & 1) !== 0,
      Alignment: (flags >> 1) & 0x7,
      Proportional: (flags & 0x10) !== 0,
      LetterSize,
      LetterColour: colourFromABGR(letterABGR),
      TextSize,
      BoxColour: colourFromABGR(boxABGR),
      Shadow,
      Outline,
      BackgroundColour: colourFromABGR(bgABGR),
      Style,
      Selectable: Selectable !== 0,
      Position,
      Model,
      Rotation,
      Zoom,
      Color1,
      Color2,
      Text,
    };
  },
  encode(p, bs = new BitStream()) {
    const flags = (p.UseBox ? 1 : 0) | ((p.Alignment & 0x7) << 1) | (p.Proportional ? 0x10 : 0);
    bs.writeU16(p.PlayerTextDraw ? GLOBAL_TEXTDRAW_POOL_SIZE + p.TextDrawID : p.TextDrawID);
    bs.writeU8(flags);
    bs.writeVec2(p.LetterSize);
    bs.writeU32(colourToABGR(p.LetterColour));
    bs.writeVec2(p.TextSize);
    bs.writeU32(colourToABGR(p.BoxColour));
    bs.writeU8(p.Shadow);
    bs.writeU8(p.Outline);
    bs.writeU32(colourToABGR(p.BackgroundColour));
    bs.writeU8(p.Style);
    bs.writeU8(p.Selectable ? 1 : 0);
    bs.writeVec2(p.Position);
    bs.writeU16(p.Model);
    bs.writeVec3(p.Rotation);
    bs.writeF32(p.Zoom);
    bs.writeI16(p.Color1);
    bs.writeI16(p.Color2);
    bs.writeDynStr16(p.Text);
    return bs;
  },
};

export interface PlayerHideTextDraw {
  PlayerTextDraw: boolean;
  TextDrawID: number;
}
export const PlayerHideTextDrawCodec: NetCodec<PlayerHideTextDraw> = {
  name: "PlayerHideTextDraw",
  id: RPC.PlayerHideTextDraw,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const rawID = bs.readU16();
    if (rawID === null) return null;
    return {
      PlayerTextDraw: rawID >= GLOBAL_TEXTDRAW_POOL_SIZE,
      TextDrawID: rawID >= GLOBAL_TEXTDRAW_POOL_SIZE ? rawID - GLOBAL_TEXTDRAW_POOL_SIZE : rawID,
    };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerTextDraw ? GLOBAL_TEXTDRAW_POOL_SIZE + p.TextDrawID : p.TextDrawID);
    return bs;
  },
};

export interface PlayerTextDrawSetString {
  PlayerTextDraw: boolean;
  TextDrawID: number;
  Text: string;
}
export const PlayerTextDrawSetStringCodec: NetCodec<PlayerTextDrawSetString> = {
  name: "PlayerTextDrawSetString",
  id: RPC.PlayerTextDrawSetString,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const rawID = bs.readU16();
    const Text = bs.readDynStr16();
    if (rawID === null || Text === null) return null;
    return {
      PlayerTextDraw: rawID >= GLOBAL_TEXTDRAW_POOL_SIZE,
      TextDrawID: rawID >= GLOBAL_TEXTDRAW_POOL_SIZE ? rawID - GLOBAL_TEXTDRAW_POOL_SIZE : rawID,
      Text,
    };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerTextDraw ? GLOBAL_TEXTDRAW_POOL_SIZE + p.TextDrawID : p.TextDrawID);
    bs.writeDynStr16(p.Text);
    return bs;
  },
};

export interface PlayerBeginTextDrawSelect { Col: Colour; Enable: boolean; }
export const PlayerBeginTextDrawSelectCodec: NetCodec<PlayerBeginTextDrawSelect> = {
  name: "PlayerBeginTextDrawSelect",
  id: RPC.PlayerBeginTextDrawSelect,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Enable = bs.readBit();
    const rgba = bs.readU32();
    if (Enable === null || rgba === null) return null;
    // NOTE: written as RGBA on the way out; decoded back as RGBA components.
    return { Col: { r: (rgba >>> 24) & 0xff, g: (rgba >>> 16) & 0xff, b: (rgba >>> 8) & 0xff, a: rgba & 0xff }, Enable };
  },
  encode(p, bs = new BitStream()) {
    bs.writeBit(p.Enable);
    bs.writeU32(colourToABGRA(p.Col));
    return bs;
  },
};

function colourToABGRA(c: Colour): number {
  return ((c.r << 24) & 0xff000000) | ((c.g << 16) & 0x00ff0000) | ((c.b << 8) & 0x0000ff00) | (c.a & 0xff);
}

export interface OnPlayerSelectTextDraw {
  PlayerTextDraw: boolean;
  Invalid: boolean;
  TextDrawID: number;
}
export const OnPlayerSelectTextDrawCodec: NetCodec<OnPlayerSelectTextDraw> = {
  name: "OnPlayerSelectTextDraw",
  id: RPC.OnPlayerSelectTextDraw,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const rawID = bs.readU16();
    if (rawID === null) return null;
    const Invalid = rawID === INVALID_TEXTDRAW;
    const PlayerTextDraw = !Invalid && rawID >= GLOBAL_TEXTDRAW_POOL_SIZE;
    const TextDrawID = PlayerTextDraw ? rawID - GLOBAL_TEXTDRAW_POOL_SIZE : rawID;
    return { PlayerTextDraw, Invalid, TextDrawID };
  },
};

export const textdrawCodecs: NetCodec<never>[] = [
  PlayerShowTextDrawCodec,
  PlayerHideTextDrawCodec,
  PlayerTextDrawSetStringCodec,
  PlayerBeginTextDrawSelectCodec,
  OnPlayerSelectTextDrawCodec,
] as unknown as NetCodec<never>[];
