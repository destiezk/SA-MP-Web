import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SCMEventCodec, StreamInVehicleCodec, type StreamInVehicle } from "../netcode/index.js";
import { SampSession, VEHICLE_SCM_EVENT, type SampWire, type VehicleEvent } from "./samp-session.js";

class MockWire implements SampWire {
  private rpcCbs: Array<(id: number, body: Uint8Array) => void> = [];
  sendRpc(): void {}
  sendPacket(): void {}
  onRpc(cb: (id: number, body: Uint8Array) => void): void {
    this.rpcCbs.push(cb);
  }
  onPacket(): void {}
  incomingRpc(rpcId: number, body: Uint8Array): void {
    for (const cb of this.rpcCbs) cb(rpcId, body);
  }
}

const NO_BODY_COLOUR = 0xffffffff;

function streamIn(vehicleId: number, overrides: Partial<StreamInVehicle> = {}): StreamInVehicle {
  return {
    VehicleID: vehicleId, ModelID: 560, Position: { x: 1, y: 2, z: 3 }, Angle: 90, Colour1: 12, Colour2: 84,
    Interior: 0, Paintjob: 0, Health: 1000, DoorDamage: 0, PanelDamage: 0, LightDamage: 0, TyreDamage: 0, Siren: 0,
    Mods: new Array<number>(14).fill(0), BodyColour1: NO_BODY_COLOUR, BodyColour2: NO_BODY_COLOUR,
    ...overrides,
  };
}

/** The server->client broadcast body (core.hpp SCMEvent::write): PlayerID u16, EventType, VehicleID, Arg1, Arg2. */
function scmBody(eventType: number, vehicleId: number, arg1: number, arg2 = 0, playerId = 0xffff): Uint8Array {
  return SCMEventCodec.encode!({ PlayerID: playerId, EventType: eventType, VehicleID: vehicleId, Arg1: arg1, Arg2: arg2 }).toBytes();
}

function removeComponentBody(vehicleId: number, component: number): Uint8Array {
  const body = new Uint8Array(4);
  new DataView(body.buffer).setUint16(0, vehicleId, true);
  new DataView(body.buffer).setUint16(2, component, true);
  return body;
}

function setup(): { wire: MockWire; session: SampSession; events: VehicleEvent[] } {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: VehicleEvent[] = [];
  session.onVehicleEvent((event) => events.push(event));
  return { wire, session, events };
}

describe("session RPC 96 vehicle paintjob", () => {
  describe("negative cases", () => {
    it("ignores a paintjob event for an unknown vehicle id", () => {
      const { wire, session, events } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetPaintjob, 99, 1));

      assert.equal(events.length, 0);
      assert.equal(session.vehicles.has(99), false);
      assert.equal(session.vehicles.get(5)!.Paintjob, 0);
    });

    it("ignores a paintjob event before the stream-in: the later row is what the server sent", () => {
      const { wire, session, events } = setup();

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetPaintjob, 5, 1));
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5, { Paintjob: 3 })).toBytes());

      assert.equal(events.length, 0);
      assert.equal(session.vehicles.get(5)!.Paintjob, 3);
    });

    it("ignores a paintjob event after the vehicle streamed out", () => {
      const { wire, session, events } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());
      const out = new Uint8Array(2);
      new DataView(out.buffer).setUint16(0, 5, true);
      wire.incomingRpc(165, out);

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetPaintjob, 5, 1));

      assert.equal(session.vehicles.has(5), false);
      assert.equal(events.length, 0);
    });

    it("does not let a paintjob event touch the colours, mods or colour events", () => {
      const { wire, session, events } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetPaintjob, 5, 1, 77));

      const row = session.vehicles.get(5)!;
      assert.deepEqual([row.Colour1, row.Colour2, row.BodyColour1, row.BodyColour2], [12, 84, NO_BODY_COLOUR, NO_BODY_COLOUR]);
      assert.deepEqual(row.Mods, new Array(14).fill(0));
      assert.deepEqual(events.map((event) => event.type), ["paintjob"]);
    });
  });

  describe("positive cases", () => {
    it("patches the pool Paintjob BEFORE the event fires, in the stream-in encoding (index + 1)", () => {
      const { wire, session } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());
      const seen: number[] = [];
      session.onVehicleEvent((event) => {
        if (event.type === "paintjob") seen.push(session.vehicles.get(event.data.VehicleID)!.Paintjob);
      });

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetPaintjob, 5, 0));
      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetPaintjob, 5, 2));

      assert.deepEqual(seen, [1, 3]);
      assert.equal(session.vehicles.get(5)!.Paintjob, 3);
    });

    it("masks like open.mp's stored paintjob + 1 written as a u8: 3 -> 4, 255 -> 0 (none), -1 -> 0 (none)", () => {
      const { wire, session, events } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetPaintjob, 5, 3));
      assert.equal(session.vehicles.get(5)!.Paintjob, 4);
      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetPaintjob, 5, 255));
      assert.equal(session.vehicles.get(5)!.Paintjob, 0);
      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetPaintjob, 5, 1));
      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetPaintjob, 5, 0xffffffff));

      assert.equal(session.vehicles.get(5)!.Paintjob, 0);
      assert.deepEqual(
        events.map((event) => (event.type === "paintjob" ? event.data.Paintjob : -1)),
        [4, 0, 2, 0],
      );
    });

    it("a stream-in carries the paintjob unchanged, so a re-stream keeps it", () => {
      const { wire, session } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5, { Paintjob: 2 })).toBytes());
      assert.equal(session.vehicles.get(5)!.Paintjob, 2);

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetPaintjob, 5, 0));
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5, { Paintjob: 1 })).toBytes());

      assert.equal(session.vehicles.get(5)!.Paintjob, 1);
    });
  });
});

describe("session RPC 96 vehicle add component", () => {
  describe("negative cases", () => {
    it("ignores an add for an unknown vehicle id", () => {
      const { wire, session, events } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.AddComponent, 99, 1008));

      assert.equal(events.length, 0);
      assert.equal(session.vehicles.has(99), false);
      assert.equal(session.vehicles.get(5)!.ModsAdded, undefined);
    });

    it("drops ids outside 1000-1193 (0, 999, 1194, 65535, 0xFFFFFFFF) without clamping, and logs it", () => {
      const { wire, session, events } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());

      for (const id of [0, 1, 999, 1194, 1255, 65535, 0xffffffff]) wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.AddComponent, 5, id));

      assert.equal(events.length, 0);
      assert.equal(session.vehicles.get(5)!.ModsAdded, undefined);
      assert.deepEqual(session.vehicles.get(5)!.Mods, new Array(14).fill(0));
      assert.ok(session.log.some((line) => line.includes("component 1194 ignored")));
    });

    it("ignores an add before the stream-in and after the stream-out", () => {
      const { wire, session, events } = setup();

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.AddComponent, 5, 1008));
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());
      const out = new Uint8Array(2);
      new DataView(out.buffer).setUint16(0, 5, true);
      wire.incomingRpc(165, out);
      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.AddComponent, 5, 1008));

      assert.equal(events.length, 0);
      assert.equal(session.vehicles.has(5), false);
    });

    it("keeps the mod-shop enter/exit event (type 4) a logged no-op", () => {
      const { wire, session, events } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());
      const before = JSON.stringify(session.vehicles.get(5));

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.EnterExitModShop, 5, 1, 0, 3));
      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.EnterExitModShop, 5, 0, 0, 3));

      assert.equal(events.length, 0);
      assert.equal(JSON.stringify(session.vehicles.get(5)), before);
      assert.ok(session.log.some((line) => line.includes("scm event 4 ignored")));
    });

    it("does not let an add touch the paintjob, colours or the wire Mods snapshot", () => {
      const { wire, session } = setup();
      const mods = new Array<number>(14).fill(0);
      mods[6] = 1018;
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5, { Mods: mods, Paintjob: 2 })).toBytes());

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.AddComponent, 5, 1008));

      const row = session.vehicles.get(5)!;
      assert.deepEqual(row.Mods, mods);
      assert.equal(row.Paintjob, 2);
      assert.deepEqual([row.Colour1, row.Colour2], [12, 84]);
    });

    it("bounds ModsAdded: a script spamming adds keeps only the newest 32", () => {
      const { wire, session } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());

      for (let id = 1000; id < 1050; id++) wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.AddComponent, 5, id));

      const added = session.vehicles.get(5)!.ModsAdded!;
      assert.equal(added.length, 32);
      assert.equal(added[31], 1049);
      assert.equal(added[0], 1018);
    });
  });

  describe("positive cases", () => {
    it("patches ModsAdded BEFORE the event fires and relays the component id", () => {
      const { wire, session, events } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());
      const seen: Array<number[] | undefined> = [];
      session.onVehicleEvent((event) => {
        if (event.type === "component") seen.push(session.vehicles.get(event.data.VehicleID)!.ModsAdded?.slice());
      });

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.AddComponent, 5, 1008));

      assert.deepEqual(seen, [[1008]]);
      assert.deepEqual(events, [{ type: "component", data: { VehicleID: 5, Component: 1008 } }]);
    });

    it("accepts the id range ends 1000 and 1193 and re-adding an id moves it to the end without a duplicate", () => {
      const { wire, session } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());

      for (const id of [1000, 1193, 1008, 1000]) wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.AddComponent, 5, id));

      assert.deepEqual(session.vehicles.get(5)!.ModsAdded, [1193, 1008, 1000]);
    });

    it("treats the post-stream-in event (PlayerID = recipient, vehicle.cpp:74) like a live broadcast", () => {
      const { wire, session, events } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.AddComponent, 5, 1100, 0, 3));

      assert.deepEqual(session.vehicles.get(5)!.ModsAdded, [1100]);
      assert.equal(events.length, 1);
    });

    it("RPC 57 RemoveVehicleComponent removes the id from ModsAdded and the wire Mods, nothing else", () => {
      const { wire, session, events } = setup();
      const mods = new Array<number>(14).fill(0);
      mods[6] = 1018;
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5, { Mods: mods })).toBytes());
      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.AddComponent, 5, 1008));
      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.AddComponent, 5, 1050));

      wire.incomingRpc(57, removeComponentBody(5, 1008));
      wire.incomingRpc(57, removeComponentBody(5, 1018));

      assert.deepEqual(session.vehicles.get(5)!.ModsAdded, [1050]);
      assert.equal(session.vehicles.get(5)!.Mods[6], 0);
      assert.deepEqual(events.map((event) => event.type), ["component", "component", "removeComponent", "removeComponent"]);
    });

    it("a re-stream replaces the row: ModsAdded does not leak across stream-ins, the stream-in mods are kept", () => {
      const { wire, session } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());
      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.AddComponent, 5, 1008));
      const mods = new Array<number>(14).fill(0);
      mods[5] = 1008; // the server now streams the component in its array slot
      const out = new Uint8Array(2);
      new DataView(out.buffer).setUint16(0, 5, true);
      wire.incomingRpc(165, out);

      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5, { Mods: mods })).toBytes());

      assert.equal(session.vehicles.get(5)!.ModsAdded, undefined);
      assert.equal(session.vehicles.get(5)!.Mods[5], 1008);
    });

    it("the stream-in RPC decodes component ids back from the u8 `id - 999` packing", () => {
      const { wire, session } = setup();
      const mods = new Array<number>(14).fill(0);
      mods[0] = 1000;
      mods[13] = 1193;

      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5, { Mods: mods })).toBytes());

      assert.equal(session.vehicles.get(5)!.Mods[0], 1000);
      assert.equal(session.vehicles.get(5)!.Mods[13], 1193);
    });
  });
});
