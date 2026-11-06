/**
 * Tests for the server->client trailer sync (packet 210 relay) parser. Golden
 * bytes come from `PlayerTrailerSyncCodec.encode` — the byte-verified netcode
 * codec whose encode mirrors open.mp's `PlayerTrailerSync::write`
 * (vehicle.hpp — the RELAY form, PlayerID-prefixed): `[210][u16 PlayerID]
 * [u16 VehicleID][vec3 Position][vec4 Quat][vec3 Velocity][vec3 TurnVelocity]`;
 * the wire strips the packet id byte, so the relay body is `.slice(1)` of it.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { PlayerTrailerSyncCodec } from "../netcode/index.js";
import { parseIncomingTrailerSync } from "./incoming-trailer.js";

type RelayTrailer = Parameters<NonNullable<typeof PlayerTrailerSyncCodec.encode>>[0];
function relayBody(sync: RelayTrailer): Uint8Array {
  return PlayerTrailerSyncCodec.encode!(sync).toBytes().slice(1);
}

const sample: RelayTrailer = {
  PlayerID: 5,
  VehicleID: 6,
  Position: { x: -293.5, y: 2166.25, z: 107.0 },
  Quat: { x: 0, y: 0, z: 0.7071068, w: 0.7071068 },
  Velocity: { x: 7.5, y: 0.25, z: -0.125 },
  TurnVelocity: { x: 0, y: 0, z: 0.5 },
};

test("parseIncomingTrailerSync rejects malformed bodies", () => {
  assert.equal(parseIncomingTrailerSync(new Uint8Array(0)), null);
  const full = relayBody(sample);
  assert.equal(full.length, 2 + 2 + 12 + 16 + 12 + 12, "relay body is 56 bytes");
  assert.equal(parseIncomingTrailerSync(full.slice(0, full.length - 1)), null); // truncated turn velocity
  assert.equal(parseIncomingTrailerSync(full.slice(0, 3)), null); // cut inside VehicleID
});

test("parseIncomingTrailerSync decodes the codec-encoded relay (oracle)", () => {
  const parsed = parseIncomingTrailerSync(relayBody(sample));
  assert.ok(parsed, "relay must parse");
  assert.equal(parsed.PlayerID, 5);
  assert.equal(parsed.VehicleID, 6);
  assert.deepEqual(parsed.Position, sample.Position);
  assert.ok(Math.abs(parsed.Quat.z - sample.Quat.z) < 1e-6 && Math.abs(parsed.Quat.w - sample.Quat.w) < 1e-6);
  assert.equal(parsed.Quat.x, 0);
  assert.equal(parsed.Quat.y, 0);
  assert.deepEqual(parsed.Velocity, sample.Velocity);
  assert.deepEqual(parsed.TurnVelocity, sample.TurnVelocity);
});
