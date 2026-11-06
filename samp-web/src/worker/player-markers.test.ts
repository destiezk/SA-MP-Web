/**
 * Packet 208 global player markers across the worker boundary: the SampWorkerClient
 * mirror of SampSession.playerMarkersOf (scripted worker, no session behind it).
 * A sync is the full picture; a remove is the local PlayerQuit drop.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { PlayerMarkersEvent } from "../client/samp-session.js";
import { SampWorkerClient, type WorkerLike } from "./samp-client.js";

const CONNECT = { url: "ws://127.0.0.1:8765/?target=127.0.0.1:7777", host: "127.0.0.1", port: 7777, name: "tester" };

function scriptedClient(): { client: SampWorkerClient; push: (message: unknown) => void } {
  let push: (message: unknown) => void = () => {};
  const worker: WorkerLike = {
    postMessage: () => {},
    terminate: () => {},
    addEventListener: (_type, listener) => {
      push = (message: unknown) => listener({ data: message });
    },
  };
  return { client: new SampWorkerClient({ createWorker: () => worker }), push: (m) => push(m) };
}

function sync(players: { id: number; streamMarker: boolean; x: number; y: number; z: number }[]): unknown {
  const payload: PlayerMarkersEvent = { type: "sync", data: { Players: players } };
  return { type: "event", name: "playerMarkers", payload };
}

describe("player markers worker mirror - negatives", () => {
  it("is empty before any packet and before a worker exists", () => {
    const { client } = scriptedClient();
    assert.equal(client.playerMarkersOf().size, 0);
  });

  it("ignores entries the server did not mark this tick (streamMarker false)", () => {
    const { client, push } = scriptedClient();
    client.connect({ ...CONNECT });
    push(sync([{ id: 4, streamMarker: false, x: 0, y: 0, z: 0 }]));
    assert.equal(client.playerMarkersOf().size, 0);
  });

  it("drops a player that a later sync no longer lists (stale marker)", () => {
    const { client, push } = scriptedClient();
    client.connect({ ...CONNECT });
    push(sync([{ id: 4, streamMarker: true, x: 10, y: 20, z: 30 }, { id: 5, streamMarker: true, x: 1, y: 2, z: 3 }]));
    push(sync([{ id: 5, streamMarker: true, x: 1, y: 2, z: 3 }]));
    assert.deepEqual([...client.playerMarkersOf().keys()], [5]);
  });

  it("removing a player that has no marker is a no-op", () => {
    const { client, push } = scriptedClient();
    client.connect({ ...CONNECT });
    push({ type: "event", name: "playerMarkers", payload: { type: "remove", playerId: 9 } });
    assert.equal(client.playerMarkersOf().size, 0);
  });

  it("clears every marker when the connection closes", () => {
    const { client, push } = scriptedClient();
    client.connect({ ...CONNECT });
    push(sync([{ id: 4, streamMarker: true, x: 10, y: 20, z: 30 }]));
    push({ type: "state", state: { connection: "closed", detail: "kicked", session: "", players: 0 } });
    assert.equal(client.playerMarkersOf().size, 0);
  });
});

describe("player markers worker mirror - positives", () => {
  it("mirrors the marked players with their integer world positions", () => {
    const { client, push } = scriptedClient();
    client.connect({ ...CONNECT });
    push(sync([{ id: 4, streamMarker: true, x: 10, y: -20, z: 30 }, { id: 6, streamMarker: false, x: 0, y: 0, z: 0 }]));
    assert.deepEqual([...client.playerMarkersOf()], [[4, { x: 10, y: -20, z: 30 }]]);
  });

  it("removes one player on a local remove event and keeps the others", () => {
    const { client, push } = scriptedClient();
    client.connect({ ...CONNECT });
    push(sync([{ id: 4, streamMarker: true, x: 1, y: 1, z: 1 }, { id: 5, streamMarker: true, x: 2, y: 2, z: 2 }]));
    push({ type: "event", name: "playerMarkers", payload: { type: "remove", playerId: 4 } });
    assert.deepEqual([...client.playerMarkersOf().keys()], [5]);
  });
});
