/**
 * Port of Shared/NetCode/dialog.hpp (open.mp).
 */
import { BitStream } from "./bitstream.js";
import type { NetCodec } from "./common.js";
import { NetworkPacketType, OrderingChannel, RPC } from "./ids.js";

const RPC_KIND = NetworkPacketType.RPC;

export interface ShowDialog {
  ID: number;
  Style: number;
  Title: string;
  FirstButton: string;
  SecondButton: string;
  /** Huffman-compressed on the wire. */
  Body: string;
}
export const ShowDialogCodec: NetCodec<ShowDialog> = {
  name: "ShowDialog",
  id: RPC.ShowDialog,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ID = bs.readI16();
    const Style = bs.readU8();
    const Title = bs.readDynStr8();
    const FirstButton = bs.readDynStr8();
    const SecondButton = bs.readDynStr8();
    const Body = bs.readCompressedStr(4096); // client-side dialog body buffer (no 256 truncation)
    if (ID === null || Style === null || Title === null || FirstButton === null || SecondButton === null || Body === null) {
      return null;
    }
    return { ID, Style, Title, FirstButton, SecondButton, Body };
  },
  encode(p, bs = new BitStream()) {
    bs.writeI16(p.ID);
    bs.writeU8(p.Style);
    bs.writeDynStr8(p.Title);
    bs.writeDynStr8(p.FirstButton);
    bs.writeDynStr8(p.SecondButton);
    bs.writeCompressedStr(p.Body);
    return bs;
  },
};

export interface OnPlayerDialogResponse {
  ID: number;
  Response: number;
  ListItem: number;
  Text: string;
}
export const OnPlayerDialogResponseCodec: NetCodec<OnPlayerDialogResponse> = {
  name: "OnPlayerDialogResponse",
  id: RPC.OnPlayerDialogResponse,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ID = bs.readI16();
    const Response = bs.readU8();
    const ListItem = bs.readI16();
    const Text = bs.readDynStr8();
    if (ID === null || Response === null || ListItem === null || Text === null) return null;
    return { ID, Response, ListItem, Text };
  },
  encode(p, bs = new BitStream()) {
    bs.writeI16(p.ID);
    bs.writeU8(p.Response);
    bs.writeI16(p.ListItem);
    bs.writeDynStr8(p.Text);
    return bs;
  },
};

export const dialogCodecs: NetCodec<never>[] = [
  ShowDialogCodec,
  OnPlayerDialogResponseCodec,
] as unknown as NetCodec<never>[];
