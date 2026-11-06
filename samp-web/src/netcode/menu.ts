/**
 * Port of Shared/NetCode/menu.hpp (open.mp).
 */
import { BitStream, latin1 } from "./bitstream.js";
import type { Vector2 } from "./bitstream.js";
import type { NetCodec } from "./common.js";
import { MAX_MENU_ITEMS, NetworkPacketType, OrderingChannel, RPC } from "./ids.js";

const RPC_KIND = NetworkPacketType.RPC;

/** Fixed-size (MAX_MENU_TEXT_LENGTH = 32) zero-padded string on the wire. */
function writeFixed32(bs: BitStream, s: string): void {
  const buf = new Uint8Array(32);
  for (let i = 0; i < s.length && i < 31; i++) buf[i] = s.charCodeAt(i) & 0xff;
  bs.writeBytes(buf);
}

function readFixed32(bs: BitStream): string | null {
  const raw = bs.readBytes(32);
  if (!raw) return null;
  const nul = raw.indexOf(0);
  return latin1(nul === -1 ? raw : raw.subarray(0, nul));
}

export interface PlayerInitMenu {
  MenuID: number;
  HasTwoColumns: boolean;
  Title: string;
  Position: Vector2;
  Col1Width: number;
  Col2Width: number;
  MenuEnabled: boolean;
  RowEnabled: boolean[]; // MAX_MENU_ITEMS (12)
  ColumnHeaders: [string, string];
  ColumnItemCount: [number, number];
  MenuItems: [string[], string[]]; // up to 12 fixed-32 strings each
}
export const PlayerInitMenuCodec: NetCodec<PlayerInitMenu> = {
  name: "PlayerInitMenu",
  id: RPC.PlayerInitMenu,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const MenuID = bs.readU8();
    const twoCols = bs.readU32();
    if (MenuID === null || twoCols === null) return null;
    const HasTwoColumns = twoCols !== 0;
    const Title = readFixed32(bs);
    const Position = bs.readVEC2();
    const Col1Width = bs.readFLOAT();
    if (Title === null || Position === null || Col1Width === null) return null;
    let Col2Width = 0;
    if (HasTwoColumns) {
      const w = bs.readFLOAT();
      if (w === null) return null;
      Col2Width = w;
    }
    const enabled = bs.readU32();
    if (enabled === null) return null;
    const MenuEnabled = enabled !== 0;
    const RowEnabled: boolean[] = [];
    for (let i = 0; i < MAX_MENU_ITEMS; i++) {
      const v = bs.readU32(); // each row flag is a full UINT32
      if (v === null) return null;
      RowEnabled.push(v !== 0);
    }
    const readColumn = (): { header: string; count: number; items: string[] } | null => {
      const header = readFixed32(bs);
      const count = bs.readU8();
      if (header === null || count === null) return null;
      const items: string[] = [];
      for (let i = 0; i < count; i++) {
        const item = readFixed32(bs);
        if (item === null) return null;
        items.push(item);
      }
      return { header, count, items };
    };
    const col0 = readColumn();
    if (!col0) return null;
    let col1: { header: string; count: number; items: string[] } | null = { header: "", count: 0, items: [] };
    if (HasTwoColumns) {
      col1 = readColumn();
      if (!col1) return null;
    }
    return {
      MenuID,
      HasTwoColumns,
      Title,
      Position,
      Col1Width,
      Col2Width,
      MenuEnabled,
      RowEnabled,
      ColumnHeaders: [col0.header, col1.header],
      ColumnItemCount: [col0.count, col1.count],
      MenuItems: [col0.items, col1.items],
    };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.MenuID);
    bs.writeU32(p.HasTwoColumns ? 1 : 0);
    writeFixed32(bs, p.Title);
    bs.writeVec2(p.Position);
    bs.writeF32(p.Col1Width);
    if (p.HasTwoColumns) bs.writeF32(p.Col2Width);
    bs.writeU32(p.MenuEnabled ? 1 : 0);
    for (let i = 0; i < MAX_MENU_ITEMS; i++) {
      bs.writeU32(p.RowEnabled[i] ? 1 : 0);
    }
    const writeColumn = (header: string, count: number, items: string[]): void => {
      writeFixed32(bs, header);
      bs.writeU8(count);
      for (let i = 0; i < count; i++) writeFixed32(bs, items[i] ?? "");
    };
    writeColumn(p.ColumnHeaders[0], p.ColumnItemCount[0], p.MenuItems[0]);
    if (p.HasTwoColumns) {
      writeColumn(p.ColumnHeaders[1], p.ColumnItemCount[1], p.MenuItems[1]);
    }
    return bs;
  },
};

export interface PlayerShowMenu { MenuID: number; }
export const PlayerShowMenuCodec: NetCodec<PlayerShowMenu> = {
  name: "PlayerShowMenu",
  id: RPC.PlayerShowMenu,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const MenuID = bs.readU8();
    return MenuID === null ? null : { MenuID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.MenuID);
    return bs;
  },
};

export interface PlayerHideMenu { MenuID: number; }
export const PlayerHideMenuCodec: NetCodec<PlayerHideMenu> = {
  name: "PlayerHideMenu",
  id: RPC.PlayerHideMenu,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const MenuID = bs.readU8();
    return MenuID === null ? null : { MenuID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.MenuID);
    return bs;
  },
};

export interface OnPlayerSelectedMenuRow { MenuRow: number; }
export const OnPlayerSelectedMenuRowCodec: NetCodec<OnPlayerSelectedMenuRow> = {
  name: "OnPlayerSelectedMenuRow",
  id: RPC.OnPlayerSelectedMenuRow,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const MenuRow = bs.readU8();
    return MenuRow === null ? null : { MenuRow };
  },
};

export interface OnPlayerExitedMenu {}
export const OnPlayerExitedMenuCodec: NetCodec<OnPlayerExitedMenu> = {
  name: "OnPlayerExitedMenu",
  id: RPC.OnPlayerExitedMenu,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode() {
    return {};
  },
};

export const menuCodecs: NetCodec<never>[] = [
  PlayerInitMenuCodec,
  PlayerShowMenuCodec,
  PlayerHideMenuCodec,
  OnPlayerSelectedMenuRowCodec,
  OnPlayerExitedMenuCodec,
] as unknown as NetCodec<never>[];
