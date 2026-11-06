import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BitStream } from "../netcode/bitstream.js";
import { SCMEventCodec, StreamInVehicleCodec, type StreamInVehicle } from "../netcode/index.js";
import {
  decodeSCMEvent,
  SampSession,
  VEHICLE_SCM_EVENT,
  type SampWire,
  type VehicleEvent,
} from "./samp-session.js";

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

const NO_BODY_COLOUR = 0xffffffff; // open.mp bodyColour = -1 written as u32

function streamIn(vehicleId: number, overrides: Partial<StreamInVehicle> = {}): StreamInVehicle {
  return {
    VehicleID: vehicleId, ModelID: 560, Position: { x: 1, y: 2, z: 3 }, Angle: 90, Colour1: 12, Colour2: 84,
    Interior: 0, Paintjob: 0, Health: 1000, DoorDamage: 0, PanelDamage: 0, LightDamage: 0, TyreDamage: 0, Siren: 0,
    Mods: new Array<number>(14).fill(0), BodyColour1: NO_BODY_COLOUR, BodyColour2: NO_BODY_COLOUR,
    ...overrides,
  };
}

/** The server->client broadcast body (core.hpp SCMEvent::write): PlayerID u16, EventType, VehicleID, Arg1, Arg2. */
function scmBody(eventType: number, vehicleId: number, arg1: number, arg2: number, playerId = 0xffff): Uint8Array {
  return SCMEventCodec.encode!({ PlayerID: playerId, EventType: eventType, VehicleID: vehicleId, Arg1: arg1, Arg2: arg2 }).toBytes();
}

function setup(): { wire: MockWire; session: SampSession; events: VehicleEvent[] } {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: VehicleEvent[] = [];
  session.onVehicleEvent((event) => events.push(event));
  return { wire, session, events };
}

describe("RPC 96 SCMEvent decode (server->client layout)", () => {
  describe("negative cases", () => {
    it("returns null for empty, short and truncated bodies", () => {
      assert.equal(decodeSCMEvent(new Uint8Array(0)), null);
      assert.equal(decodeSCMEvent(new Uint8Array(17)), null);
      assert.equal(decodeSCMEvent(scmBody(3, 5, 1, 2).subarray(0, 14)), null);
    });

    it("does not read the client->server layout (no PlayerID) as a colour event", () => {
      const clientForm = new BitStream();
      clientForm.writeU32(5); // VehicleID first, as SCMEventCodec.decode / the server's read() expects
      clientForm.writeU32(1);
      clientForm.writeU32(2);
      clientForm.writeU32(VEHICLE_SCM_EVENT.SetColour);
      assert.equal(decodeSCMEvent(clientForm.toBytes()), null, "16 bytes: shorter than the 18-byte broadcast");
    });
  });

  describe("positive cases", () => {
    it("reads the open.mp broadcast field order", () => {
      assert.deepEqual(decodeSCMEvent(scmBody(3, 5, 7, 9)), { PlayerID: 0xffff, EventType: 3, VehicleID: 5, Arg1: 7, Arg2: 9 });
    });

    it("pins the byte layout: u16 player, then four little-endian u32", () => {
      assert.deepEqual(
        [...scmBody(3, 5, 7, 9)],
        [0xff, 0xff, 3, 0, 0, 0, 5, 0, 0, 0, 7, 0, 0, 0, 9, 0, 0, 0],
      );
    });

    it("names the SA-MP event types", () => {
      assert.deepEqual(VEHICLE_SCM_EVENT, { SetPaintjob: 1, AddComponent: 2, SetColour: 3, EnterExitModShop: 4 });
    });
  });
});

describe("session RPC 96 vehicle colour change", () => {
  describe("negative cases", () => {
    it("ignores a colour event for an unknown vehicle id: no event, no pool entry", () => {
      const { wire, session, events } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetColour, 99, 1, 2));

      assert.equal(events.length, 0);
      assert.equal(session.vehicles.has(99), false);
      assert.equal(session.vehicles.get(5)!.Colour1, 12);
    });

    it("ignores an event before the stream-in; the later stream-in row is what the server sent", () => {
      const { wire, session, events } = setup();

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetColour, 5, 1, 2));
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());

      assert.equal(events.length, 0);
      assert.equal(session.vehicles.get(5)!.Colour1, 12);
      assert.equal(session.vehicles.get(5)!.Colour2, 84);
    });

    it("does not fold a stream-in BodyColour outside the byte range (256, 0xFFFFFFFE): the spawn colour stays", () => {
      const { wire, session } = setup();

      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5, { BodyColour1: 256, BodyColour2: 0xfffffffe })).toBytes());

      assert.deepEqual([session.vehicles.get(5)!.Colour1, session.vehicles.get(5)!.Colour2], [12, 84]);
    });

    it("leaves mod-shop enter/exit and unknown event types unhandled (explicit no-ops)", () => {
      const { wire, session, events } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());
      const before = JSON.stringify(session.vehicles.get(5));

      for (const type of [VEHICLE_SCM_EVENT.EnterExitModShop, 0, 5, 99, 0xffffffff]) {
        wire.incomingRpc(96, scmBody(type, 5, 1010, 2));
        // The same args under a non-colour type must never repaint.
        wire.incomingRpc(96, scmBody(type, 5, 3, 4, 7));
      }

      assert.equal(events.length, 0);
      assert.equal(JSON.stringify(session.vehicles.get(5)), before);
      assert.ok(session.log.some((line) => line.includes("scm event 4 ignored")), "the ignore is logged, not silent");
    });

    it("survives garbage bodies without throwing or emitting", () => {
      const { wire, session, events } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());

      wire.incomingRpc(96, new Uint8Array(0));
      wire.incomingRpc(96, new Uint8Array([3]));
      wire.incomingRpc(96, new Uint8Array(17).fill(0xff));
      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetColour, 5, 1, 2).subarray(0, 17));

      assert.equal(events.length, 0);
      assert.equal(session.vehicles.get(5)!.Colour1, 12);
    });

    it("ignores a colour event after the vehicle streamed out", () => {
      const { wire, session, events } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());
      wire.incomingRpc(165, new Uint8Array([5, 0]));
      assert.equal(session.vehicles.has(5), false);

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetColour, 5, 1, 2));

      assert.equal(events.length, 0);
      assert.equal(session.vehicles.has(5), false);
    });
  });

  describe("positive cases", () => {
    it("patches the pool colours BEFORE the colour event fires and relays the new indices", () => {
      const { wire, session, events } = setup();
      const seen: Array<[number, number]> = [];
      session.onVehicleEvent((event) => {
        if (event.type === "colour") seen.push([session.vehicles.get(event.data.VehicleID)!.Colour1, session.vehicles.get(event.data.VehicleID)!.Colour2]);
      });
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetColour, 5, 3, 4));

      assert.deepEqual(events, [{ type: "colour", data: { VehicleID: 5, Colour1: 3, Colour2: 4 } }]);
      assert.deepEqual(seen, [[3, 4]]);
      const vehicle = session.vehicles.get(5)!;
      assert.deepEqual([vehicle.Colour1, vehicle.Colour2, vehicle.BodyColour1, vehicle.BodyColour2], [3, 4, 3, 4]);
      assert.equal(vehicle.Paintjob, 0);
      assert.equal(vehicle.Health, 1000);
    });

    it("masks the raw script values like the server stores them: -1 -> 255, 256 -> 0, 300 -> 44", () => {
      const { wire, session, events } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetColour, 5, 0xffffffff, 256));
      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetColour, 5, 300, 0x80000000));

      assert.deepEqual(events, [
        { type: "colour", data: { VehicleID: 5, Colour1: 255, Colour2: 0 } },
        { type: "colour", data: { VehicleID: 5, Colour1: 44, Colour2: 0 } },
      ]);
      const vehicle = session.vehicles.get(5)!;
      assert.deepEqual([vehicle.Colour1, vehicle.Colour2, vehicle.BodyColour1, vehicle.BodyColour2], [44, 0, 44, 0]);
    });

    it("a masked live change equals what the server's re-stream paints (300 -> BodyColour 44)", () => {
      const { wire, session } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());
      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetColour, 5, 300, 0xffffffff));
      const live = [session.vehicles.get(5)!.Colour1, session.vehicles.get(5)!.Colour2];
      wire.incomingRpc(165, new Uint8Array([5, 0]));

      // open.mp stored `300 & 0xFF`, `-1 & 0xFF` and sends them as BodyColour on the next stream-in.
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5, { BodyColour1: 44, BodyColour2: 255 })).toBytes());

      assert.deepEqual([session.vehicles.get(5)!.Colour1, session.vehicles.get(5)!.Colour2], live);
      assert.deepEqual(live, [44, 255]);
    });

    it("folds a stream-in BodyColour of exactly 255 (the byte boundary)", () => {
      const { wire, session } = setup();

      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5, { BodyColour1: 255, BodyColour2: 0 })).toBytes());

      assert.deepEqual([session.vehicles.get(5)!.Colour1, session.vehicles.get(5)!.Colour2], [255, 0]);
    });

    it("accepts the byte-range ends 0 and 255", () => {
      const { wire, session, events } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());

      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetColour, 5, 0, 255));

      assert.equal(events.length, 1);
      assert.deepEqual([session.vehicles.get(5)!.Colour1, session.vehicles.get(5)!.Colour2], [0, 255]);
    });

    it("keeps the recoloured paint across stream-out and a re-stream that carries BodyColour", () => {
      const { wire, session } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());
      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetColour, 5, 3, 4));
      wire.incomingRpc(165, new Uint8Array([5, 0]));

      // open.mp streamInForPlayer: Colour1/2 = SPAWN colours, BodyColour1/2 = the recolour (vehicle.cpp:49,65).
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5, { BodyColour1: 3, BodyColour2: 4 })).toBytes());

      const vehicle = session.vehicles.get(5)!;
      assert.deepEqual([vehicle.Colour1, vehicle.Colour2], [3, 4]);
      assert.deepEqual([vehicle.BodyColour1, vehicle.BodyColour2], [3, 4], "wire fields untouched");
    });

    it("a stream-in with BodyColour unset (-1) or half set paints per colour with the spawn colour as fallback", () => {
      const { wire, session } = setup();

      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(6, { BodyColour1: 200 })).toBytes());

      assert.deepEqual([session.vehicles.get(5)!.Colour1, session.vehicles.get(5)!.Colour2], [12, 84]);
      assert.deepEqual([session.vehicles.get(6)!.Colour1, session.vehicles.get(6)!.Colour2], [200, 84]);
    });

    it("a respawn that resets the body colour (server sends -1 again) returns to the spawn colours", () => {
      const { wire, session } = setup();
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes());
      wire.incomingRpc(96, scmBody(VEHICLE_SCM_EVENT.SetColour, 5, 3, 4));
      wire.incomingRpc(165, new Uint8Array([5, 0]));

      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamIn(5)).toBytes()); // vehicle.cpp:703 bodyColour = -1

      assert.deepEqual([session.vehicles.get(5)!.Colour1, session.vehicles.get(5)!.Colour2], [12, 84]);
    });
  });
});
