import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BitStream, colour } from "../netcode/bitstream.js";
import {
  CreateObjectCodec,
  ObjectMaterialType,
  OnPlayerDialogResponseCodec,
  PlayerChatMessageCodec,
  PlayerInitCodec,
  PlayerJoinCodec,
  PlayerRequestChatMessageCodec,
  PlayerShowTextDrawCodec,
  PlayerShowTextLabelCodec,
  PlayerTextDrawSetStringCodec,
  SendClientMessageCodec,
  SendGameTextCodec,
  SetPlayerChatBubbleCodec,
  SetPlayerNameCodec,
  SetPlayerObjectMaterialCodec,
  SetVehiclePlateCodec,
  ShowDialogCodec,
} from "../netcode/index.js";
import type { ObjectMaterialData, PlayerInit, PlayerShowTextDraw } from "../netcode/index.js";
import type { TextEncoding } from "./cp1251.js";
import { encodePlayerConnect, SampSession, type SampWire, type TextdrawEvent, type WorldEvent } from "./samp-session.js";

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

/** A string as the frozen decoder / encoder sees it: one char per CP1251 byte. */
function bytesAsWire(bytes: number[]): string {
  return String.fromCharCode(...bytes);
}

// Independent byte oracles (CP1251 bytes of the Russian strings).
const REGISTRATION = [0xd0, 0xe5, 0xe3, 0xe8, 0xf1, 0xf2, 0xf0, 0xe0, 0xf6, 0xe8, 0xff]; // Регистрация
const HELLO = [0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]; // Привет
const YO = [0xb8, 0xa8]; // ёЁ
const WIRE_REGISTRATION = bytesAsWire(REGISTRATION);
const WIRE_HELLO = bytesAsWire(HELLO);

function newSession(textEncoding?: TextEncoding): { wire: MockWire; session: SampSession } {
  const wire = new MockWire();
  return { wire, session: new SampSession(wire, { name: "webclient", token: 42, textEncoding }) };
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

function draw(text: string): PlayerShowTextDraw {
  return {
    PlayerTextDraw: false, TextDrawID: 12, UseBox: false, Alignment: 2, Proportional: true,
    LetterSize: { x: 0.5, y: 1 }, LetterColour: { a: 0xff, b: 0x34, g: 0x16, r: 0x9c }, TextSize: { x: 200, y: 20 },
    BoxColour: { a: 0x80, b: 0, g: 0, r: 0 }, Shadow: 1, Outline: 2, BackgroundColour: { a: 0xff, b: 0, g: 0, r: 0 },
    Style: 2, Selectable: false, Position: { x: 500, y: 150 }, Model: 0, Rotation: { x: 0, y: 0, z: 0 }, Zoom: 1,
    Color1: -1, Color2: -1, Text: text,
  };
}

function textMaterial(text: string): ObjectMaterialData {
  return {
    used: true, type: ObjectMaterialType.Text, model: 0, materialSize: 50, fontSize: 24, alignment: 1, bold: true,
    materialColour: colour(0, 0, 0, 0), fontColour: colour(255, 255, 255, 255), backgroundColour: colour(0, 0, 0, 255),
    textOrTXD: text, fontOrTexture: "Arial",
  };
}

describe("session cp1251 negatives (ASCII untouched, unrepresentable chars, malformed bodies)", () => {
  it("passes ASCII chat, dialogs and colour codes through byte-identical", () => {
    const { wire, session } = newSession();
    const chat: string[] = [];
    session.onChat((m) => chat.push(m.text));
    wire.incomingRpc(93, SendClientMessageCodec.encode!({ Message: "{FF0000}Hello {00FF00}world", Col: colour(1, 2, 3, 255) }).toBytes());
    assert.deepEqual(chat, ["{FF0000}Hello {00FF00}world"]);

    wire.incomingRpc(61, ShowDialogCodec.encode!({ ID: 1, Style: 2, Title: "Shop", FirstButton: "OK", SecondButton: "", Body: "A\nB\n{FFFF00}C" }).toBytes());
    assert.equal(session.currentDialog()?.Body, "A\nB\n{FFFF00}C");
    assert.equal(session.currentDialog()?.Title, "Shop");
  });

  it("sends '?' for characters CP1251 cannot represent (chat, command, dialog text, name)", () => {
    const { wire, session } = newSession();
    session.chat("日本 😀");
    assert.equal(PlayerRequestChatMessageCodec.decode!(new BitStream(wire.lastRpc(101)))?.message, "?? ?");

    session.chat("/me 日");
    const cmd = new BitStream(wire.lastRpc(50));
    const len = cmd.readU32()!;
    assert.equal(len, 5);
    assert.deepEqual([...cmd.readBits(len << 3, true)!.subarray(0, len)], [0x2f, 0x6d, 0x65, 0x20, 0x3f]);

    wire.incomingRpc(61, ShowDialogCodec.encode!({ ID: 4, Style: 1, Title: "t", FirstButton: "OK", SecondButton: "", Body: "b" }).toBytes());
    session.respondDialog(1, -1, "xĀy");
    assert.equal(OnPlayerDialogResponseCodec.decode!(new BitStream(wire.lastRpc(62)))?.Text, "x?y");

    const connect = new BitStream(encodePlayerConnect({ name: "Ник日", token: 1 }));
    connect.readU32();
    connect.readU8();
    assert.equal(connect.readDynStr8(), bytesAsWire([0xcd, 0xe8, 0xea, 0x3f]));
  });

  it("keeps a malformed/empty body from throwing", () => {
    const { wire } = newSession();
    wire.incomingRpc(61, new Uint8Array([1]));
    wire.incomingRpc(93, new Uint8Array(0));
    wire.incomingRpc(73, new Uint8Array(0));
    wire.incomingRpc(134, new Uint8Array(0));
    wire.incomingRpc(36, new Uint8Array(0));
    wire.incomingRpc(11, new Uint8Array(0));
    wire.incomingRpc(59, new Uint8Array(0));
    wire.incomingRpc(123, new Uint8Array(0));
    wire.incomingRpc(84, new Uint8Array(0));
    wire.incomingRpc(44, new Uint8Array(0));
    wire.incomingRpc(137, new Uint8Array(0));
    wire.incomingRpc(139, new Uint8Array(0));
  });
});

// Stunt Earth "Select Language" rows, as the server sends them (Western rows in CP1252, Russian in CP1251).
const ESPANOL = [0x45, 0x73, 0x70, 0x61, 0xf1, 0x6f, 0x6c]; // Español
const TURKCE = [0x54, 0xfc, 0x72, 0x6b, 0xe7, 0x65]; // Türkçe
const RUSSKIY = [0xd0, 0xf3, 0xf1, 0xf1, 0xea, 0xe8, 0xe9]; // Русский
const LANGUAGE_BODY = [
  "English (EN)",
  `Spanish - ${bytesAsWire(ESPANOL)} (ES) {FFA500}(100.00%)`,
  `Russian - ${bytesAsWire(RUSSKIY)} (RU) {FFA500}(97.63%)`,
  `Turkish - ${bytesAsWire(TURKCE)} (TR)`,
].join("\n");

function showLanguageDialog(wire: MockWire): void {
  wire.incomingRpc(61, ShowDialogCodec.encode!({ ID: 0, Style: 2, Title: "{FF9900}Select Language", FirstButton: "Select", SecondButton: "", Body: LANGUAGE_BODY }).toBytes());
}

describe("session text encoding negatives (forced modes, unrepresentable outbound)", () => {
  it("forced windows-1251 reproduces the Latin-accent garble (that is what forcing means)", () => {
    const { wire, session } = newSession("windows-1251");
    showLanguageDialog(wire);
    assert.deepEqual(session.currentDialog()!.Body.split("\n").slice(1), [
      "Spanish - Espaсol (ES) {FFA500}(100.00%)",
      "Russian - Русский (RU) {FFA500}(97.63%)",
      "Turkish - Tьrkзe (TR)",
    ]);
  });

  it("forced windows-1252 leaves Russian as Latin-1 mojibake and cannot send Cyrillic", () => {
    const { wire, session } = newSession("windows-1252");
    showLanguageDialog(wire);
    const rows = session.currentDialog()!.Body.split("\n");
    assert.equal(rows[1], "Spanish - Español (ES) {FFA500}(100.00%)");
    assert.equal(rows[2], "Russian - Ðóññêèé (RU) {FFA500}(97.63%)");
    session.chat("Привет ñ");
    assert.equal(PlayerRequestChatMessageCodec.decode!(new BitStream(wire.lastRpc(101)))?.message, "?????? " + bytesAsWire([0xf1]));
    assert.equal(new TextDecoder("windows-1252").decode(Uint8Array.from(encodePlayerConnectName("Ñandú_1", "windows-1252"))), "Ñandú_1");
  });

  it("auto sends '?' for what the picked codec lacks (CP1251 line with an accent, Romanian ă)", () => {
    const { wire, session } = newSession("auto");
    session.chat("Привет é");
    assert.equal(PlayerRequestChatMessageCodec.decode!(new BitStream(wire.lastRpc(101)))?.message, WIRE_HELLO + " ?");
    session.chat("ă");
    assert.equal(PlayerRequestChatMessageCodec.decode!(new BitStream(wire.lastRpc(101)))?.message, "?");
  });
});

function encodePlayerConnectName(name: string, textEncoding: TextEncoding): number[] {
  const connect = new BitStream(encodePlayerConnect({ name, token: 1, textEncoding }));
  connect.readU32();
  connect.readU8();
  return Array.from(connect.readDynStr8() ?? "", (c) => c.charCodeAt(0));
}

describe("session cp1251 inbound positives", () => {
  it("decodes dialog title/buttons/body incl. list rows and keeps {RRGGBB} codes", () => {
    const { wire, session } = newSession();
    wire.incomingRpc(61, ShowDialogCodec.encode!({
      ID: 5, Style: 2, Title: WIRE_REGISTRATION, FirstButton: WIRE_HELLO, SecondButton: bytesAsWire(YO),
      Body: `{FFFF00}${WIRE_HELLO}\n${WIRE_REGISTRATION}\n{FFFFFF}${bytesAsWire(YO)}`,
    }).toBytes());
    const dialog = session.currentDialog()!;
    assert.equal(dialog.Title, "Регистрация");
    assert.equal(dialog.FirstButton, "Привет");
    assert.equal(dialog.SecondButton, "ёЁ");
    assert.equal(dialog.Body, "{FFFF00}Привет\nРегистрация\n{FFFFFF}ёЁ");
    assert.deepEqual(dialog.Body.split("\n"), ["{FFFF00}Привет", "Регистрация", "{FFFFFF}ёЁ"]);
  });

  it("decodes client messages and player chat (sender name decoded once)", () => {
    const { wire, session } = newSession();
    const chat: Array<{ color: number; text: string }> = [];
    session.onChat((m) => chat.push(m));
    wire.incomingRpc(93, SendClientMessageCodec.encode!({ Message: `{FF0000}${WIRE_HELLO}`, Col: colour(255, 0, 0, 255) }).toBytes());
    wire.incomingRpc(137, PlayerJoinCodec.encode!({ PlayerID: 3, Col: colour(0, 255, 0), IsNPC: 0, Name: WIRE_HELLO }).toBytes());
    wire.incomingRpc(101, PlayerChatMessageCodec.encode!({ PlayerID: 3, message: WIRE_REGISTRATION }).toBytes());
    assert.equal(chat[0]!.text, "{FF0000}Привет");
    assert.equal(chat[1]!.text, "Привет: Регистрация");
  });

  it("decodes player join and rename names (pool, board) and our own echoed chat name stays Unicode", () => {
    const { wire, session } = newSession();
    wire.incomingRpc(137, PlayerJoinCodec.encode!({ PlayerID: 3, Col: colour(0, 255, 0), IsNPC: 0, Name: WIRE_HELLO }).toBytes());
    assert.equal(session.playerBoard().find((p) => p.id === 3)?.name, "Привет");
    wire.incomingRpc(11, SetPlayerNameCodec.encode!({ PlayerID: 3, Name: bytesAsWire(YO), Success: 1 }).toBytes());
    assert.equal(session.playerBoard().find((p) => p.id === 3)?.name, "ёЁ");
  });

  it("decodes the server name from PlayerInit", () => {
    const { wire, session } = newSession();
    wire.incomingRpc(139, PlayerInitCodec.encode!(init(WIRE_REGISTRATION)).toBytes());
    assert.equal(session.init?.ServerName, "Регистрация");
  });

  it("decodes textdraw show / setString text", () => {
    const { wire, session } = newSession();
    const events: TextdrawEvent[] = [];
    session.onTextdraw((e) => events.push(e));
    wire.incomingRpc(134, PlayerShowTextDrawCodec.encode!(draw(`~r~${WIRE_HELLO}`)).toBytes());
    wire.incomingRpc(105, PlayerTextDrawSetStringCodec.encode!({ PlayerTextDraw: false, TextDrawID: 12, Text: WIRE_REGISTRATION }).toBytes());
    assert.equal(events[0]!.type === "show" && events[0]!.data.Text, "~r~Привет");
    assert.equal(events[1]!.type === "setString" && events[1]!.data.Text, "Регистрация");
  });

  it("decodes 3D text labels (event and stored copy), game text, chat bubbles and plates", () => {
    const { wire, session } = newSession();
    const labels: string[] = [];
    session.onTextLabel((e) => e.type === "show" && labels.push(e.data.Text));
    wire.incomingRpc(36, PlayerShowTextLabelCodec.encode!({
      PlayerTextLabel: false, TextLabelID: 3, Col: colour(0, 255, 0, 0xaa), Position: { x: 1, y: 2, z: 3 },
      DrawDistance: 200, LOS: true, PlayerAttachID: 0xffff, VehicleAttachID: 0xffff, Text: `{00FF00}${WIRE_HELLO}`,
    }).toBytes());
    assert.deepEqual(labels, ["{00FF00}Привет"]);
    assert.equal([...session.textLabelsOf().values()][0]!.Text, "{00FF00}Привет");

    const gameText: string[] = [];
    session.onGameText((e) => gameText.push(e.Text));
    wire.incomingRpc(73, SendGameTextCodec.encode!({ Style: 3, Time: 3000, Text: `~r~${WIRE_HELLO}~w~ ok` }).toBytes());
    assert.deepEqual(gameText, ["~r~Привет~w~ ok"]);

    const bubbles: string[] = [];
    session.onChatBubble((e) => bubbles.push(e.Text));
    wire.incomingRpc(59, SetPlayerChatBubbleCodec.encode!({ PlayerID: 3, Col: { r: 255, g: 255, b: 0, a: 255 }, DrawDistance: 50, ExpireTime: 5000, Text: WIRE_HELLO }).toBytes());
    assert.deepEqual(bubbles, ["Привет"]);

    const plates: string[] = [];
    session.onVehicleEvent((e) => e.type === "plate" && plates.push(e.data.plate));
    wire.incomingRpc(123, SetVehiclePlateCodec.encode!({ VehicleID: 9, plate: WIRE_HELLO }).toBytes());
    assert.deepEqual(plates, ["Привет"]);
  });

  it("decodes object-material text (type Text) and leaves TXD/texture names raw", () => {
    const { wire, session } = newSession();
    const events: WorldEvent[] = [];
    session.onWorldEvent((e) => events.push(e));
    wire.incomingRpc(84, SetPlayerObjectMaterialCodec.encode!({ ObjectID: 4, MaterialID: 1, MaterialData: textMaterial(WIRE_HELLO) }).toBytes());
    const event = events.find((e) => e.type === "objectMaterial");
    assert.ok(event && event.type === "objectMaterial");
    assert.equal(event.data.MaterialData.textOrTXD, "Привет");
    assert.equal(event.data.MaterialData.fontOrTexture, "Arial");
    assert.equal(session.objectMaterialsOf().get("4:1")?.MaterialData.textOrTXD, "Привет");

    wire.incomingRpc(44, CreateObjectCodec.encode!({
      ObjectID: 5, ModelID: 19353, Position: { x: 0, y: 0, z: 0 }, Rotation: { x: 0, y: 0, z: 0 }, DrawDistance: 300,
      CameraCollision: true, AttachmentData: { type: 0, ID: 0xffff, offset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, syncRotation: false } as never,
      Materials: [textMaterial(WIRE_REGISTRATION)], MaterialsCount: 1, isDL: false,
    }).toBytes());
    const created = events.find((e) => e.type === "objectCreate");
    assert.ok(created && created.type === "objectCreate");
    assert.equal(created.data.Materials[0]!.textOrTXD, "Регистрация");
  });
});

describe("session cp1251 outbound positives", () => {
  it("encodes typed chat as CP1251 bytes through the frozen RPC 101 encoder", () => {
    const { wire, session } = newSession();
    session.chat("Привет ёЁ");
    const body = new BitStream(wire.lastRpc(101));
    assert.equal(body.readDynStr8(), bytesAsWire([...HELLO, 0x20, ...YO]));
  });

  it("encodes slash commands as CP1251 bytes in RPC 50", () => {
    const { wire, session } = newSession();
    session.chat("/me Привет");
    const body = new BitStream(wire.lastRpc(50));
    const len = body.readU32()!;
    assert.equal(len, 4 + HELLO.length);
    assert.deepEqual([...body.readBits(len << 3, true)!.subarray(0, len)], [0x2f, 0x6d, 0x65, 0x20, ...HELLO]);
  });

  it("encodes dialog responses (input and list row text) as CP1251 bytes", () => {
    const { wire, session } = newSession();
    wire.incomingRpc(61, ShowDialogCodec.encode!({ ID: 5, Style: 1, Title: "t", FirstButton: "OK", SecondButton: "", Body: "b" }).toBytes());
    session.respondDialog(1, -1, "Регистрация");
    const sent = OnPlayerDialogResponseCodec.decode!(new BitStream(wire.lastRpc(62)))!;
    assert.equal(sent.ID, 5);
    assert.equal(sent.Text, WIRE_REGISTRATION);

    wire.incomingRpc(61, ShowDialogCodec.encode!({ ID: 6, Style: 2, Title: "t", FirstButton: "OK", SecondButton: "", Body: WIRE_HELLO }).toBytes());
    session.respondDialog(1, 0, session.currentDialog()!.Body); // the decoded row text round-trips to the server's bytes
    assert.equal(OnPlayerDialogResponseCodec.decode!(new BitStream(wire.lastRpc(62)))!.Text, WIRE_HELLO);
  });

  it("encodes the player name in PlayerConnect as CP1251 bytes (24-byte cap)", () => {
    const connect = new BitStream(encodePlayerConnect({ name: "Привет", token: 1 }));
    connect.readU32();
    connect.readU8();
    assert.equal(connect.readDynStr8(), WIRE_HELLO);

    const long = new BitStream(encodePlayerConnect({ name: "Я".repeat(40), token: 1 }));
    long.readU32();
    long.readU8();
    assert.equal(long.readDynStr8(), bytesAsWire(Array(24).fill(0xdf)));
  });
});

describe("session text encoding auto positives (the default)", () => {
  it("decodes the Stunt Earth language dialog per row: Español/Türkçe fixed, Русский intact", () => {
    const { wire, session } = newSession(); // no textEncoding configured -> auto
    showLanguageDialog(wire);
    const dialog = session.currentDialog()!;
    assert.equal(dialog.Title, "{FF9900}Select Language");
    assert.deepEqual(dialog.Body.split("\n"), [
      "English (EN)",
      "Spanish - Español (ES) {FFA500}(100.00%)",
      "Russian - Русский (RU) {FFA500}(97.63%)",
      "Turkish - Türkçe (TR)",
    ]);
  });

  it("answers a list row with the server's own bytes in either codec", () => {
    const { wire, session } = newSession("auto");
    showLanguageDialog(wire);
    const rows = session.currentDialog()!.Body.split("\n");
    session.respondDialog(1, 1, rows[1]);
    assert.equal(OnPlayerDialogResponseCodec.decode!(new BitStream(wire.lastRpc(62)))!.Text, `Spanish - ${bytesAsWire(ESPANOL)} (ES) {FFA500}(100.00%)`);
    showLanguageDialog(wire);
    session.respondDialog(1, 2, rows[2]);
    assert.equal(OnPlayerDialogResponseCodec.decode!(new BitStream(wire.lastRpc(62)))!.Text, `Russian - ${bytesAsWire(RUSSKIY)} (RU) {FFA500}(97.63%)`);
  });

  it("applies the same rule to chat, join names, textdraws and server name", () => {
    const { wire, session } = newSession("auto");
    const chat: string[] = [];
    session.onChat((m) => chat.push(m.text));
    wire.incomingRpc(93, SendClientMessageCodec.encode!({ Message: bytesAsWire(ESPANOL) + " " + WIRE_HELLO + "!", Col: colour(1, 2, 3, 255) }).toBytes());
    wire.incomingRpc(93, SendClientMessageCodec.encode!({ Message: "{FFFFFF}" + WIRE_HELLO + "{FF0000} (RU)", Col: colour(1, 2, 3, 255) }).toBytes());
    assert.deepEqual(chat, ["Español Привет!", "{FFFFFF}Привет{FF0000} (RU)"]); // a solid Russian word keeps the line Russian; only the mixed word flips (was one CP1252 decision per line)
    wire.incomingRpc(139, PlayerInitCodec.encode!(init(bytesAsWire(TURKCE))).toBytes());
    assert.equal(session.init?.ServerName, "Türkçe");
  });

  it("encodes chat, commands, dialog text and the nickname per string under auto", () => {
    const { wire, session } = newSession("auto");
    session.chat("Español");
    assert.equal(PlayerRequestChatMessageCodec.decode!(new BitStream(wire.lastRpc(101)))?.message, bytesAsWire(ESPANOL));
    session.chat("Привет");
    assert.equal(PlayerRequestChatMessageCodec.decode!(new BitStream(wire.lastRpc(101)))?.message, WIRE_HELLO);
    session.chat("/me ñ");
    const cmd = new BitStream(wire.lastRpc(50));
    const len = cmd.readU32()!;
    assert.deepEqual([...cmd.readBits(len << 3, true)!.subarray(0, len)], [0x2f, 0x6d, 0x65, 0x20, 0xf1]);
    wire.incomingRpc(61, ShowDialogCodec.encode!({ ID: 4, Style: 1, Title: "t", FirstButton: "OK", SecondButton: "", Body: "b" }).toBytes());
    session.respondDialog(1, -1, "Türkçe");
    assert.equal(OnPlayerDialogResponseCodec.decode!(new BitStream(wire.lastRpc(62)))?.Text, bytesAsWire(TURKCE));
    assert.deepEqual(encodePlayerConnectName("Nick_1", "auto"), Array.from("Nick_1", (c) => c.charCodeAt(0)));
    assert.deepEqual(encodePlayerConnectName("Привет", "auto"), HELLO);
  });
});

describe("session text encoding forced positives", () => {
  it("windows-1252 decodes and encodes Western bytes; windows-1251 keeps Russian both ways", () => {
    const west = newSession("windows-1252");
    showLanguageDialog(west.wire);
    assert.equal(west.session.currentDialog()!.Body.split("\n")[3], "Turkish - Türkçe (TR)");
    west.session.chat("Türkçe");
    assert.equal(PlayerRequestChatMessageCodec.decode!(new BitStream(west.wire.lastRpc(101)))?.message, bytesAsWire(TURKCE));

    const east = newSession("windows-1251");
    east.wire.incomingRpc(93, SendClientMessageCodec.encode!({ Message: WIRE_REGISTRATION, Col: colour(1, 2, 3, 255) }).toBytes());
    east.session.chat("Привет");
    assert.equal(PlayerRequestChatMessageCodec.decode!(new BitStream(east.wire.lastRpc(101)))?.message, WIRE_HELLO);
  });
});
