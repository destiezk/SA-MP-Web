/**
 * Server menus across the worker boundary: the protocol guard for the two main -> worker
 * messages and the SampWorkerClient mirror of the RPC 76/77/78 menu state (scripted
 * worker, no session behind it).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { MenuEvent, TrackedMenu } from "../client/samp-session.js";
import { isMainToWorkerMessage } from "./protocol.js";
import { SampWorkerClient, type WorkerLike } from "./samp-client.js";

const CONNECT = { url: "ws://127.0.0.1:8765/?target=127.0.0.1:7777", host: "127.0.0.1", port: 7777, name: "tester" };
const MENU: TrackedMenu = {
  id: 3,
  title: "Gun shop",
  position: { x: 120, y: 90 },
  widths: [150],
  headers: ["Item"],
  enabled: true,
  rows: [{ cells: ["Pistol"], enabled: true }],
};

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

describe("menu protocol guard and facade - negatives", () => {
  it("rejects a menuSelect without an integer row", () => {
    assert.equal(isMainToWorkerMessage({ type: "menuSelect", menuId: 3 }), false);
    assert.equal(isMainToWorkerMessage({ type: "menuSelect", row: "1", menuId: 3 }), false);
    assert.equal(isMainToWorkerMessage({ type: "menuSelect", row: 1.5, menuId: 3 }), false);
    assert.equal(isMainToWorkerMessage({ type: "menuSelect", row: Number.NaN, menuId: 3 }), false);
    assert.equal(isMainToWorkerMessage({ type: "menuSelect", row: null, menuId: 3 }), false);
  });

  it("rejects select and exit messages without an integer menu id", () => {
    assert.equal(isMainToWorkerMessage({ type: "menuSelect", row: 1 }), false);
    assert.equal(isMainToWorkerMessage({ type: "menuSelect", row: 1, menuId: "3" }), false);
    assert.equal(isMainToWorkerMessage({ type: "menuSelect", row: 1, menuId: 2.5 }), false);
    assert.equal(isMainToWorkerMessage({ type: "menuExit" }), false);
    assert.equal(isMainToWorkerMessage({ type: "menuExit", menuId: null }), false);
  });

  it("posts nothing and reports no menu before a worker exists", () => {
    const { client, posted } = scriptedClient();
    client.selectMenuRow(1, 3);
    client.exitMenu(3);
    assert.deepEqual(posted, []);
    assert.equal(client.menuOf(), null);
  });

  it("stops delivering after unsubscribe", () => {
    const { client, push } = scriptedClient();
    const seen: MenuEvent[] = [];
    const off = client.onMenu((event) => seen.push(event));
    client.connect({ ...CONNECT });
    off();
    push({ type: "event", name: "menu", payload: { type: "show", menu: MENU } });
    assert.equal(seen.length, 0);
  });
});

describe("menu protocol guard and facade - positives", () => {
  it("accepts well-formed select and exit messages", () => {
    assert.equal(isMainToWorkerMessage({ type: "menuSelect", row: 0, menuId: 3 }), true);
    assert.equal(isMainToWorkerMessage({ type: "menuExit", menuId: 3 }), true);
  });

  it("posts select and exit to the worker once connected", () => {
    const { client, posted } = scriptedClient();
    client.connect({ ...CONNECT });
    posted.length = 0;
    client.selectMenuRow(2, 3);
    client.exitMenu(3);
    assert.deepEqual(posted, [{ type: "menuSelect", row: 2, menuId: 3 }, { type: "menuExit", menuId: 3 }]);
  });

  it("mirrors show/hide events and hides the menu when the connection closes", () => {
    const { client, push } = scriptedClient();
    const seen: MenuEvent[] = [];
    client.onMenu((event) => seen.push(event));
    client.connect({ ...CONNECT });
    push({ type: "event", name: "menu", payload: { type: "show", menu: MENU } });
    assert.deepEqual(client.menuOf(), MENU);
    push({ type: "event", name: "menu", payload: { type: "hide" } });
    assert.equal(client.menuOf(), null);

    push({ type: "event", name: "menu", payload: { type: "show", menu: MENU } });
    push({ type: "state", state: { connection: "closed", detail: "kicked", session: "", players: 0 } });
    assert.equal(client.menuOf(), null);
    assert.deepEqual(seen.map((event) => event.type), ["show", "hide", "show", "hide"]);
  });
});
