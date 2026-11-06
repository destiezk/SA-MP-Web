import assert from "node:assert/strict";
import test from "node:test";

import { BitStream, type Quat, type Vector3 } from "../netcode/bitstream.js";
import { PlayerVehicleSyncCodec, type PlayerVehicleSync } from "../netcode/vehicle.js";
import { parseIncomingVehicleSync } from "./incoming-vehicle.js";
import { percentFromNibble, percentToNibble } from "./incoming-foot.js";

/** encode -> strip packet id -> parse (see incoming-foot.test.ts for the oracle notes). */

function quantizedQuat(q: Quat): Quat {
  const bs = new BitStream();
  bs.writeGTAQuat(q);
  return bs.readNormQuat()!;
}

function vehicleFixture(overrides: Partial<PlayerVehicleSync> = {}): PlayerVehicleSync {
  return {
    PlayerID: 3,
    VehicleID: 411,
    LeftRight: 0,
    UpDown: 0,
    Keys: 0x0800,
    Rotation: { x: 0, y: 0, z: 0.7071, w: 0.7071 },
    Position: { x: 2131.5, y: -1134.25, z: 24.4 },
    Velocity: { x: 12.5, y: -3.75, z: 0 },
    Health: 995.5,
    PlayerHealthArmour: { x: 88, y: 25 },
    AdditionalKeyWeapon: 0,
    Siren: 0,
    LandingGear: 0,
    TrailerID: 0,
    HasTrailer: false,
    HydraThrustAngle: 0,
    ...overrides,
  };
}

function roundtrip(p: PlayerVehicleSync): ReturnType<typeof parseIncomingVehicleSync> {
  const wire = PlayerVehicleSyncCodec.encode!(p).toBytes();
  assert.equal(wire[0], 200, "codec writes the packet id byte");
  return parseIncomingVehicleSync(wire.subarray(1));
}

function assertVecClose(actual: Vector3, expected: Vector3, tolerance: number): void {
  assert.ok(Math.abs(actual.x - expected.x) <= tolerance, `x ${actual.x} vs ${expected.x}`);
  assert.ok(Math.abs(actual.y - expected.y) <= tolerance, `y ${actual.y} vs ${expected.y}`);
  assert.ok(Math.abs(actual.z - expected.z) <= tolerance, `z ${actual.z} vs ${expected.z}`);
}

test("vehicle roundtrip: full struct reproduces every lossless field", () => {
  const p = vehicleFixture();
  const parsed = roundtrip(p);
  assert.ok(parsed, "parse must succeed");
  assert.equal(parsed!.PlayerID, 3);
  assert.equal(parsed!.VehicleID, 411);
  assert.equal(parsed!.LeftRight, 0);
  assert.equal(parsed!.UpDown, 0);
  assert.equal(parsed!.Keys, 0x0800);
  assert.equal(parsed!.Position.x, Math.fround(2131.5));
  assert.equal(parsed!.Position.y, Math.fround(-1134.25));
  assert.equal(parsed!.Position.z, Math.fround(24.4));
  assert.equal(parsed!.Health, Math.trunc(995.5) & 0xffff); // f32 -> u16
  assert.equal(parsed!.PlayerHealthArmour.x, percentFromNibble(percentToNibble(88)));
  assert.equal(parsed!.PlayerHealthArmour.y, percentFromNibble(percentToNibble(25)));
  assert.equal(parsed!.AdditionalKeyWeapon, 0);
  assert.equal(parsed!.Siren, 0);
  assert.equal(parsed!.LandingGear, 0);
  assert.equal(parsed!.HasTrailer, false);
  assert.equal(parsed!.TrailerID, 0);
  assert.equal(parsed!.HydraThrustAngle, 0);
  const q = quantizedQuat(p.Rotation);
  assert.ok(Math.abs(parsed!.Rotation.x - q.x) < 1e-3);
  assert.ok(Math.abs(parsed!.Rotation.z - q.z) < 1e-3);
  assert.ok(Math.abs(parsed!.Rotation.w - q.w) < 1e-3);
  assertVecClose(parsed!.Velocity, p.Velocity, 1e-2);
});

test("vehicle roundtrip: siren, landing gear, hydra and trailer all present", () => {
  const p = vehicleFixture({
    LeftRight: 65535,
    UpDown: 300,
    Siren: 1,
    LandingGear: 1,
    HydraThrustAngle: 1200,
    HasTrailer: true,
    TrailerID: 77,
    Keys: 0xffff,
    AdditionalKeyWeapon: 63,
  });
  const parsed = roundtrip(p);
  assert.ok(parsed);
  assert.equal(parsed!.LeftRight, 65535);
  assert.equal(parsed!.UpDown, 300);
  assert.equal(parsed!.Keys, 0xffff);
  assert.equal(parsed!.AdditionalKeyWeapon, 63);
  assert.equal(parsed!.Siren, 1);
  assert.equal(parsed!.LandingGear, 1);
  assert.equal(parsed!.HydraThrustAngle, 1200);
  assert.equal(parsed!.HasTrailer, true);
  assert.equal(parsed!.TrailerID, 77);
});

test("vehicle roundtrip: zero velocity and identity rotation are exact", () => {
  const parsed = roundtrip(
    vehicleFixture({ Rotation: { x: 0, y: 0, z: 0, w: 1 }, Velocity: { x: 0, y: 0, z: 0 } }),
  );
  assert.ok(parsed);
  assert.deepEqual(parsed!.Rotation, { x: 0, y: 0, z: 0, w: 1 });
  assert.deepEqual(parsed!.Velocity, { x: 0, y: 0, z: 0 });
});

test("vehicle roundtrip: tiny velocity omits components without desync", () => {
  const parsed = roundtrip(
    vehicleFixture({ Velocity: { x: 0, y: -2e-6, z: 0 }, HasTrailer: true, TrailerID: 9 }),
  );
  assert.ok(parsed, "must not desync on the omitted components");
  assert.deepEqual(parsed!.Velocity, { x: 0, y: 0, z: 0 });
  assert.equal(parsed!.TrailerID, 9);
});

test("vehicle parse rejects truncated bodies", () => {
  const wire = PlayerVehicleSyncCodec.encode!(vehicleFixture()).toBytes();
  for (const cut of [1, 4, 12, 24, 34]) {
    assert.equal(parseIncomingVehicleSync(wire.subarray(1, 1 + cut)), null, `cut at ${cut}`);
  }
  assert.equal(parseIncomingVehicleSync(new Uint8Array(0)), null);
});
