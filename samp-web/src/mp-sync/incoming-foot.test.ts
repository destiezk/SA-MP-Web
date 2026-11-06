import assert from "node:assert/strict";
import test from "node:test";

import { BitStream, type Quat, type Vector3 } from "../netcode/bitstream.js";
import { PlayerFootSyncCodec } from "../netcode/core.js";
import { SurfingType } from "../netcode/common.js";
import type { PlayerFootSync } from "../netcode/core.js";
import { parseIncomingFootSync, percentFromNibble, percentToNibble } from "./incoming-foot.js";

/**
 * Oracle strategy (docs/CONNECT_FLOW.md Appendix A): `PlayerFootSyncCodec.encode`
 * is the byte-verified server->client writer; feeding its output (minus the
 * leading packet-id byte the wire strips) to our parser must reproduce the
 * struct. Lossy fields (nibble health, compressed quat/velocity) are compared
 * against their documented reconstruction; everything else field-for-field.
 */

/** Reference reconstruction of writeGTAQuat -> readNormQuat (frozen primitives). */
function quantizedQuat(q: Quat): Quat {
  const bs = new BitStream();
  bs.writeGTAQuat(q);
  return bs.readNormQuat()!;
}

/** Reference reconstruction of the nibble pair roundtrip. */
function quantizedPercent(v: number): number {
  return percentFromNibble(percentToNibble(v));
}

function footFixture(overrides: Partial<PlayerFootSync> = {}): PlayerFootSync {
  return {
    PlayerID: 12,
    LeftRight: 0,
    UpDown: 128,
    Keys: 0x0808,
    WeaponAdditionalKey: 24,
    SpecialAction: 0,
    Position: { x: 2495.5, y: -1672.25, z: 13.335 },
    Rotation: { x: 0, y: 0, z: 0.6, w: 0.8 },
    HealthArmour: { x: 97, y: 42 },
    Velocity: { x: 0.5, y: -0.25, z: 0 },
    AnimationID: 0,
    AnimationFlags: 0,
    SurfingData: { type: SurfingType.None, id: 0, offset: { x: 0, y: 0, z: 0 } },
    ...overrides,
  };
}

/** encode -> strip packet id -> parse. */
function roundtrip(p: PlayerFootSync): ReturnType<typeof parseIncomingFootSync> {
  const wire = PlayerFootSyncCodec.encode!(p).toBytes();
  assert.equal(wire[0], 207, "codec writes the packet id byte");
  return parseIncomingFootSync(wire.subarray(1));
}

function assertVecClose(actual: Vector3, expected: Vector3, tolerance: number): void {
  assert.ok(Math.abs(actual.x - expected.x) <= tolerance, `x ${actual.x} vs ${expected.x}`);
  assert.ok(Math.abs(actual.y - expected.y) <= tolerance, `y ${actual.y} vs ${expected.y}`);
  assert.ok(Math.abs(actual.z - expected.z) <= tolerance, `z ${actual.z} vs ${expected.z}`);
}

test("foot roundtrip: full struct reproduces every lossless field", () => {
  const p = footFixture();
  const parsed = roundtrip(p);
  assert.ok(parsed, "parse must succeed");
  assert.equal(parsed!.PlayerID, 12);
  assert.equal(parsed!.LeftRight, 0);
  assert.equal(parsed!.UpDown, 128);
  assert.equal(parsed!.Keys, 0x0808);
  assert.equal(parsed!.WeaponAdditionalKey, 24);
  assert.equal(parsed!.SpecialAction, 0);
  assert.equal(parsed!.Position.x, Math.fround(2495.5));
  assert.equal(parsed!.Position.y, Math.fround(-1672.25));
  assert.equal(parsed!.Position.z, Math.fround(13.335));
  assert.equal(parsed!.HealthArmour.x, quantizedPercent(97));
  assert.equal(parsed!.HealthArmour.y, quantizedPercent(42));
  assert.equal(parsed!.AnimationID, 0);
  assert.equal(parsed!.AnimationFlags, 0);
  assert.equal(parsed!.SurfingData.type, SurfingType.None);
  // Lossy compressed forms: match the reference reconstruction closely.
  const q = quantizedQuat(p.Rotation);
  assert.ok(Math.abs(parsed!.Rotation.x - q.x) < 1e-3);
  assert.ok(Math.abs(parsed!.Rotation.y - q.y) < 1e-3);
  assert.ok(Math.abs(parsed!.Rotation.z - q.z) < 1e-3);
  assert.ok(Math.abs(parsed!.Rotation.w - q.w) < 1e-3);
  assertVecClose(parsed!.Velocity, p.Velocity, 1e-3);
});

test("foot roundtrip: identity rotation and zero velocity are exact", () => {
  const p = footFixture({ Rotation: { x: 0, y: 0, z: 0, w: 1 }, Velocity: { x: 0, y: 0, z: 0 } });
  const parsed = roundtrip(p);
  assert.ok(parsed);
  assert.deepEqual(parsed!.Rotation, { x: 0, y: 0, z: 0, w: 1 });
  assert.deepEqual(parsed!.Velocity, { x: 0, y: 0, z: 0 });
});

test("foot roundtrip: conditional fields present (keys, anim, surfing)", () => {
  const p = footFixture({
    PlayerID: 65535,
    LeftRight: 65472, // > 0 -> flag bit + u16 payload
    UpDown: 0, // == 0 -> flag bit only
    AnimationID: 1180,
    AnimationFlags: 0x8c1,
    SurfingData: { type: SurfingType.Vehicle, id: 5, offset: { x: 0.1, y: -0.2, z: 1.5 } },
  });
  const parsed = roundtrip(p);
  assert.ok(parsed);
  assert.equal(parsed!.PlayerID, 65535);
  assert.equal(parsed!.LeftRight, 65472);
  assert.equal(parsed!.UpDown, 0);
  assert.equal(parsed!.AnimationID, 1180);
  assert.equal(parsed!.AnimationFlags, 0x8c1);
  assert.equal(parsed!.SurfingData.type, SurfingType.Vehicle);
  assert.equal(parsed!.SurfingData.id, 5);
  assert.equal(parsed!.SurfingData.offset.x, Math.fround(0.1));
  assert.equal(parsed!.SurfingData.offset.y, Math.fround(-0.2));
  assert.equal(parsed!.SurfingData.offset.z, Math.fround(1.5));
});

test("foot roundtrip: object surfing id is rebased by the vehicle pool size", () => {
  const p = footFixture({
    SurfingData: { type: SurfingType.Object, id: 7, offset: { x: 0, y: 0, z: 0 } },
  });
  const parsed = roundtrip(p);
  assert.ok(parsed);
  assert.equal(parsed!.SurfingData.type, SurfingType.Object);
  assert.equal(parsed!.SurfingData.id, 7);
});

test("foot roundtrip: health/armour nibble edges", () => {
  const parsed = roundtrip(footFixture({ HealthArmour: { x: 100, y: 0 } }));
  assert.ok(parsed);
  assert.equal(parsed!.HealthArmour.x, 100); // 0xF
  assert.equal(parsed!.HealthArmour.y, 0); // 0x0
  const low = roundtrip(footFixture({ HealthArmour: { x: 1, y: 7 } }));
  assert.ok(low);
  assert.equal(low!.HealthArmour.x, 7); // ceil(1/7)=1 -> 1*7
  assert.equal(low!.HealthArmour.y, 7);
});

test("foot roundtrip: tiny velocity magnitude omits components without desync", () => {
  // Magnitude (5e-6) <= 1e-5: the writer omits the 3 compressed components and
  // the anim flag bit still parses correctly afterwards.
  const p = footFixture({ Velocity: { x: 5e-6, y: 0, z: 0 }, AnimationID: 42, AnimationFlags: 9 });
  const parsed = roundtrip(p);
  assert.ok(parsed, "must not desync on the omitted components");
  assert.deepEqual(parsed!.Velocity, { x: 0, y: 0, z: 0 });
  assert.equal(parsed!.AnimationID, 42);
  assert.equal(parsed!.AnimationFlags, 9);
});

test("foot parse rejects truncated bodies", () => {
  const wire = PlayerFootSyncCodec.encode!(footFixture()).toBytes();
  for (const cut of [1, 3, 10, 20, 28]) {
    assert.equal(parseIncomingFootSync(wire.subarray(1, 1 + cut)), null, `cut at ${cut}`);
  }
  assert.equal(parseIncomingFootSync(new Uint8Array(0)), null);
});

test("percent nibble helpers mirror the documented encode", () => {
  assert.equal(percentToNibble(100), 0x0f);
  assert.equal(percentToNibble(101), 0x0f);
  assert.equal(percentToNibble(0), 0);
  assert.equal(percentToNibble(7), 1);
  assert.equal(percentToNibble(8), 2); // ceil(8/7) = 2
  assert.equal(percentFromNibble(0x0f), 100);
  assert.equal(percentFromNibble(2), 14);
});
