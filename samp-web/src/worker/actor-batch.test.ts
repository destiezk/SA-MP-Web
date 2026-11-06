import assert from "node:assert/strict";
import { describe, test, type TestContext } from "node:test";
import {
  HideActorForPlayerCodec, SetActorFacingAngleForPlayerCodec, SetActorPosForPlayerCodec, ShowActorForPlayerCodec,
} from "../netcode/index.js";
import { RakNetClient, type UserMessageHandler } from "../raknet/client.js";
import { ID_RPC, encodeRpcPayload } from "../raknet/protocol.js";
import type { Transport } from "../raknet/transport.js";
import { SampWorkerClient, type WorkerLike } from "./samp-client.js";
import { isMainToWorkerMessage, type WorkerToMainMessage } from "./protocol.js";
import { createWorkerHost } from "./samp-worker.js";

const CONNECT = { url: "ws://127.0.0.1:8765", host: "127.0.0.1", port: 7777, name: "batch-test" } as const;
const SHOW = { ActorID: 3, SkinID: 101, CustomSkin: 0, Position: { x: 1, y: 2, z: 3 }, Angle: 90, Health: 100, Invulnerable: true, isDL: false };

function scriptedClient() {
  let push: (message: unknown) => void = () => {};
  const worker: WorkerLike = {
    postMessage: () => {},
    terminate: () => {},
    addEventListener: (_type, listener) => { push = (message) => listener({ data: message }); },
  };
  const client = new SampWorkerClient({ createWorker: () => worker });
  const seen: string[] = [];
  client.onActor((event) => seen.push(`${event.type}:${event.data.ActorID}`));
  client.connect({ ...CONNECT });
  return { client, seen, push: (name: string, payload: unknown) => push({ type: "event", name, payload }), pushRaw: (message: unknown) => push(message) };
}

async function hostFixture(context: TestContext) {
  context.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const posted: WorkerToMainMessage[] = [];
  let incoming: UserMessageHandler = () => assert.fail("real session did not subscribe");
  context.mock.method(RakNetClient.prototype, "connect", async () => ({ playerIndex: 7, token: 42, externalIp: 0, externalPort: 7777 }));
  context.mock.method(RakNetClient.prototype, "onUserMessage", (cb: UserMessageHandler) => { incoming = cb; });
  context.mock.method(RakNetClient.prototype, "sendUserMessage", () => {});
  const transport: Transport & { opened: Promise<void> } = { mtu: 1500, opened: Promise.resolve(), send: () => {}, close: () => {}, onReceive: () => {} };
  // A huge window: only the (mock) timer, a teardown or another actor event can flush, never real elapsed time.
  const host = createWorkerHost((m) => posted.push(m), { createTransport: () => transport, actorFlushMs: 10_000 });
  context.after(() => host.dispose());
  host.handle({ type: "connect", url: CONNECT.url, host: CONNECT.host, port: CONNECT.port, name: CONNECT.name });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const rpc = (id: number, bytes: Uint8Array) => incoming(ID_RPC, encodeRpcPayload(id, bytes).subarray(1), 2);
  const pos = (id: number, x: number) => rpc(176, SetActorPosForPlayerCodec.encode!({ ActorID: id, Pos: { x, y: 0, z: 0 } }).toBytes());
  const face = (id: number, angle: number) => rpc(175, SetActorFacingAngleForPlayerCodec.encode!({ ActorID: id, Angle: angle }).toBytes());
  const show = (id: number) => rpc(171, ShowActorForPlayerCodec.encode!({ ...SHOW, ActorID: id }).toBytes());
  const hide = (id: number) => rpc(172, HideActorForPlayerCodec.encode!({ ActorID: id }).toBytes());
  const actorMessages = () => posted.filter((m) => m.type === "event" && (m.name === "actor" || m.name === "actorBatch"));
  return { host, posted, pos, face, show, hide, actorMessages, tick: (ms: number) => context.mock.timers.tick(ms) };
}

describe("actorBatch in the worker host", () => {
  describe("negative cases", () => {
    test("nothing is posted for a flood until the window ends", async (context) => {
      const f = await hostFixture(context);
      for (let i = 0; i < 300; i++) f.pos(i % 5, i);
      assert.equal(f.actorMessages().length, 0);
    });

    test("show/hide flush the pending position first: batch | hide | batch keeps the order", async (context) => {
      const f = await hostFixture(context);
      f.show(1);
      f.pos(1, 10);
      f.hide(1);
      f.pos(1, 20);
      f.tick(10_000);
      const names = f.actorMessages().map((m) => (m as { name: string; payload: { type?: string } }).name + (m.type === "event" && m.name === "actor" ? `:${m.payload.type}` : ""));
      assert.deepEqual(names, ["actor:show", "actorBatch", "actor:hide", "actorBatch"]);
    });

    test("a flush with nothing pending posts no empty batch", async (context) => {
      const f = await hostFixture(context);
      f.pos(1, 1);
      f.tick(10_000);
      f.tick(10_000);
      assert.equal(f.actorMessages().length, 1);
    });

    test("dispose discards pending values and cancels the timer", async (context) => {
      const f = await hostFixture(context);
      f.pos(1, 1);
      f.host.dispose();
      f.tick(10_000);
      assert.equal(f.actorMessages().length, 0);
    });
  });

  describe("positive cases", () => {
    test("a flood collapses to one batch with the last position and facing per actor", async (context) => {
      const f = await hostFixture(context);
      for (let i = 0; i < 500; i++) f.pos(i % 5, i);
      f.face(2, 33);
      f.tick(10_000);
      const messages = f.actorMessages();
      assert.equal(messages.length, 1);
      const batch = messages[0];
      assert.ok(batch !== undefined && batch.type === "event" && batch.name === "actorBatch");
      assert.deepEqual(batch.payload.map((r) => r.actorId), [0, 1, 2, 3, 4]);
      assert.deepEqual(batch.payload[2], { actorId: 2, position: { x: 497, y: 0, z: 0 }, angle: 33 });
    });

    test("disconnect flushes the pending batch BEFORE the closed state and nothing posts afterwards", async (context) => {
      const f = await hostFixture(context);
      f.pos(1, 5);
      f.host.handle({ type: "disconnect" });
      const kinds = f.posted.filter((m) => m.type === "state" || (m.type === "event" && m.name === "actorBatch"));
      const batchAt = f.posted.findIndex((m) => m.type === "event" && m.name === "actorBatch");
      const closedAt = f.posted.findIndex((m, i) => i > batchAt && m.type === "state" && m.state.connection === "closed");
      assert.ok(batchAt >= 0 && closedAt > batchAt, `batch@${batchAt} closed@${closedAt} of ${kinds.length}`);
      const count = f.actorMessages().length;
      f.tick(10_000);
      assert.equal(f.actorMessages().length, count);
    });

    test("the batch message passes the structural worker->main shape (clone-safe plain data)", async (context) => {
      const f = await hostFixture(context);
      f.pos(1, 5);
      f.tick(10_000);
      assert.deepEqual(structuredClone(f.actorMessages()), f.actorMessages());
      assert.equal(isMainToWorkerMessage(f.actorMessages()[0]), false, "worker->main only");
    });
  });
});

describe("SampWorkerClient actorBatch", () => {
  describe("negative cases", () => {
    test("an empty or malformed batch changes nothing and emits nothing", () => {
      const { client, seen, push } = scriptedClient();
      push("actor", { type: "show", data: SHOW });
      for (const bad of [[], null, 7, "x", [{ actorId: "3", angle: 1 }], [{ actorId: 99 }]]) push("actorBatch", bad);
      assert.deepEqual(seen, ["show:3"]);
      assert.deepEqual(client.actorsOf().get(3), { ...SHOW, Animation: null });
      client.dispose();
    });

    test("a batch for an actor that is not tracked emits events but creates no record", () => {
      const { client, seen, push } = scriptedClient();
      push("actorBatch", [{ actorId: 8, position: { x: 1, y: 2, z: 3 } }]);
      assert.deepEqual(seen, ["position:8"]);
      assert.equal(client.actorsOf().size, 0);
      client.dispose();
    });

    test("a closed state clears the mirror and a later batch does not resurrect it", () => {
      const { client, push, pushRaw } = scriptedClient();
      push("actor", { type: "show", data: SHOW });
      pushRaw({ type: "state", state: { connection: "closed", detail: "x", session: "idle", players: 0 } });
      push("actorBatch", [{ actorId: 3, position: { x: 9, y: 9, z: 9 } }]);
      assert.equal(client.actorsOf().size, 0);
      client.dispose();
    });
  });

  describe("positive cases", () => {
    test("a batch updates the mirror and delivers the same per-actor events in order", () => {
      const { client, seen, push } = scriptedClient();
      push("actor", { type: "show", data: SHOW });
      push("actorBatch", [{ actorId: 3, position: { x: 4, y: 5, z: 6 }, angle: 45 }]);
      push("actor", { type: "health", data: { ActorID: 3, Health: 50 } });
      assert.deepEqual(seen, ["show:3", "facingAngle:3", "position:3", "health:3"]);
      assert.deepEqual(client.actorsOf().get(3), { ...SHOW, Position: { x: 4, y: 5, z: 6 }, Angle: 45, Health: 50, Animation: null });
      client.dispose();
    });
  });
});
