import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  encodeAimSync, encodeFootSync, encodePassengerSync, encodeVehicleSync,
  type LocalAimState, type LocalPassengerState, type LocalPlayerState, type LocalVehicleState,
} from "../client/samp-session.js";
import { BitStream } from "../netcode/bitstream.js";
import { PlayerAimSyncCodec, PlayerFootSyncCodec, PlayerPassengerSyncCodec, PlayerVehicleSyncCodec } from "../netcode/index.js";
import { neutralizeCachedInput, type CachedInputSnapshot } from "./cached-input-neutralization.js";

function fixture(): CachedInputSnapshot {
  const position = { x: 2453, y: -1655, z: 13.9 };
  return {
    localState: { position, rotation: { x: 0, y: 0, z: .5, w: .8660254 }, keys: 0xffff, leftRight: 0xff80, upDown: 128, velocity: { x: .2, y: .3, z: -.1 }, health: 77, armour: 23, weapon: 22 | 0xc0, specialAction: 1 },
    vehicleState: { position, rotation: { x: .1, y: .2, z: .3, w: .9 }, vehicleId: 5, streamGeneration: 17, velocity: { x: .5, y: .1, z: -.2 }, keys: 0xffff, leftRight: 128, upDown: 0xff80, health: 450, playerHealth: 77, playerArmour: 23, weapon: 29 | 0x80, siren: 1, landingGear: 1, trailerId: 6, hydraThrustAngle: 25 },
    passengerState: { position, vehicleId: 5, streamGeneration: 17, seat: 3, keys: 0xffff, leftRight: 128, upDown: 128, driveBy: true, cuffed: true, additionalKey: 3, weapon: 28, health: 77, armour: 23 },
    aimState: { camMode: 53, camFront: { x: 0, y: 1, z: 0 }, camPos: { x: 2450, y: -1657, z: 14 }, aimZ: 14, zoomWeaponState: 0xc0 | 21, aspectRatio: 178 },
  };
}
function freezeDeep(value: object): void {
  for (const child of Object.values(value)) if (child !== null && typeof child === "object") freezeDeep(child);
  Object.freeze(value);
}

describe("pure worker cached-input neutralization preparation", () => {
  describe("negative cases", () => {
    test("cannot mutate frozen old snapshots or share returned nested poses across modes", () => {
      const input = fixture(), before = structuredClone(input); freezeDeep(input);
      const out = neutralizeCachedInput(input);
      out.localState!.position.x = -1; out.localState!.rotation!.w = 0;
      out.vehicleState!.velocity!.x = -4; out.passengerState!.position.z = 90;
      out.aimRelease!.camFront.y = -1; out.aimRelease!.camPos.x = -2;
      assert.deepEqual(input, before);
      assert.equal(out.vehicleState!.position.x, 2453, "foot mutation cannot move copied vehicle");
      assert.equal(out.vehicleState!.position.z, 13.9, "passenger mutation cannot move copied vehicle");
    });
    test("clears every held key/axis, packed additional key and passenger drive-by without changing physical velocity", () => {
      const out = neutralizeCachedInput(fixture());
      for (const state of [out.localState, out.vehicleState, out.passengerState]) {
        assert.equal(state!.keys, 0); assert.equal(state!.leftRight, 0); assert.equal(state!.upDown, 0);
      }
      assert.deepEqual(out.localState!.velocity, { x: .2, y: .3, z: -.1 });
      assert.equal(out.localState!.weapon, 22); assert.equal(out.vehicleState!.weapon, 29);
      assert.equal(out.passengerState!.additionalKey, 0); assert.equal(out.passengerState!.driveBy, false);
      assert.equal(out.aimState, null); assert.equal(out.aimRelease!.camMode, 4);
    });
    test("never manufactures a seat, driver state, aim release or weapon from absent cached state", () => {
      const empty = { localState: null, vehicleState: null, passengerState: null, aimState: null };
      assert.deepEqual(neutralizeCachedInput(empty), { ...empty, aimRelease: null });
      const foot = neutralizeCachedInput({ ...empty, localState: { position: { x: 1, y: 2, z: 3 } } });
      assert.equal(foot.localState!.weapon, undefined); assert.equal(foot.localState!.health, undefined);
      assert.equal(foot.vehicleState, null); assert.equal(foot.passengerState, null);
    });
  });
  describe("positive cases", () => {
    test("preserves pose, posture/cuffs, vitals, weapon identity, seat, generation and physical vehicle motion", () => {
      const input = fixture(), out = neutralizeCachedInput(input);
      const foot: LocalPlayerState = { ...input.localState!, keys: 0, leftRight: 0, upDown: 0, weapon: 22 };
      const vehicle: LocalVehicleState = { ...input.vehicleState!, keys: 0, leftRight: 0, upDown: 0, weapon: 29 };
      const passenger: LocalPassengerState = { ...input.passengerState!, keys: 0, leftRight: 0, upDown: 0, driveBy: false, additionalKey: 0 };
      assert.deepEqual(out.localState, foot); assert.deepEqual(out.vehicleState, vehicle); assert.deepEqual(out.passengerState, passenger);
      assert.equal(out.localState!.specialAction, 1); assert.equal(out.passengerState!.cuffed, true);
    });
    test("clears stale foot velocity only when the separate explicit policy is requested", () => {
      const input = fixture(), before = structuredClone(input);
      const out = neutralizeCachedInput(input, { clearStaleFootVelocity: true });
      assert.deepEqual(out.localState!.velocity, { x: 0, y: 0, z: 0 });
      assert.deepEqual(out.vehicleState!.velocity, input.vehicleState!.velocity);
      assert.deepEqual(input, before);
      const sparse = neutralizeCachedInput({ localState: { position: { x: 0, y: 0, z: 10 } }, vehicleState: null, passengerState: null, aimState: null });
      assert.equal(sparse.localState!.velocity, undefined, "default policy does not invent measured velocity");
    });
    test("releases each camera aim mode while preserving every ammo/reload state and zoom bit", () => {
      for (const camMode of [4, 5, 7, 53, 65]) for (const weaponState of [0, 1, 2, 3]) {
        const input = fixture(); input.aimState = { ...input.aimState!, camMode, zoomWeaponState: (weaponState << 6) | 27 };
        const out = neutralizeCachedInput(input);
        const expected: LocalAimState = { ...input.aimState, camMode: 4 };
        assert.deepEqual(out.aimRelease, expected); assert.equal(out.aimState, null);
        assert.equal((out.aimRelease!.zoomWeaponState >>> 6) & 3, weaponState);
      }
    });
    test("ordinary wire encoders expose neutral controls without changing authority or cancelling reload", () => {
      const out = neutralizeCachedInput(fixture());
      const foot = PlayerFootSyncCodec.decode!(new BitStream(encodeFootSync(out.localState!)))!;
      const driver = PlayerVehicleSyncCodec.decode!(new BitStream(encodeVehicleSync(out.vehicleState!)))!;
      const passenger = PlayerPassengerSyncCodec.decode!(new BitStream(encodePassengerSync(out.passengerState!)))!;
      const aim = PlayerAimSyncCodec.decode!(new BitStream(encodeAimSync(out.aimRelease!)))!;
      assert.equal(foot.Keys, 0); assert.equal(foot.WeaponAdditionalKey, 22); assert.ok(Math.abs(foot.Velocity.z + .1) < 1e-6, "falling velocity survives the wire");
      assert.equal(driver.VehicleID, 5); assert.equal(driver.Keys, 0); assert.equal(driver.AdditionalKeyWeapon, 29);
      assert.equal(driver.Health, 450); assert.equal(driver.PlayerHealthArmour.x, 77);
      const packed = passenger.DriveBySeatAdditionalKeyWeapon;
      assert.equal(packed & 0x3f, 3); assert.equal((packed >>> 6) & 1, 0); assert.equal((packed >>> 7) & 1, 1);
      assert.equal((packed >>> 8) & 0x3f, 28); assert.equal((packed >>> 14) & 3, 0);
      assert.equal(aim.CamMode, 4); assert.equal(aim.ZoomWepState, 0xc0 | 21);
    });
    test("is deterministic, and re-neutralizing the returned cache produces no second aim release", () => {
      const input = fixture(), a = neutralizeCachedInput(input), b = neutralizeCachedInput(input);
      assert.deepEqual(a, b); assert.notEqual(a.vehicleState, b.vehicleState);
      const again = neutralizeCachedInput(a);
      assert.deepEqual(again.localState, a.localState); assert.deepEqual(again.vehicleState, a.vehicleState); assert.deepEqual(again.passengerState, a.passengerState);
      assert.equal(again.aimRelease, null);
    });
  });
});
