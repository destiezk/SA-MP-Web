/**
 * Tests for the server->client unoccupied-vehicle sync (packet 209 relay)
 * parser. Golden bytes come from `PlayerUnoccupiedSyncCodec.encode` — the
 * byte-verified netcode codec whose encode mirrors open.mp's
 * `PlayerUnoccupiedSync::write` (vehicle.hpp — the RELAY form the server sends
 * to other players): `[209][u16 PlayerID][u16 VehicleID][u8 SeatID][vec3 Roll]
 * [vec3 Rotation][vec3 Position][vec3 Velocity][vec3 AngularVelocity]
 * [f32 Health]`; the wire strips the packet id byte, so the relay body is
 * `.slice(1)` of it. (The codec's `decode` reads the prefix-less CLIENT form
 * the server parses — the directional asymmetry the parser exists for.)
 */
import assert from "node:assert/strict";
import test from "node:test";

import { PlayerUnoccupiedSyncCodec } from "../netcode/index.js";
import { parseIncomingUnoccupiedSync } from "./incoming-unoccupied.js";

type RelayUnoccupied = Parameters<NonNullable<typeof PlayerUnoccupiedSyncCodec.encode>>[0];
function relayBody(sync: RelayUnoccupied): Uint8Array {
  return PlayerUnoccupiedSyncCodec.encode!(sync).toBytes().slice(1);
}

const sample: RelayUnoccupied = {
  PlayerID: 3,
  VehicleID: 7,
  SeatID: 0,
  // An orthonormal basis (the server validates |len-1| and |dot| < 1e-6):
  Roll: { x: 1, y: 0, z: 0 },
  Rotation: { x: 0, y: 1, z: 0 },
  Position: { x: -279.5, y: 2166.25, z: 106.75 },
  Velocity: { x: 8, y: -0.5, z: 0.125 },
  AngularVelocity: { x: 0, y: 0, z: 0.25 },
  Health: 987.5,
};

test("parseIncomingUnoccupiedSync rejects malformed bodies", () => {
  assert.equal(parseIncomingUnoccupiedSync(new Uint8Array(0)), null);
  const full = relayBody(sample);
  assert.equal(full.length, 2 + 2 + 1 + 12 * 5 + 4, "relay body is 69 bytes");
  assert.equal(parseIncomingUnoccupiedSync(full.slice(0, full.length - 1)), null); // truncated health
  assert.equal(parseIncomingUnoccupiedSync(full.slice(0, 4)), null); // cut inside SeatID
});

test("parseIncomingUnoccupiedSync decodes the codec-encoded relay (oracle)", () => {
  const parsed = parseIncomingUnoccupiedSync(relayBody(sample));
  assert.ok(parsed, "relay must parse");
  assert.equal(parsed.PlayerID, 3);
  assert.equal(parsed.VehicleID, 7);
  assert.equal(parsed.SeatID, 0);
  assert.deepEqual(parsed.Roll, sample.Roll);
  assert.deepEqual(parsed.Rotation, sample.Rotation);
  assert.deepEqual(parsed.Position, sample.Position);
  assert.deepEqual(parsed.Velocity, sample.Velocity);
  assert.deepEqual(parsed.AngularVelocity, sample.AngularVelocity);
  assert.equal(parsed.Health, 987.5);
});

test("parseIncomingUnoccupiedSync keeps a passenger-pushed SeatID and a damaged health", () => {
  const parsed = parseIncomingUnoccupiedSync(relayBody({ ...sample, SeatID: 2, Health: 0 }));
  assert.ok(parsed);
  assert.equal(parsed.SeatID, 2);
  assert.equal(parsed.Health, 0);
});
