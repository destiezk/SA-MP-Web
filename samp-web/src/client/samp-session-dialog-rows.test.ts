import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BitStream } from "../netcode/bitstream.js";
import { OnPlayerDialogResponseCodec, ShowDialogCodec } from "../netcode/index.js";
import { SampSession, type SampWire } from "./samp-session.js";

/**
 * A list/tablist answer must hand the server back the row's ORIGINAL bytes. The auto decode can
 * pick a different spelling than the typed-text encoder can reproduce (the homoglyph name bytes
 * 52 E0 76 E5 6E read as "Ràvån" next to Russian words, which encodes to "R?v?n" under CP1251),
 * so the session answers with the wire row it received.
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
  lastAnswerText(): string {
    const hit = this.sentRpcs.filter(([id]) => id === 62).at(-1);
    assert.ok(hit, "no RPC 62 sent");
    return OnPlayerDialogResponseCodec.decode!(new BitStream(hit[1]))!.Text;
  }
}

const w = (...parts: Array<string | number[]>): string => parts.map((p) => (typeof p === "string" ? p : String.fromCharCode(...p))).join("");
const IGROK = [0xc8, 0xe3, 0xf0, 0xee, 0xea]; // Игрок
const KUPIL = [0xea, 0xf3, 0xef, 0xe8, 0xeb]; // купил
const RAVEN = w("R", [0xe0], "v", [0xe5], "n"); // Cyrillic а/е homoglyphs

function open(style: number, body: string): { wire: MockWire; session: SampSession } {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  wire.incomingRpc(61, ShowDialogCodec.encode!({ ID: 5, Style: style, Title: "t", FirstButton: "OK", SecondButton: "", Body: body }).toBytes());
  return { wire, session };
}

describe("dialog list answers, negatives (nothing to replace: fall back to encoding the text)", () => {
  it("encodes the given text when it is not the decoded row (the UI typed something else)", () => {
    const { wire, session } = open(2, w(IGROK, " ", RAVEN, " ", KUPIL));
    session.respondDialog(1, 0, "другое");
    assert.equal(wire.lastAnswerText(), w([0xe4, 0xf0, 0xf3, 0xe3, 0xee, 0xe5]));
  });

  it("encodes the text for an out-of-range list item, an INPUT dialog and a MSGBOX", () => {
    const row = w(IGROK, " ", RAVEN, " ", KUPIL);
    const list = open(2, row);
    list.session.respondDialog(1, 7, "Игрок");
    assert.equal(list.wire.lastAnswerText(), w(IGROK));
    const input = open(1, row);
    input.session.respondDialog(1, -1, "Игрок Ràvån купил");
    assert.equal(input.wire.lastAnswerText(), w(IGROK, " R?v?n ", KUPIL)); // typed text is encoded, à/å are lost
    const msg = open(0, row);
    msg.session.respondDialog(1, -1, "");
    assert.equal(msg.wire.lastAnswerText(), "");
  });

  it("does not send raw bytes for a row of the wrong dialog (answer after the dialog was replaced)", () => {
    const { wire, session } = open(2, w(IGROK, " ", RAVEN, " ", KUPIL));
    wire.incomingRpc(61, ShowDialogCodec.encode!({ ID: 6, Style: 2, Title: "t", FirstButton: "OK", SecondButton: "", Body: "Alpha\nBeta" }).toBytes());
    session.respondDialog(1, 0, "Игрок Ràvån купил");
    assert.equal(wire.lastAnswerText(), w(IGROK, " R?v?n ", KUPIL)); // the old row is gone: plain encoding
  });
});

describe("dialog list answers, positives (the server gets its own bytes back)", () => {
  it("returns the exact row for LIST (the example row decodes to a spelling CP1251 cannot encode)", () => {
    const row = w(IGROK, " ", RAVEN, " ", KUPIL);
    const { wire, session } = open(2, `${row}\nsecond`);
    assert.equal(session.currentDialog()!.Body.split("\n")[0], "Игрок Ràvån купил");
    session.respondDialog(1, 0, "Игрок Ràvån купил");
    assert.equal(wire.lastAnswerText(), row);
  });

  it("strips colour tags and keeps the bytes of the selected row and of a trailing-newline body", () => {
    const row = w("{FF0000}", IGROK, " ", RAVEN, " ", KUPIL);
    const { wire, session } = open(2, `first\n${row}\n`);
    session.respondDialog(1, 1, "Игрок Ràvån купил");
    assert.equal(wire.lastAnswerText(), w(IGROK, " ", RAVEN, " ", KUPIL));
  });

  it("answers TABLIST / TABLIST_HEADERS with the first column's original bytes (header not counted)", () => {
    const head = w([0xc8, 0xec, 0xff], "\t", [0xd6, 0xe5, 0xed, 0xe0]);
    const body = `${head}\n{00FF00}${w(IGROK, " ", RAVEN)}\t$5\nEspa${String.fromCharCode(0xf1)}ol\t$7`;
    const headers = open(5, body);
    headers.session.respondDialog(1, 0, "Игрок Ràvån");
    assert.equal(headers.wire.lastAnswerText(), w(IGROK, " ", RAVEN));
    const plain = open(4, body.split("\n").slice(1).join("\n"));
    plain.session.respondDialog(0, 1, "Español");
    assert.equal(plain.wire.lastAnswerText(), `Espa${String.fromCharCode(0xf1)}ol`);
  });

  it("keeps the Western and plain Cyrillic rows byte-exact as before", () => {
    const { wire, session } = open(2, w("Espa", [0xf1], "ol\n", [0xd0, 0xf3, 0xf1, 0xf1, 0xea, 0xe8, 0xe9]));
    session.respondDialog(1, 0, "Español");
    assert.equal(wire.lastAnswerText(), w("Espa", [0xf1], "ol"));
    const second = open(2, w("Espa", [0xf1], "ol\n", [0xd0, 0xf3, 0xf1, 0xf1, 0xea, 0xe8, 0xe9]));
    second.session.respondDialog(1, 1, "Русский");
    assert.equal(second.wire.lastAnswerText(), w([0xd0, 0xf3, 0xf1, 0xf1, 0xea, 0xe8, 0xe9]));
  });
});
