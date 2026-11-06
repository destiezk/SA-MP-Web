import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BitStream } from "../netcode/bitstream.js";
import {
  PlayerHideMenuCodec,
  PlayerInitCodec,
  PlayerInitMenuCodec,
  PlayerShowMenuCodec,
} from "../netcode/index.js";
import type { PlayerInit, PlayerInitMenu } from "../netcode/index.js";
import { SampSession, type MenuEvent, type SampWire } from "./samp-session.js";

/** RPC ids (open.mp menu.hpp / core.hpp): 76 init, 77 show, 78 hide, 132 select row, 140 exit, 139 PlayerInit. */
const INIT = 76;
const SHOW = 77;
const HIDE = 78;
const SELECT_ROW = 132;
const EXIT = 140;

class MockWire implements SampWire {
  sentRpcs: Array<[number, Uint8Array]> = [];
  private rpcCbs: Array<(id: number, body: Uint8Array) => void> = [];
  sendRpc(rpcId: number, body: Uint8Array): void {
    this.sentRpcs.push([rpcId, body]);
  }
  sendPacket(): void {}
  onRpc(cb: (id: number, body: Uint8Array) => void): void {
    this.rpcCbs.push(cb);
  }
  onPacket(): void {}
  incomingRpc(rpcId: number, body: Uint8Array): void {
    for (const cb of this.rpcCbs) cb(rpcId, body);
  }
  sentMenu(): Array<[number, Uint8Array]> {
    return this.sentRpcs.filter(([id]) => id === SELECT_ROW || id === EXIT);
  }
}

function buildInit(): PlayerInit {
  return {
    EnableZoneNames: 0,
    UsePlayerPedAnims: 0,
    AllowInteriorWeapons: 0,
    UseLimitGlobalChatRadius: 0,
    LimitGlobalChatRadius: 200,
    EnableStuntBonus: 0,
    SetNameTagDrawDistance: 70,
    DisableInteriorEnterExits: 0,
    DisableNameTagLOS: 0,
    ManualVehicleEngineAndLights: 0,
    SetSpawnInfoCount: 5,
    PlayerID: 7,
    ShowNameTags: 1,
    ShowPlayerMarkers: 1,
    SetWorldTime: 12,
    SetWeather: 1,
    SetGravity: 0.008,
    LanMode: 0,
    SetDeathDropAmount: 0,
    Instagib: 0,
    OnFootRate: 40,
    InCarRate: 40,
    WeaponRate: 30,
    Multiplier: 10,
    LagCompensation: 1,
    ServerName: "dev",
    VehicleModels: new Uint8Array(212),
    EnableVehicleFriendlyFire: 0,
  } as unknown as PlayerInit;
}

function newSession(): { wire: MockWire; session: SampSession; events: MenuEvent[] } {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: MenuEvent[] = [];
  session.onMenu((event) => events.push(event));
  return { wire, session, events };
}

/** A one-column menu as the server writes it (RowEnabled always 12 flags; column 1 unused). */
function menu(over: Partial<PlayerInitMenu> = {}): PlayerInitMenu {
  const items = ["Pistol", "Shotgun", "Armour"];
  return {
    MenuID: 3,
    HasTwoColumns: false,
    Title: "Gun shop",
    Position: { x: 120, y: 90 },
    Col1Width: 150,
    Col2Width: 0,
    MenuEnabled: true,
    RowEnabled: [true, true, true, true, true, true, true, true, true, true, true, true],
    ColumnHeaders: ["Item", ""],
    ColumnItemCount: [items.length, 0],
    MenuItems: [items, []],
    ...over,
  };
}

function rows(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `Row ${index}`);
}

function init(wire: MockWire, over: Partial<PlayerInitMenu> = {}): void {
  wire.incomingRpc(INIT, PlayerInitMenuCodec.encode!(menu(over)).toBytes());
}

function show(wire: MockWire, id: number): void {
  wire.incomingRpc(SHOW, PlayerShowMenuCodec.encode!({ MenuID: id }).toBytes());
}

function hide(wire: MockWire, id: number): void {
  wire.incomingRpc(HIDE, PlayerHideMenuCodec.encode!({ MenuID: id }).toBytes());
}

describe("session menus (RPC 76/77/78, replies 132/140) - negatives", () => {
  it("ignores a show for a menu id the server never initialised", () => {
    const { wire, session, events } = newSession();
    show(wire, 9);
    assert.equal(session.activeMenuOf(), null);
    assert.deepEqual(events, []);
    assert.ok(session.log.some((line) => line.includes("unknown menu 9")));
  });

  it("ignores a hide while no menu is shown and a hide for a different menu id", () => {
    const { wire, session, events } = newSession();
    hide(wire, 3);
    assert.equal(events.length, 0);
    init(wire);
    show(wire, 3);
    hide(wire, 4);
    assert.equal(session.activeMenuOf()?.id, 3);
    assert.deepEqual(events.map((event) => event.type), ["show"]);
  });

  it("sends nothing for select or exit while no menu is open", () => {
    const { wire, session } = newSession();
    assert.equal(session.selectMenuRow(0, 3), false);
    assert.equal(session.exitMenu(3), false);
    init(wire); // pooled but never shown
    assert.equal(session.selectMenuRow(0, 3), false);
    assert.equal(session.exitMenu(3), false);
    assert.deepEqual(wire.sentMenu(), []);
  });

  it("does not reply for a disabled row and keeps the menu open", () => {
    const { wire, session, events } = newSession();
    init(wire, { RowEnabled: [true, false, true, true, true, true, true, true, true, true, true, true] });
    show(wire, 3);
    assert.equal(session.selectMenuRow(1, 3), false);
    assert.deepEqual(wire.sentMenu(), []);
    assert.equal(session.activeMenuOf()?.id, 3);
    assert.deepEqual(events.map((event) => event.type), ["show"]);
  });

  it("does not reply for any row of a disabled menu, but ESC still exits", () => {
    const { wire, session } = newSession();
    init(wire, { MenuEnabled: false });
    show(wire, 3);
    assert.equal(session.selectMenuRow(0, 3), false);
    assert.deepEqual(wire.sentMenu(), []);
    assert.equal(session.exitMenu(3), true);
    assert.equal(wire.sentMenu().length, 1);
  });

  it("does not reply for an out-of-range, negative or non-integer row", () => {
    const { wire, session } = newSession();
    init(wire); // 3 rows
    show(wire, 3);
    for (const row of [3, 12, 255, 256, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(session.selectMenuRow(row, 3), false, `row ${row}`);
    }
    assert.deepEqual(wire.sentMenu(), []);
    assert.equal(session.activeMenuOf()?.id, 3);
  });

  it("rejects a menu with more than 12 rows in column 0 or column 1 (open.mp MAX_MENU_ITEMS)", () => {
    const { wire, session } = newSession();
    init(wire, { MenuID: 1, ColumnItemCount: [13, 0], MenuItems: [rows(13), []] });
    init(wire, {
      MenuID: 2,
      HasTwoColumns: true,
      Col2Width: 80,
      ColumnHeaders: ["A", "B"],
      ColumnItemCount: [2, 13],
      MenuItems: [rows(2), rows(13)],
    });
    show(wire, 1);
    show(wire, 2);
    assert.equal(session.activeMenuOf(), null);
  });

  it("rejects INVALID_MENU_ID (255) and a truncated init body", () => {
    const { wire, session } = newSession();
    init(wire, { MenuID: 255 });
    show(wire, 255);
    const full = PlayerInitMenuCodec.encode!(menu()).toBytes();
    wire.incomingRpc(INIT, full.subarray(0, 30));
    wire.incomingRpc(SHOW, new Uint8Array(0));
    wire.incomingRpc(HIDE, new Uint8Array(0));
    assert.equal(session.activeMenuOf(), null);
  });

  it("drops a select or exit that answers a menu the server has since replaced (replace-within-latency race)", () => {
    const { wire, session, events } = newSession();
    init(wire, { MenuID: 3, Title: "A" });
    init(wire, { MenuID: 4, Title: "B" });
    show(wire, 3);
    show(wire, 4); // the server replaced A with B before the player's reply for A arrived
    assert.equal(session.selectMenuRow(1, 3), false);
    assert.equal(session.exitMenu(3), false);
    assert.deepEqual(wire.sentMenu(), []);
    assert.equal(session.activeMenuOf()?.id, 4);
    assert.deepEqual(events.map((event) => event.type), ["show", "show"]);
  });

  it("replies to ESC exactly once per shown menu", () => {
    const { wire, session, events } = newSession();
    init(wire);
    show(wire, 3);
    assert.equal(session.exitMenu(3), true);
    assert.equal(session.exitMenu(3), false);
    assert.equal(wire.sentMenu().length, 1);
    assert.deepEqual(events.map((event) => event.type), ["show", "hide"]);
  });

  it("ignores a late server hide after our own select closed the menu", () => {
    const { wire, session, events } = newSession();
    init(wire);
    show(wire, 3);
    assert.equal(session.selectMenuRow(0, 3), true);
    hide(wire, 3);
    assert.equal(session.selectMenuRow(0, 3), false);
    assert.equal(wire.sentMenu().length, 1);
    assert.deepEqual(events.map((event) => event.type), ["show", "hide"]);
  });

  it("a new PlayerInit (reconnect) clears the pool and closes the open menu", () => {
    const { wire, session, events } = newSession();
    init(wire);
    show(wire, 3);
    wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
    assert.equal(session.activeMenuOf(), null);
    assert.deepEqual(events.map((event) => event.type), ["show", "hide"]);
    show(wire, 3); // the pooled menu is gone: unknown id
    assert.equal(session.activeMenuOf(), null);
    assert.equal(session.exitMenu(3), false);
    session.stop();
  });

  it("stop() closes the open menu and forgets the pool", () => {
    const { wire, session, events } = newSession();
    init(wire);
    show(wire, 3);
    session.stop();
    assert.equal(session.activeMenuOf(), null);
    assert.deepEqual(events.map((event) => event.type), ["show", "hide"]);
    show(wire, 3);
    assert.equal(session.activeMenuOf(), null);
  });

  it("stops delivering events after unsubscribe", () => {
    const { wire, session } = newSession();
    const seen: MenuEvent[] = [];
    const off = session.onMenu((event) => seen.push(event));
    off();
    init(wire);
    show(wire, 3);
    assert.deepEqual(seen, []);
  });
});

describe("session menus (RPC 76/77/78, replies 132/140) - positives", () => {
  it("shows a pooled one-column menu with its title, header, position, width and rows", () => {
    const { wire, session, events } = newSession();
    init(wire, { RowEnabled: [true, false, true, true, true, true, true, true, true, true, true, true] });
    assert.equal(events.length, 0); // init alone shows nothing
    show(wire, 3);
    assert.deepEqual(session.activeMenuOf(), {
      id: 3,
      title: "Gun shop",
      position: { x: 120, y: 90 },
      widths: [150],
      headers: ["Item"],
      enabled: true,
      rows: [
        { cells: ["Pistol"], enabled: true },
        { cells: ["Shotgun"], enabled: false },
        { cells: ["Armour"], enabled: true },
      ],
    });
    assert.deepEqual(events, [{ type: "show", menu: session.activeMenuOf()! }]);
  });

  it("builds two columns, follows the column-0 row count and blanks a missing second cell", () => {
    const { wire, session } = newSession();
    init(wire, {
      HasTwoColumns: true,
      Col2Width: 60,
      ColumnHeaders: ["Item", "Price"],
      ColumnItemCount: [3, 2],
      MenuItems: [["Pistol", "Shotgun", "Armour"], ["$100", "$300"]],
    });
    show(wire, 3);
    const active = session.activeMenuOf()!;
    assert.deepEqual(active.widths, [150, 60]);
    assert.deepEqual(active.headers, ["Item", "Price"]);
    assert.deepEqual(active.rows.map((row) => row.cells), [["Pistol", "$100"], ["Shotgun", "$300"], ["Armour", ""]]);
  });

  it("accepts the 12-row wire limit", () => {
    const { wire, session } = newSession();
    init(wire, { ColumnItemCount: [12, 0], MenuItems: [rows(12), []] });
    show(wire, 3);
    assert.equal(session.activeMenuOf()?.rows.length, 12);
    assert.equal(session.selectMenuRow(11, 3), true);
  });

  it("sends RPC 132 with the one-byte row and closes the menu", () => {
    const { wire, session, events } = newSession();
    init(wire);
    show(wire, 3);
    assert.equal(session.selectMenuRow(2, 3), true);
    assert.deepEqual(wire.sentMenu().map(([id, body]) => [id, [...body]]), [[SELECT_ROW, [2]]]);
    assert.equal(session.activeMenuOf(), null);
    assert.deepEqual(events.map((event) => event.type), ["show", "hide"]);
  });

  it("sends RPC 140 with an empty body on ESC", () => {
    const { wire, session } = newSession();
    init(wire);
    show(wire, 3);
    session.exitMenu(3);
    assert.deepEqual(wire.sentMenu().map(([id, body]) => [id, body.length]), [[EXIT, 0]]);
  });

  it("closes on the server's RPC 78 for the active menu without sending a reply", () => {
    const { wire, session, events } = newSession();
    init(wire);
    show(wire, 3);
    hide(wire, 3);
    assert.equal(session.activeMenuOf(), null);
    assert.deepEqual(events.map((event) => event.type), ["show", "hide"]);
    assert.deepEqual(wire.sentMenu(), []);
  });

  it("replaces the open menu when the server shows another one (no exit reply for the old one)", () => {
    const { wire, session, events } = newSession();
    init(wire, { MenuID: 3 });
    init(wire, { MenuID: 4, Title: "Bank" });
    show(wire, 3);
    show(wire, 4);
    assert.equal(session.activeMenuOf()?.title, "Bank");
    assert.equal(events.length, 2);
    assert.deepEqual(wire.sentMenu(), []);
  });

  it("after a replace, a select for the NEW menu sends the new menu's row", () => {
    const { wire, session } = newSession();
    init(wire, { MenuID: 3 });
    init(wire, { MenuID: 4, ColumnItemCount: [2, 0], MenuItems: [["Bank", "Exit"], []] });
    show(wire, 3);
    show(wire, 4);
    assert.equal(session.selectMenuRow(1, 4), true);
    assert.deepEqual(wire.sentMenu().map(([id, body]) => [id, [...body]]), [[SELECT_ROW, [1]]]);
  });

  it("showing the open menu again keeps it active: one more show event, no exit, one reply possible", () => {
    const { wire, session, events } = newSession();
    init(wire);
    show(wire, 3);
    show(wire, 3);
    assert.deepEqual(events.map((event) => event.type), ["show", "show"]);
    assert.deepEqual(wire.sentMenu(), []);
    assert.equal(session.selectMenuRow(0, 3), true);
    assert.equal(session.selectMenuRow(0, 3), false);
    assert.equal(wire.sentMenu().length, 1);
  });

  it("decodes a body laid out byte by byte from the open.mp C++ struct (not our encoder), two uneven columns", () => {
    const { wire, session } = newSession();
    // menu.hpp PlayerInitMenu::write: u8 id, u32 twoColumns, 32B title, vec2, f32 col1, f32 col2 (two columns only),
    // u32 menuEnabled, 12 x u32 rowEnabled, [32B header, u8 count, count x 32B] per column.
    const bytes: number[] = [];
    const u32 = (value: number): void => {
      bytes.push(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff);
    };
    const f32 = (value: number): void => {
      const view = new DataView(new ArrayBuffer(4));
      view.setFloat32(0, value, true);
      for (let index = 0; index < 4; index++) bytes.push(view.getUint8(index));
    };
    const fixed32 = (text: string): void => {
      const field = new Array<number>(32).fill(0);
      for (let index = 0; index < text.length; index++) field[index] = text.charCodeAt(index);
      bytes.push(...field);
    };
    bytes.push(7); // MenuID
    u32(1); // HasTwoColumns
    fixed32("Weapons");
    f32(210.5); // Position.x
    f32(95.25); // Position.y
    f32(140); // Col1Width
    f32(55); // Col2Width
    u32(1); // MenuEnabled
    for (let row = 0; row < 12; row++) u32(row === 1 ? 0 : 1); // RowEnabled: only row 1 disabled
    fixed32("Item");
    bytes.push(3);
    fixed32("Pistol");
    fixed32("Shotgun");
    fixed32("Uzi");
    fixed32("Price");
    bytes.push(2); // column 1 has only two cells
    fixed32("$100");
    fixed32("$250");
    wire.incomingRpc(INIT, Uint8Array.from(bytes));
    wire.incomingRpc(SHOW, Uint8Array.of(7));
    assert.deepEqual(session.activeMenuOf(), {
      id: 7,
      title: "Weapons",
      position: { x: 210.5, y: 95.25 },
      widths: [140, 55],
      headers: ["Item", "Price"],
      enabled: true,
      rows: [
        { cells: ["Pistol", "$100"], enabled: true },
        { cells: ["Shotgun", "$250"], enabled: false },
        { cells: ["Uzi", ""], enabled: true },
      ],
    });
  });

  it("decodes CP1251 title, header and cells through the session text path", () => {
    const { wire, session } = newSession();
    // "Оружие" / "Пистолет" as CP1251 bytes read as latin1 by the frozen codec: the session's fromWire restores them.
    const cp1251 = (...codes: number[]): string => String.fromCharCode(...codes);
    const title = cp1251(0xce, 0xf0, 0xf3, 0xe6, 0xe8, 0xe5);
    const pistol = cp1251(0xcf, 0xe8, 0xf1, 0xf2, 0xee, 0xeb, 0xe5, 0xf2);
    init(wire, { Title: title, ColumnHeaders: [title, ""], ColumnItemCount: [1, 0], MenuItems: [[pistol], []] });
    show(wire, 3);
    const active = session.activeMenuOf()!;
    assert.equal(active.title, "Оружие");
    assert.equal(active.headers[0], "Оружие");
    assert.equal(active.rows[0]!.cells[0], "Пистолет");
  });

  it("re-emits show when the server re-initialises the menu that is open", () => {
    const { wire, session, events } = newSession();
    init(wire);
    show(wire, 3);
    init(wire, { Title: "Gun shop 2" });
    assert.equal(session.activeMenuOf()?.title, "Gun shop 2");
    assert.deepEqual(events.map((event) => event.type), ["show", "show"]);
  });

  it("reads only the id byte of a show body that carries trailing bytes", () => {
    const { wire, session } = newSession();
    init(wire);
    const bs = new BitStream();
    bs.writeU8(3);
    bs.writeU8(0);
    wire.incomingRpc(SHOW, bs.toBytes());
    assert.equal(session.activeMenuOf()?.id, 3);
  });
});
