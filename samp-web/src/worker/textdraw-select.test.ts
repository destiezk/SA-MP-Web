/**
 * Textdraw selection across the worker boundary: the protocol guard for the two
 * new main -> worker messages and the SampWorkerClient mirror of the RPC 83
 * selection state (scripted worker, no session behind it).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { TextdrawSelectEvent } from "../client/samp-session.js";
import { isMainToWorkerMessage } from "./protocol.js";
import { SampWorkerClient, type WorkerLike } from "./samp-client.js";

const CONNECT = { url: "ws://127.0.0.1:8765/?target=127.0.0.1:7777", host: "127.0.0.1", port: 7777, name: "tester" };
const HOVER = { r: 255, g: 128, b: 0, a: 200 };

function scriptedClient(): { client: SampWorkerClient; posted: unknown[]; push: (message: unknown) => void } {
  const posted: unknown[] = [];
  let push: (message: unknown) => void = () => {};
  const worker: WorkerLike = {
    postMessage: (message) => {
      posted.push(message);
    },
    terminate: () => {},
    addEventListener: (_type, listener) => {
      push = (message: unknown) => listener({ data: message });
    },
  };
  return { client: new SampWorkerClient({ createWorker: () => worker }), posted, push: (m) => push(m) };
}

describe("textdraw select protocol guard and facade - negatives", () => {
  it("rejects a click without a boolean pool flag or with a non-integer id", () => {
    assert.equal(isMainToWorkerMessage({ type: "textdrawClick", textDrawId: 3 }), false);
    assert.equal(isMainToWorkerMessage({ type: "textdrawClick", playerTextDraw: 1, textDrawId: 3 }), false);
    assert.equal(isMainToWorkerMessage({ type: "textdrawClick", playerTextDraw: false }), false);
    assert.equal(isMainToWorkerMessage({ type: "textdrawClick", playerTextDraw: false, textDrawId: "3" }), false);
    assert.equal(isMainToWorkerMessage({ type: "textdrawClick", playerTextDraw: false, textDrawId: 1.5 }), false);
    assert.equal(isMainToWorkerMessage({ type: "textdrawClick", playerTextDraw: false, textDrawId: NaN }), false);
  });

  it("posts nothing and reports no selection before a worker exists", () => {
    const { client, posted } = scriptedClient();
    client.clickTextdraw({ playerTextDraw: false, textDrawId: 3 });
    client.cancelTextdrawSelect();
    assert.deepEqual(posted, []);
    assert.equal(client.textdrawSelectOf(), null);
  });

  it("stops delivering after unsubscribe", () => {
    const { client, push } = scriptedClient();
    const seen: TextdrawSelectEvent[] = [];
    const off = client.onTextdrawSelect((event) => seen.push(event));
    client.connect({ ...CONNECT });
    off();
    push({ type: "event", name: "textdrawSelect", payload: { type: "begin", hoverColour: HOVER } });
    assert.deepEqual(seen, []);
  });
});

describe("textdraw select protocol guard and facade - positives", () => {
  it("accepts well-formed click and cancel messages", () => {
    assert.equal(isMainToWorkerMessage({ type: "textdrawClick", playerTextDraw: true, textDrawId: 3 }), true);
    assert.equal(isMainToWorkerMessage({ type: "textdrawCancel" }), true);
  });

  it("posts click and cancel to the worker once connected", () => {
    const { client, posted } = scriptedClient();
    client.connect({ ...CONNECT });
    posted.length = 0;
    client.clickTextdraw({ playerTextDraw: true, textDrawId: 3 });
    client.cancelTextdrawSelect();
    assert.deepEqual(posted, [{ type: "textdrawClick", playerTextDraw: true, textDrawId: 3 }, { type: "textdrawCancel" }]);
  });

  it("mirrors begin/end events and ends the selection when the connection closes", () => {
    const { client, push } = scriptedClient();
    const seen: TextdrawSelectEvent[] = [];
    client.onTextdrawSelect((event) => seen.push(event));
    client.connect({ ...CONNECT });
    push({ type: "event", name: "textdrawSelect", payload: { type: "begin", hoverColour: HOVER } });
    assert.deepEqual(client.textdrawSelectOf(), { hoverColour: HOVER });
    push({ type: "event", name: "textdrawSelect", payload: { type: "end" } });
    assert.equal(client.textdrawSelectOf(), null);

    push({ type: "event", name: "textdrawSelect", payload: { type: "begin", hoverColour: HOVER } });
    push({ type: "state", state: { connection: "closed", detail: "kicked", session: "", players: 0 } });
    assert.equal(client.textdrawSelectOf(), null);
    assert.deepEqual(seen.map((event) => event.type), ["begin", "end", "begin", "end"]);
  });
});
