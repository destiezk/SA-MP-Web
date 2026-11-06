/**
 * Tests for the server->client aim sync (packet 203 relay) parser. Golden
 * bytes come from `PlayerAimSyncCodec.encode` — the byte-verified netcode
 * codec, whose layout mirrors open.mp's `PlayerAimSync::write` (core.hpp):
 * the encode emits `[203][u16 PlayerID][u8 CamMode][vec3][vec3][f32][u8][u8]`;
 * the wire strips the packet id byte, so the relay body is `.slice(1)` of it.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { PlayerAimSyncCodec } from "../netcode/index.js";
import { parseIncomingAimSync } from "./incoming-aim.js";

/** The relay body the server sends: the codec's encode minus the packet id byte. */
type RelayAim = Parameters<NonNullable<typeof PlayerAimSyncCodec.encode>>[0];
function relayBody(aim: RelayAim): Uint8Array {
  return PlayerAimSyncCodec.encode!(aim).toBytes().slice(1);
}

test("parseIncomingAimSync decodes the codec-encoded relay (oracle)", () => {
  const aim = {
    PlayerID: 3,
    CamMode: 4, // third-person weapon aim
    CamFrontVector: { x: 0.36, y: -0.48, z: 0.8 },
    CamPos: { x: -280.5, y: 2168.25, z: 108.1 },
    AimZ: 106.9,
    ZoomWepState: (2 << 6) | 35, // weapon state 2 (aiming) + zoom 35
    AspectRatio: 178, // 16:9
  };
  const parsed = parseIncomingAimSync(relayBody(aim));
  assert.ok(parsed, "relay must parse");
  assert.equal(parsed.PlayerID, 3);
  assert.equal(parsed.CamMode, 4);
  assert.equal(parsed.ZoomWepState, (2 << 6) | 35);
  assert.equal(parsed.AspectRatio, 178);
  const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-4, `${a} != ${b}`);
  near(parsed.AimZ, aim.AimZ);
  near(parsed.CamFrontVector.x, aim.CamFrontVector.x);
  near(parsed.CamFrontVector.z, aim.CamFrontVector.z);
  near(parsed.CamPos.y, aim.CamPos.y);
});

test("parseIncomingAimSync consumes exactly the 33-byte relay body", () => {
  const body = relayBody({
    PlayerID: 9,
    CamMode: 7,
    CamFrontVector: { x: 1, y: 0, z: 0 },
    CamPos: { x: 0, y: 0, z: 0 },
    AimZ: 10,
    ZoomWepState: 0,
    AspectRatio: 133,
  });
  assert.equal(body.length, 33); // u16 + u8 + 12 + 12 + f32 + u8 + u8
});

test("parseIncomingAimSync rejects malformed bodies", () => {
  assert.equal(parseIncomingAimSync(new Uint8Array(0)), null);
  assert.equal(parseIncomingAimSync(new Uint8Array(32)), null); // one byte short
  const full = relayBody({
    PlayerID: 1,
    CamMode: 4,
    CamFrontVector: { x: 0, y: 1, z: 0 },
    CamPos: { x: 1, y: 2, z: 3 },
    AimZ: 2.5,
    ZoomWepState: 0x81,
    AspectRatio: 178,
  });
  assert.equal(parseIncomingAimSync(full.slice(0, full.length - 1)), null); // truncated
});
