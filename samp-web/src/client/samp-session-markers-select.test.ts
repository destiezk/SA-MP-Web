import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BitStream, colour } from "../netcode/bitstream.js";
import {
  OnPlayerSelectTextDrawCodec,
  PlayerBeginTextDrawSelectCodec,
  PlayerHideTextDrawCodec,
  PlayerMarkersSyncCodec,
  PlayerQuitCodec,
  PlayerShowTextDrawCodec,
} from "../netcode/index.js";
import type { PlayerMarkersSync, PlayerShowTextDraw } from "../netcode/index.js";
import { SampSession, type PlayerMarkersEvent, type SampWire, type TextdrawSelectEvent } from "./samp-session.js";

class MockWire implements SampWire {
  sentRpcs: Array<[number, Uint8Array]> = [];
  private rpcCbs: Array<(id: number, body: Uint8Array) => void> = [];
  private packetCbs: Array<(id: number, body: Uint8Array) => void> = [];
  sendRpc(rpcId: number, body: Uint8Array): void {
    this.sentRpcs.push([rpcId, body]);
  }
  sendPacket(): void {}
  onRpc(cb: (id: number, body: Uint8Array) => void): void {
    this.rpcCbs.push(cb);
  }
  onPacket(cb: (id: number, body: Uint8Array) => void): void {
    this.packetCbs.push(cb);
  }
  incomingRpc(rpcId: number, body: Uint8Array): void {
    for (const cb of this.rpcCbs) cb(rpcId, body);
  }
  incomingPacket(packetId: number, body: Uint8Array): void {
    for (const cb of this.packetCbs) cb(packetId, body);
  }
  sent83(): Uint8Array[] {
    return this.sentRpcs.filter(([id]) => id === 83).map(([, body]) => body);
  }
}

function newSession(): { wire: MockWire; session: SampSession } {
  const wire = new MockWire();
  return { wire, session: new SampSession(wire, { name: "webclient", token: 42 }) };
}

/** A 208 body as the server writes it (the wire strips the packet id byte). */
function markersBody(players: PlayerMarkersSync["Players"]): Uint8Array {
  return PlayerMarkersSyncCodec.encode!({ Players: players }).toBytes().subarray(1);
}

function draw(id: number, over: Partial<PlayerShowTextDraw> = {}): PlayerShowTextDraw {
  return {
    PlayerTextDraw: false, TextDrawID: id, UseBox: true, Alignment: 1, Proportional: true,
    LetterSize: { x: 0.5, y: 1 }, LetterColour: { a: 0xff, b: 0xff, g: 0xff, r: 0xff }, TextSize: { x: 200, y: 20 },
    BoxColour: { a: 0x80, b: 0, g: 0, r: 0 }, Shadow: 0, Outline: 0, BackgroundColour: { a: 0xff, b: 0, g: 0, r: 0 },
    Style: 1, Selectable: true, Position: { x: 100, y: 100 }, Model: 0, Rotation: { x: 0, y: 0, z: 0 }, Zoom: 1,
    Color1: -1, Color2: -1, Text: "Button", ...over,
  };
}

function show(wire: MockWire, over: PlayerShowTextDraw): void {
  wire.incomingRpc(134, PlayerShowTextDrawCodec.encode!(over).toBytes());
}

function begin(wire: MockWire, enable = true): void {
  wire.incomingRpc(83, PlayerBeginTextDrawSelectCodec.encode!({ Col: colour(255, 128, 0, 200), Enable: enable }).toBytes());
}

describe("session packet 208 markers - negatives (malformed, absent, not a marker)", () => {
  it("starts empty and ignores an empty or truncated body without throwing", () => {
    const { wire, session } = newSession();
    const events: PlayerMarkersEvent[] = [];
    session.onPlayerMarkers((event) => events.push(event));
    wire.incomingPacket(208, new Uint8Array(0));
    wire.incomingPacket(208, new Uint8Array([2, 0, 0, 0, 5, 0])); // claims 2 players, carries half of one
    assert.equal(session.playerMarkersOf().size, 0);
    assert.deepEqual(events, []);
  });

  it("keeps the previous markers when a later packet is malformed", () => {
    const { wire, session } = newSession();
    wire.incomingPacket(208, markersBody([{ id: 4, streamMarker: true, x: 1, y: 2, z: 3 }]));
    wire.incomingPacket(208, new Uint8Array([9, 0, 0, 0]));
    assert.deepEqual([...session.playerMarkersOf().keys()], [4]);
  });

  it("does not track players with streamMarker false (literal oracle bytes: u32 count, u16 id, bit 0)", () => {
    const { wire, session } = newSession();
    const events: PlayerMarkersEvent[] = [];
    session.onPlayerMarkers((event) => events.push(event));
    wire.incomingPacket(208, new Uint8Array([1, 0, 0, 0, 5, 0, 0x00]));
    assert.equal(session.playerMarkersOf().size, 0);
    assert.deepEqual(events, [{ type: "sync", data: { Players: [{ id: 5, streamMarker: false, x: 0, y: 0, z: 0 }] } }]);
  });

  it("does not react to a quit of a player that has no marker", () => {
    const { wire, session } = newSession();
    const events: PlayerMarkersEvent[] = [];
    session.onPlayerMarkers((event) => events.push(event));
    wire.incomingRpc(138, PlayerQuitCodec.encode!({ PlayerID: 3, Reason: 1 }).toBytes());
    assert.deepEqual(events, []);
  });
});

describe("session textdraw selection - negatives (nothing sent unless selecting and selectable)", () => {
  it("never sends a click while the server has not begun selection", () => {
    const { wire, session } = newSession();
    show(wire, draw(12));
    assert.equal(session.clickTextdraw({ playerTextDraw: false, textDrawId: 12 }), false);
    assert.equal(session.cancelTextdrawSelect(), false);
    assert.deepEqual(wire.sent83(), []);
    assert.equal(session.textdrawSelectOf(), null);
  });

  it("refuses non-selectable, hidden, unknown and wrong-pool textdraws", () => {
    const { wire, session } = newSession();
    show(wire, draw(1, { Selectable: false }));
    show(wire, draw(2));
    show(wire, draw(3));
    wire.incomingRpc(135, PlayerHideTextDrawCodec.encode!({ PlayerTextDraw: false, TextDrawID: 3 }).toBytes());
    begin(wire);
    assert.equal(session.clickTextdraw({ playerTextDraw: false, textDrawId: 1 }), false); // flag off
    assert.equal(session.clickTextdraw({ playerTextDraw: false, textDrawId: 3 }), false); // hidden
    assert.equal(session.clickTextdraw({ playerTextDraw: false, textDrawId: 99 }), false); // never shown
    assert.equal(session.clickTextdraw({ playerTextDraw: true, textDrawId: 2 }), false); // other pool
    assert.deepEqual(wire.sent83(), []);
  });

  it("drops selectability when the same id is re-shown without the flag", () => {
    const { wire, session } = newSession();
    show(wire, draw(2));
    show(wire, draw(2, { Selectable: false }));
    begin(wire);
    assert.equal(session.clickTextdraw({ playerTextDraw: false, textDrawId: 2 }), false);
    assert.deepEqual(wire.sent83(), []);
  });

  it("ignores an Enable=false while idle and a malformed RPC 83 body", () => {
    const { wire, session } = newSession();
    const events: TextdrawSelectEvent[] = [];
    session.onTextdrawSelect((event) => events.push(event));
    begin(wire, false);
    wire.incomingRpc(83, new Uint8Array(0));
    assert.deepEqual(events, []);
    assert.equal(session.textdrawSelectOf(), null);
  });

  it("does not treat RPC 84 (object material) as a selection cancel", () => {
    const { wire, session } = newSession();
    begin(wire);
    wire.incomingRpc(84, new Uint8Array(0));
    assert.notEqual(session.textdrawSelectOf(), null);
  });

  it("stops clicking after the server ends selection and after our own cancel", () => {
    const { wire, session } = newSession();
    show(wire, draw(2));
    begin(wire);
    begin(wire, false);
    assert.equal(session.clickTextdraw({ playerTextDraw: false, textDrawId: 2 }), false);
    begin(wire);
    assert.equal(session.cancelTextdrawSelect(), true);
    assert.equal(session.cancelTextdrawSelect(), false);
    assert.equal(session.clickTextdraw({ playerTextDraw: false, textDrawId: 2 }), false);
    assert.equal(wire.sent83().length, 1); // only the single cancel went out
  });
});

describe("session packet 208 markers - positives", () => {
  it("tracks only the marked players with their integer positions and emits the packet", () => {
    const { wire, session } = newSession();
    const events: PlayerMarkersEvent[] = [];
    session.onPlayerMarkers((event) => events.push(event));
    const players = [
      { id: 4, streamMarker: true, x: 1500, y: -2500, z: 12 },
      { id: 9, streamMarker: false, x: 0, y: 0, z: 0 },
      { id: 17, streamMarker: true, x: -3000, y: 3000, z: -5 },
    ];
    wire.incomingPacket(208, markersBody(players));
    assert.deepEqual([...session.playerMarkersOf()], [
      [4, { x: 1500, y: -2500, z: 12 }],
      [17, { x: -3000, y: 3000, z: -5 }],
    ]);
    assert.deepEqual(events, [{ type: "sync", data: { Players: players } }]);
  });

  it("replaces the whole set on every packet (a player the server stops marking disappears)", () => {
    const { wire, session } = newSession();
    wire.incomingPacket(208, markersBody([
      { id: 4, streamMarker: true, x: 1, y: 2, z: 3 },
      { id: 5, streamMarker: true, x: 4, y: 5, z: 6 },
    ]));
    wire.incomingPacket(208, markersBody([
      { id: 4, streamMarker: true, x: 10, y: 20, z: 30 },
      { id: 5, streamMarker: false, x: 0, y: 0, z: 0 },
    ]));
    assert.deepEqual([...session.playerMarkersOf()], [[4, { x: 10, y: 20, z: 30 }]]);
    wire.incomingPacket(208, markersBody([]));
    assert.equal(session.playerMarkersOf().size, 0);
  });

  it("drops a quitting player's marker at once and says so", () => {
    const { wire, session } = newSession();
    const events: PlayerMarkersEvent[] = [];
    wire.incomingPacket(208, markersBody([{ id: 4, streamMarker: true, x: 1, y: 2, z: 3 }]));
    session.onPlayerMarkers((event) => events.push(event));
    wire.incomingRpc(138, PlayerQuitCodec.encode!({ PlayerID: 4, Reason: 1 }).toBytes());
    assert.equal(session.playerMarkersOf().size, 0);
    assert.deepEqual(events, [{ type: "remove", playerId: 4 }]);
  });

  it("an unsubscribed listener no longer receives events", () => {
    const { wire, session } = newSession();
    const events: PlayerMarkersEvent[] = [];
    const off = session.onPlayerMarkers((event) => events.push(event));
    off();
    wire.incomingPacket(208, markersBody([]));
    assert.deepEqual(events, []);
  });
});

describe("session textdraw selection - positives", () => {
  it("begins with the hover colour (RPC 83 Enable=true) and ends on Enable=false", () => {
    const { wire, session } = newSession();
    const events: TextdrawSelectEvent[] = [];
    session.onTextdrawSelect((event) => events.push(event));
    begin(wire);
    assert.deepEqual(session.textdrawSelectOf(), { hoverColour: { r: 255, g: 128, b: 0, a: 200 } });
    begin(wire, false);
    assert.equal(session.textdrawSelectOf(), null);
    assert.deepEqual(events, [{ type: "begin", hoverColour: { r: 255, g: 128, b: 0, a: 200 } }, { type: "end" }]);
  });

  it("sends the global id as one little-endian u16 and stays in selection mode", () => {
    const { wire, session } = newSession();
    show(wire, draw(12));
    begin(wire);
    assert.equal(session.clickTextdraw({ playerTextDraw: false, textDrawId: 12 }), true);
    assert.deepEqual(wire.sent83(), [new Uint8Array([0x0c, 0x00])]);
    assert.deepEqual(OnPlayerSelectTextDrawCodec.decode!(new BitStream(wire.sent83()[0])), {
      PlayerTextDraw: false, Invalid: false, TextDrawID: 12,
    });
    assert.notEqual(session.textdrawSelectOf(), null);
  });

  it("offsets a player textdraw by the 2048 global pool (id 3 -> 2051 = 0x0803)", () => {
    const { wire, session } = newSession();
    show(wire, draw(3, { PlayerTextDraw: true }));
    begin(wire);
    assert.equal(session.clickTextdraw({ playerTextDraw: true, textDrawId: 3 }), true);
    assert.deepEqual(wire.sent83(), [new Uint8Array([0x03, 0x08])]);
    assert.deepEqual(OnPlayerSelectTextDrawCodec.decode!(new BitStream(wire.sent83()[0])), {
      PlayerTextDraw: true, Invalid: false, TextDrawID: 3,
    });
  });

  it("cancel (ESC) sends INVALID_TEXTDRAW 0xFFFF, leaves the mode and emits end once", () => {
    const { wire, session } = newSession();
    const events: TextdrawSelectEvent[] = [];
    begin(wire);
    session.onTextdrawSelect((event) => events.push(event));
    assert.equal(session.cancelTextdrawSelect(), true);
    assert.deepEqual(wire.sent83(), [new Uint8Array([0xff, 0xff])]);
    assert.equal(OnPlayerSelectTextDrawCodec.decode!(new BitStream(wire.sent83()[0]))?.Invalid, true);
    assert.equal(session.textdrawSelectOf(), null);
    assert.deepEqual(events, [{ type: "end" }]);
  });

  it("re-beginning updates the hover colour without ending the mode", () => {
    const { wire, session } = newSession();
    begin(wire);
    wire.incomingRpc(83, PlayerBeginTextDrawSelectCodec.encode!({ Col: colour(1, 2, 3, 4), Enable: true }).toBytes());
    assert.deepEqual(session.textdrawSelectOf(), { hoverColour: { r: 1, g: 2, b: 3, a: 4 } });
  });
});
