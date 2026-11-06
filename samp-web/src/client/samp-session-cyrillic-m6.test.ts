import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BitStream, colour } from "../netcode/bitstream.js";
import {
  CreateObjectCodec,
  ObjectMaterialType,
  OnPlayerDialogResponseCodec,
  PlayerChatMessageCodec,
  PlayerInitCodec,
  PlayerInitMenuCodec,
  PlayerJoinCodec,
  PlayerRequestChatMessageCodec,
  PlayerShowMenuCodec,
  PlayerShowTextDrawCodec,
  PlayerShowTextLabelCodec,
  PlayerTextDrawSetStringCodec,
  SendClientMessageCodec,
  SendGameTextCodec,
  SetPlayerChatBubbleCodec,
  SetPlayerNameCodec,
  SetVehiclePlateCodec,
  ShowDialogCodec,
} from "../netcode/index.js";
import type { PlayerInit, PlayerInitMenu, PlayerShowTextDraw } from "../netcode/index.js";
import type { TextEncoding } from "./cp1251.js";
import {
  M6_CRIMEGTA_CHAT_HEX,
  M6_CRIMEGTA_CHAT_TEXT,
  M6_DIALOG,
  M6_GAMETEXT,
  M6_JOIN_NAMES_EXPECTED_AUTO,
  M6_JOIN_NAMES_HEX,
  M6_PLAYER_NAMES_DECODED,
  M6_PLAYER_NAMES_HEX,
} from "./m6-cyrillic-fixtures.js";
import { encodePlayerConnect, SampSession, type SampWire, type TextdrawEvent } from "./samp-session.js";

/**
 * End-to-end check with the REAL bytes of the recorded Russian servers (Absolute DM Play, CrimeGTA Roleplay):
 * every string path of the session in auto mode (the default) and with a forced Windows-1251, plus the
 * reverse (typed Unicode -> the exact recorded bytes). The hex comes from m6-cyrillic-fixtures.ts.
 */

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
  lastRpc(id: number): Uint8Array {
    const hit = this.sentRpcs.filter(([rpcId]) => rpcId === id).at(-1);
    assert.ok(hit, `no RPC ${id} sent`);
    return hit[1];
  }
}

/** Hex of wire bytes -> the one-char-per-byte string the frozen decoder hands the session. */
function wireOf(hex: string): string {
  return String.fromCharCode(...(hex.match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16)));
}

function hexOf(wire: string): string {
  return [...wire].map((ch) => ch.charCodeAt(0).toString(16).padStart(2, "0")).join("");
}

function newSession(textEncoding?: TextEncoding): { wire: MockWire; session: SampSession } {
  const wire = new MockWire();
  return { wire, session: new SampSession(wire, { name: "webclient", token: 42, textEncoding }) };
}

function join(wire: MockWire, id: number, nameWire: string): void {
  wire.incomingRpc(137, PlayerJoinCodec.encode!({ PlayerID: id, Col: colour(0, 255, 0), IsNPC: 0, Name: nameWire }).toBytes());
}

function draw(text: string): PlayerShowTextDraw {
  return {
    PlayerTextDraw: false, TextDrawID: 12, UseBox: false, Alignment: 2, Proportional: true,
    LetterSize: { x: 0.5, y: 1 }, LetterColour: { a: 0xff, b: 0x34, g: 0x16, r: 0x9c }, TextSize: { x: 200, y: 20 },
    BoxColour: { a: 0x80, b: 0, g: 0, r: 0 }, Shadow: 1, Outline: 2, BackgroundColour: { a: 0xff, b: 0, g: 0, r: 0 },
    Style: 2, Selectable: false, Position: { x: 500, y: 150 }, Model: 0, Rotation: { x: 0, y: 0, z: 0 }, Zoom: 1,
    Color1: -1, Color2: -1, Text: text,
  };
}

function init(serverName: string): PlayerInit {
  return {
    EnableZoneNames: 0, UsePlayerPedAnims: 0, AllowInteriorWeapons: 0, UseLimitGlobalChatRadius: 0,
    LimitGlobalChatRadius: 200, EnableStuntBonus: 0, SetNameTagDrawDistance: 70, DisableInteriorEnterExits: 0,
    DisableNameTagLOS: 0, ManualVehicleEngineAndLights: 0, SetSpawnInfoCount: 5, PlayerID: 7, ShowNameTags: 1,
    ShowPlayerMarkers: 1, SetWorldTime: 12, SetWeather: 1, SetGravity: 0.008, LanMode: 0, SetDeathDropAmount: 0,
    Instagib: 0, OnFootRate: 40, InCarRate: 40, WeaponRate: 30, Multiplier: 10, LagCompensation: 1,
    ServerName: serverName, VehicleModels: new Uint8Array(212), EnableVehicleFriendlyFire: 0,
  } as unknown as PlayerInit;
}

function menuOf(title: string, header: string, cells: string[]): PlayerInitMenu {
  return {
    MenuID: 3, HasTwoColumns: false, Title: title, Position: { x: 120, y: 90 }, Col1Width: 150, Col2Width: 0,
    MenuEnabled: true, RowEnabled: Array.from({ length: 12 }, () => true), ColumnHeaders: [header, ""],
    ColumnItemCount: [cells.length, 0], MenuItems: [cells, []],
  };
}

describe("m6 real bytes, negatives (nothing Latin changes, wrong modes, ambiguity stays deterministic)", () => {
  it("leaves the recorded ASCII game text and the Latin join names byte-identical in every mode", () => {
    for (const mode of ["auto", "windows-1251", "windows-1252"] as const) {
      const { wire, session } = newSession(mode);
      const texts: string[] = [];
      session.onGameText((event) => texts.push(event.Text));
      wire.incomingRpc(73, SendGameTextCodec.encode!({ Style: 3, Time: 3000, Text: M6_GAMETEXT }).toBytes());
      assert.deepEqual(texts, [M6_GAMETEXT]);
      join(wire, 1, wireOf(M6_JOIN_NAMES_HEX[0]!));
      join(wire, 2, wireOf(M6_JOIN_NAMES_HEX[2]!));
      assert.deepEqual(session.playerBoard().map((p) => p.name), ["hotknife", "intellekt"]);
    }
  });

  it("forced windows-1252 on the Absolute DM login dialog shows the recorded mojibake (what a wrong forced mode costs)", () => {
    const { wire, session } = newSession("windows-1252");
    wire.incomingRpc(61, ShowDialogCodec.encode!({ ID: 2, Style: 1, Title: wireOf(M6_DIALOG.title), FirstButton: wireOf(M6_DIALOG.buttons[0]!), SecondButton: wireOf(M6_DIALOG.buttons[1]!), Body: wireOf(M6_DIALOG.body) }).toBytes());
    assert.equal(session.currentDialog()?.Title, "{E1DFFF}Ðåãèñòðàöèÿ"); // identical to the logTail line the probe recorded
  });

  it("keeps the ambiguous homoglyph name 'R\\xE0v\\xE5n' deterministic: auto reads it as CP1252 and sends the same bytes back", () => {
    const { wire, session } = newSession();
    join(wire, 40, wireOf("52e076e56e"));
    const name = session.playerBoard().find((p) => p.id === 40)!.name;
    assert.equal(name, "Ràvån");
    session.chat(`/pm ${name} hi`);
    const cmd = new BitStream(wire.lastRpc(50));
    const len = cmd.readU32()!;
    assert.equal(hexOf(String.fromCharCode(...cmd.readBits(len << 3, true)!.subarray(0, len))), "2f706d20" + "52e076e56e" + "206869");
  });

  it("does not throw or invent text for truncated RPC bodies of every string path", () => {
    const { wire, session } = newSession();
    for (const id of [11, 36, 59, 61, 73, 76, 84, 93, 101, 105, 123, 134, 137, 139, 44]) wire.incomingRpc(id, new Uint8Array([0xd0]));
    assert.equal(session.currentDialog(), null);
    assert.equal(session.playerBoard().length, 0);
  });
});

describe("m6 real bytes, inbound (every string path decodes to the recorded Cyrillic in auto mode)", () => {
  it("decodes the Absolute DM registration dialog (title, buttons, body with colour tags) and logs the Cyrillic title", () => {
    for (const mode of ["auto", "windows-1251"] as const) {
      const { wire, session } = newSession(mode);
      wire.incomingRpc(61, ShowDialogCodec.encode!({ ID: M6_DIALOG.id, Style: M6_DIALOG.style, Title: wireOf(M6_DIALOG.title), FirstButton: wireOf(M6_DIALOG.buttons[0]!), SecondButton: wireOf(M6_DIALOG.buttons[1]!), Body: wireOf(M6_DIALOG.body) }).toBytes());
      const dialog = session.currentDialog()!;
      assert.equal(dialog.Title, M6_DIALOG.titleText);
      assert.equal(dialog.FirstButton, M6_DIALOG.buttonText[0]);
      assert.equal(dialog.SecondButton, M6_DIALOG.buttonText[1]);
      assert.equal(dialog.Body, M6_DIALOG.bodyText);
      assert.ok(session.log.includes(`dialog 2 style=1 "${M6_DIALOG.titleText}"`));
    }
  });

  it("decodes LIST and TABLIST rows of that dialog line by line (colour tags and tabs kept)", () => {
    const { wire, session } = newSession();
    const rows = M6_DIALOG.bodyText.split("\n").filter((line) => line !== "");
    const wireBody = wireOf(M6_DIALOG.body).split("\n").filter((line) => line !== "").join("\n");
    wire.incomingRpc(61, ShowDialogCodec.encode!({ ID: 3, Style: 2, Title: wireOf(M6_DIALOG.title), FirstButton: "OK", SecondButton: "", Body: wireBody }).toBytes());
    assert.deepEqual(session.currentDialog()!.Body.split("\n"), rows);
    const tabBody = wireOf(M6_DIALOG.buttons[0]!) + "\t" + wireOf(M6_DIALOG.buttons[1]!) + "\n" + wireOf(M6_DIALOG.buttons[1]!) + "\t{FFFF00}" + wireOf(M6_DIALOG.buttons[0]!);
    wire.incomingRpc(61, ShowDialogCodec.encode!({ ID: 4, Style: 5, Title: "t", FirstButton: "OK", SecondButton: "", Body: tabBody }).toBytes());
    assert.equal(session.currentDialog()!.Body, "Далее\tОпции\nОпции\t{FFFF00}Далее");
  });

  it("decodes the four recorded CrimeGTA chat lines (SendClientMessage) and chat from a Cyrillic-named sender", () => {
    const { wire, session } = newSession();
    const lines: string[] = [];
    session.onChat((message) => lines.push(message.text));
    for (const hex of M6_CRIMEGTA_CHAT_HEX) wire.incomingRpc(93, SendClientMessageCodec.encode!({ Message: `{FFFF00}${wireOf(hex)}`, Col: colour(255, 128, 0, 255) }).toBytes());
    assert.deepEqual(lines, M6_CRIMEGTA_CHAT_TEXT.map((text) => `{FFFF00}${text}`));

    join(wire, 7, wireOf(M6_PLAYER_NAMES_HEX[7]!));
    wire.incomingRpc(101, PlayerChatMessageCodec.encode!({ PlayerID: 7, message: wireOf(M6_CRIMEGTA_CHAT_HEX[0]!) }).toBytes());
    assert.equal(lines.at(-1), `${M6_PLAYER_NAMES_DECODED[7]}: ${M6_CRIMEGTA_CHAT_TEXT[0]}`);
  });

  it("decodes every recorded join name (scoreboard pool, log) incl. Cyrillic, bracket and digit names", () => {
    const { wire, session } = newSession();
    M6_JOIN_NAMES_HEX.forEach((hex, index) => join(wire, 30 + index, wireOf(hex)));
    assert.deepEqual(session.playerBoard().map((p) => p.name), M6_JOIN_NAMES_EXPECTED_AUTO);
    assert.ok(session.log.includes('player join 31 "мотвейка"'));
    assert.ok(session.log.includes('player join 33 "Джеф_Коста"'));
    assert.ok(session.log.includes('player join 34 "90236пубды"'));
  });

  it("decodes the recorded player list (Cyrillic nicknames next to ASCII ones) and renames (RPC 11)", () => {
    const { wire, session } = newSession();
    M6_PLAYER_NAMES_HEX.forEach((hex, index) => join(wire, index, wireOf(hex)));
    assert.deepEqual(session.playerBoard().map((p) => p.name), M6_PLAYER_NAMES_DECODED);
    wire.incomingRpc(11, SetPlayerNameCodec.encode!({ PlayerID: 0, Name: wireOf(M6_PLAYER_NAMES_HEX[11]!), Success: 1 }).toBytes());
    assert.equal(session.playerBoard().find((p) => p.id === 0)!.name, "Живчик");
    assert.ok(session.log.includes('player 0 renamed "Живчик"'));
  });

  it("decodes textdraw text, textdraw updates, 3D labels, game text, chat bubbles, plates, object text and the server name", () => {
    const { wire, session } = newSession();
    const title = wireOf(M6_DIALOG.title);
    const body = wireOf(M6_DIALOG.buttons[0]!);
    const events: TextdrawEvent[] = [];
    session.onTextdraw((event) => events.push(event));
    wire.incomingRpc(134, PlayerShowTextDrawCodec.encode!(draw(`~r~${body}~w~ ${wireOf(M6_CRIMEGTA_CHAT_HEX[0]!)}`)).toBytes());
    wire.incomingRpc(105, PlayerTextDrawSetStringCodec.encode!({ PlayerTextDraw: false, TextDrawID: 12, Text: title }).toBytes());
    assert.equal(events[0]!.type === "show" && events[0]!.data.Text, `~r~Далее~w~ ${M6_CRIMEGTA_CHAT_TEXT[0]}`);
    assert.equal(events[1]!.type === "setString" && events[1]!.data.Text, M6_DIALOG.titleText);

    wire.incomingRpc(36, PlayerShowTextLabelCodec.encode!({
      PlayerTextLabel: false, TextLabelID: 3, Col: colour(0, 255, 0, 0xaa), Position: { x: 1, y: 2, z: 3 },
      DrawDistance: 200, LOS: true, PlayerAttachID: 0xffff, VehicleAttachID: 0xffff, Text: title,
    }).toBytes());
    assert.equal([...session.textLabelsOf().values()][0]!.Text, M6_DIALOG.titleText);

    const gameText: string[] = [];
    session.onGameText((event) => gameText.push(event.Text));
    wire.incomingRpc(73, SendGameTextCodec.encode!({ Style: 3, Time: 3000, Text: `~y~${body}~n~~w~${wireOf(M6_DIALOG.buttons[1]!)}` }).toBytes());
    assert.deepEqual(gameText, ["~y~Далее~n~~w~Опции"]);

    const bubbles: string[] = [];
    session.onChatBubble((event) => bubbles.push(event.Text));
    wire.incomingRpc(59, SetPlayerChatBubbleCodec.encode!({ PlayerID: 3, Col: { r: 255, g: 255, b: 0, a: 255 }, DrawDistance: 50, ExpireTime: 5000, Text: body }).toBytes());
    assert.deepEqual(bubbles, ["Далее"]);

    const plates: string[] = [];
    session.onVehicleEvent((event) => event.type === "plate" && plates.push(event.data.plate));
    wire.incomingRpc(123, SetVehiclePlateCodec.encode!({ VehicleID: 9, plate: wireOf(M6_JOIN_NAMES_HEX[4]!) }).toBytes());
    assert.deepEqual(plates, ["90236пубды"]);

    wire.incomingRpc(139, PlayerInitCodec.encode!(init(wireOf(M6_JOIN_NAMES_HEX[3]!))).toBytes());
    assert.equal(session.init?.ServerName, "Джеф_Коста");

    const materials: string[] = [];
    session.onWorldEvent((event) => event.type === "objectCreate" && materials.push(event.data.Materials[0]!.textOrTXD));
    wire.incomingRpc(44, CreateObjectCodec.encode!({
      ObjectID: 5, ModelID: 19353, Position: { x: 0, y: 0, z: 0 }, Rotation: { x: 0, y: 0, z: 0 }, DrawDistance: 300,
      CameraCollision: true, AttachmentData: { type: 0, ID: 0xffff, offset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, syncRotation: false } as never,
      Materials: [{
        used: true, type: ObjectMaterialType.Text, model: 0, materialSize: 50, fontSize: 24, alignment: 1, bold: true,
        materialColour: colour(0, 0, 0, 0), fontColour: colour(255, 255, 255, 255), backgroundColour: colour(0, 0, 0, 255),
        textOrTXD: title, fontOrTexture: "Arial",
      }], MaterialsCount: 1, isDL: false,
    }).toBytes());
    assert.deepEqual(materials, [M6_DIALOG.titleText]);
  });

  it("decodes menu (RPC 76) title, column header and cells", () => {
    const { wire, session } = newSession();
    const word = (index: number): string => wireOf(M6_DIALOG.buttons[index]!);
    wire.incomingRpc(76, PlayerInitMenuCodec.encode!(menuOf(word(0), word(1), [word(0), wireOf(M6_JOIN_NAMES_HEX[4]!)])).toBytes());
    wire.incomingRpc(77, PlayerShowMenuCodec.encode!({ MenuID: 3 }).toBytes());
    const active = session.activeMenuOf()!;
    assert.equal(active.title, "Далее");
    assert.equal(active.headers[0], "Опции");
    assert.deepEqual(active.rows.map((row) => row.cells[0]), ["Далее", "90236пубды"]);
  });

  it("lets a Russian line keep its Cyrillic around the real homoglyph name bytes (52 E0 76 E5 6E)", () => {
    const { wire, session } = newSession();
    const lines: string[] = [];
    session.onChat((message) => lines.push(message.text));
    const line = wireOf(M6_CRIMEGTA_CHAT_HEX[0]!).replace("...", " ") + wireOf("52e076e56e");
    wire.incomingRpc(93, SendClientMessageCodec.encode!({ Message: line, Col: colour(255, 255, 255, 255) }).toBytes());
    assert.deepEqual(lines, ["Пожалуйста подождите Ràvån"]);
  });
});

describe("m6 real bytes, outbound (typed Unicode -> the exact recorded wire bytes)", () => {
  it("sends each recorded Russian chat line as the recorded bytes (RPC 101) and /commands (RPC 50)", () => {
    const { wire, session } = newSession();
    M6_CRIMEGTA_CHAT_TEXT.forEach((text, index) => {
      session.chat(text);
      assert.equal(hexOf(PlayerRequestChatMessageCodec.decode!(new BitStream(wire.lastRpc(101)))!.message), M6_CRIMEGTA_CHAT_HEX[index]);
    });
    session.chat(`/me ${M6_DIALOG.buttonText[0]}`);
    const cmd = new BitStream(wire.lastRpc(50));
    const len = cmd.readU32()!;
    assert.equal(hexOf(String.fromCharCode(...cmd.readBits(len << 3, true)!.subarray(0, len))), "2f6d6520" + M6_DIALOG.buttons[0]);
  });

  it("sends the typed password / input of the registration dialog and a Cyrillic nickname as CP1251 bytes", () => {
    const { wire, session } = newSession();
    wire.incomingRpc(61, ShowDialogCodec.encode!({ ID: 2, Style: 1, Title: wireOf(M6_DIALOG.title), FirstButton: "OK", SecondButton: "", Body: "b" }).toBytes());
    session.respondDialog(1, -1, M6_DIALOG.buttonText[1]!);
    const reply = OnPlayerDialogResponseCodec.decode!(new BitStream(wire.lastRpc(62)))!;
    assert.equal(hexOf(reply.Text), M6_DIALOG.buttons[1]);

    for (const [index, hex] of M6_JOIN_NAMES_HEX.entries()) {
      const name = M6_JOIN_NAMES_EXPECTED_AUTO[index]!;
      if (name === "Ràvån") continue; // Latin-1 spelling: sent as CP1252, same bytes by construction (see negatives)
      const connect = new BitStream(encodePlayerConnect({ name, token: 1 }));
      connect.readU32();
      connect.readU8();
      assert.equal(hexOf(connect.readDynStr8()!), hex, name);
    }
  });
});
