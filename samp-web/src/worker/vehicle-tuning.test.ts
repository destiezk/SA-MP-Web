/**
 * RPC 96 SetPaintjob / AddComponent across the real worker host: RPC bytes -> session handler ->
 * `vehicleEvent` message -> SampWorkerClient bus, plus the re-posted `vehicles` snapshot. Only the
 * RakNet handshake is replaced (same approach as vehicle-colour.test.ts).
 */
import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";

import type { RemoteVehicle, VehicleEvent } from "../client/samp-session.js";
import { SCMEventCodec, StreamInVehicleCodec } from "../netcode/index.js";
import { RakNetClient, type UserMessageHandler } from "../raknet/client.js";
import { encodeRpcPayload, ID_RPC } from "../raknet/protocol.js";
import type { Transport } from "../raknet/transport.js";
import { isMainToWorkerMessage, type WorkerToMainMessage } from "./protocol.js";
import { SampWorkerClient, type WorkerLike } from "./samp-client.js";
import { createWorkerHost, vehiclesSignatureOf, type WorkerHost } from "./samp-worker.js";

const CONNECT = { url: "ws://127.0.0.1:8765/?target=127.0.0.1:7777", host: "127.0.0.1", port: 7777, name: "tester" };

class OpenTransport implements Transport {
  readonly mtu = 1500;
  readonly opened = Promise.resolve();
  close(): void {}
  onReceive(): void {}
  send(): void {}
}

class PairedWorker implements WorkerLike {
  readonly fromHost: WorkerToMainMessage[] = [];
  private listeners: Array<(event: { data: unknown }) => void> = [];
  private readonly host: WorkerHost;
  constructor() {
    this.host = createWorkerHost(
      (message) => {
        this.fromHost.push(message);
        for (const listener of [...this.listeners]) listener({ data: message });
      },
      { createTransport: () => new OpenTransport(), statusIntervalMs: 5 },
    );
  }
  addEventListener(_type: "message", listener: (event: { data: unknown }) => void): void {
    this.listeners.push(listener);
  }
  postMessage(message: unknown): void {
    if (isMainToWorkerMessage(message)) this.host.handle(message);
  }
  terminate(): void {
    this.listeners = [];
    this.host.dispose();
  }
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function onlineClient(context: TestContext): Promise<{
  client: SampWorkerClient;
  rpc: (id: number, body: Uint8Array) => void;
}> {
  context.mock.method(RakNetClient.prototype, "connect", async () => ({ playerIndex: 7, token: 42, externalIp: 0, externalPort: 7777 }));
  let incoming: UserMessageHandler = () => assert.fail("session did not subscribe");
  context.mock.method(RakNetClient.prototype, "onUserMessage", (cb: UserMessageHandler) => { incoming = cb; });
  const client = new SampWorkerClient({ createWorker: () => new PairedWorker() });
  context.after(() => client.dispose());
  client.connect({ ...CONNECT });
  await wait(5);
  return { client, rpc: (id, body) => incoming(ID_RPC, encodeRpcPayload(id, body).subarray(1), 2) };
}

function streamInBody(vehicleId: number, colour1: number, colour2: number, mods: number[] = new Array<number>(14).fill(0)): Uint8Array {
  return StreamInVehicleCodec.encode!({
    VehicleID: vehicleId, ModelID: 560, Position: { x: 1, y: 2, z: 3 }, Angle: 0, Colour1: colour1, Colour2: colour2,
    Interior: 0, Paintjob: 0, Health: 1000, DoorDamage: 0, PanelDamage: 0, LightDamage: 0, TyreDamage: 0, Siren: 0,
    Mods: mods, BodyColour1: 0xffffffff, BodyColour2: 0xffffffff,
  }).toBytes();
}

const scm = (type: number, vehicleId: number, a1: number, a2: number): Uint8Array =>
  SCMEventCodec.encode!({ PlayerID: 0xffff, EventType: type, VehicleID: vehicleId, Arg1: a1, Arg2: a2 }).toBytes();

describe("worker transport of RPC 96 SetPaintjob / AddComponent", () => {
  describe("negative cases", () => {
    it("posts nothing for an unknown vehicle, a non-component id or the mod-shop event", async (context) => {
      const { client, rpc } = await onlineClient(context);
      const events: VehicleEvent[] = [];
      client.onVehicleEvent((event) => events.push(event));
      rpc(164, streamInBody(5, 12, 84));

      rpc(96, scm(1, 99, 1, 0)); // paintjob, unknown vehicle
      rpc(96, scm(2, 99, 1008, 0)); // add, unknown vehicle
      rpc(96, scm(2, 5, 999, 0)); // not a component id
      rpc(96, scm(4, 5, 1, 0)); // mod-shop enter
      await wait(20);

      assert.deepEqual(events, []);
      assert.equal(client.vehiclesOf().get(5)?.Paintjob, 0);
      assert.equal(client.vehiclesOf().get(5)?.ModsAdded, undefined);
    });
  });

  describe("positive cases", () => {
    it("delivers the paintjob event and re-posts the patched vehicles snapshot", async (context) => {
      const { client, rpc } = await onlineClient(context);
      const events: VehicleEvent[] = [];
      client.onVehicleEvent((event) => events.push(event));
      rpc(164, streamInBody(5, 12, 84));
      await wait(20);

      rpc(96, scm(1, 5, 2, 0));
      await wait(20);

      assert.deepEqual(events, [{ type: "paintjob", data: { VehicleID: 5, Paintjob: 3 } }]);
      assert.equal(client.vehiclesOf().get(5)?.Paintjob, 3);
    });

    it("delivers the add-component event and re-posts the snapshot with ModsAdded", async (context) => {
      const { client, rpc } = await onlineClient(context);
      const events: VehicleEvent[] = [];
      client.onVehicleEvent((event) => events.push(event));
      rpc(164, streamInBody(5, 12, 84));
      await wait(20);

      rpc(96, scm(2, 5, 1008, 0));
      rpc(96, scm(2, 5, 1049, 0));
      await wait(20);

      assert.deepEqual(events, [
        { type: "component", data: { VehicleID: 5, Component: 1008 } },
        { type: "component", data: { VehicleID: 5, Component: 1049 } },
      ]);
      assert.deepEqual(client.vehiclesOf().get(5)?.ModsAdded, [1008, 1049]);
    });

    it("carries the stream-in mods as component ids across the worker", async (context) => {
      const { client, rpc } = await onlineClient(context);
      const mods = new Array<number>(14).fill(0);
      mods[6] = 1018;
      rpc(164, streamInBody(5, 12, 84, mods));
      await wait(20);

      assert.equal(client.vehiclesOf().get(5)?.Mods[6], 1018);
    });

    it("changes the vehicles signature when the paintjob or the added components change", () => {
      const row = { VehicleID: 5, ModelID: 560, Position: { x: 0, y: 0, z: 0 }, Angle: 0, Colour1: 12, Colour2: 84, Interior: 0, Paintjob: 0, Health: 1000, DoorDamage: 0, PanelDamage: 0, LightDamage: 0, TyreDamage: 0, Siren: 0, Mods: [], BodyColour1: 0, BodyColour2: 0 } as RemoteVehicle;
      assert.notEqual(vehiclesSignatureOf([{ ...row, Paintjob: 1 }]), vehiclesSignatureOf([row]));
      assert.notEqual(vehiclesSignatureOf([{ ...row, ModsAdded: [1008] }]), vehiclesSignatureOf([row]));
      assert.notEqual(vehiclesSignatureOf([{ ...row, ModsAdded: [1008, 1009] }]), vehiclesSignatureOf([{ ...row, ModsAdded: [1008] }]));
    });
  });
});
