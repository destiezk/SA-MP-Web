/**
 * Tests for the server->client passenger sync (packet 211 relay) parser. Golden
 * bytes come from `PlayerPassengerSyncCodec.encode` — the byte-verified netcode
 * codec, whose layout mirrors open.mp's `PlayerPassengerSync::write`
 * (vehicle.hpp): the encode emits `[211][u16 PlayerID][u16 VehicleID]
 * [u16 DriveBySeatAdditionalKeyWeapon][u8 health][u8 armour][u16 LeftRight]
 * [u16 UpDown][u16 Keys][vec3 Position]`; the wire strips the packet id byte,
 * so the relay body is `.slice(1)` of it.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { PlayerPassengerSyncCodec } from "../netcode/index.js";
import { parseIncomingPassengerSync, passengerSeatId } from "./incoming-passenger.js";

/** The relay body the server sends: the codec's encode minus the packet id byte. */
type RelayPassenger = Parameters<NonNullable<typeof PlayerPassengerSyncCodec.encode>>[0];
function relayBody(passenger: RelayPassenger): Uint8Array {
  return PlayerPassengerSyncCodec.encode!(passenger).toBytes().slice(1);
}

test("parseIncomingPassengerSync rejects malformed bodies", () => {
  assert.equal(parseIncomingPassengerSync(new Uint8Array(0)), null);
  assert.equal(parseIncomingPassengerSync(new Uint8Array(25)), null); // one byte short
  const full = relayBody({
    PlayerID: 4,
    VehicleID: 411,
    // seat 1 (front passenger) + driveBy bit + deagle (24) weapon byte
    DriveBySeatAdditionalKeyWeapon: (24 << 8) | 0x41,
    HealthArmour: { x: 73, y: 40 },
    LeftRight: 0,
    UpDown: 0,
    Keys: 0,
    Position: { x: 2100, y: -1100, z: 24 },
  });
  assert.equal(parseIncomingPassengerSync(full.slice(0, full.length - 1)), null); // truncated
});

test("parseIncomingPassengerSync decodes the codec-encoded relay (oracle)", () => {
  const passenger = {
    PlayerID: 6,
    VehicleID: 411,
    // low byte: SeatID=1 | DriveBy(bit6) | Cuffed(bit7)=0; high byte: WeaponID=24
    DriveBySeatAdditionalKeyWeapon: (24 << 8) | 0x41,
    HealthArmour: { x: 73, y: 40 }, // two RAW bytes on the wire (not the nibble pair)
    LeftRight: 0x0080,
    UpDown: 0xff80,
    Keys: 4,
    Position: { x: 2100.5, y: -1100.25, z: 24.75 },
  };
  const parsed = parseIncomingPassengerSync(relayBody(passenger));
  assert.ok(parsed, "relay must parse");
  assert.equal(parsed.PlayerID, 6);
  assert.equal(parsed.VehicleID, 411);
  assert.equal(parsed.DriveBySeatAdditionalKeyWeapon, (24 << 8) | 0x41);
  assert.equal(parsed.HealthArmour.x, 73);
  assert.equal(parsed.HealthArmour.y, 40);
  assert.equal(parsed.LeftRight, 0x0080);
  assert.equal(parsed.UpDown, 0xff80);
  assert.equal(parsed.Keys, 4);
  const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-3, `${a} != ${b}`);
  near(parsed.Position.x, passenger.Position.x);
  near(parsed.Position.y, passenger.Position.y);
  near(parsed.Position.z, passenger.Position.z);
});

test("parseIncomingPassengerSync consumes exactly the 26-byte relay body", () => {
  const body = relayBody({
    PlayerID: 9,
    VehicleID: 1,
    DriveBySeatAdditionalKeyWeapon: 2, // rear-left seat, no weapon
    HealthArmour: { x: 100, y: 0 },
    LeftRight: 0,
    UpDown: 0,
    Keys: 0,
    Position: { x: 0, y: 0, z: 0 },
  });
  assert.equal(body.length, 26); // u16 + u16 + u16 + u8 + u8 + u16 + u16 + u16 + vec3

  // Health/armour above 100 stay single bytes only after encode truncation; the
  // parser reads back exactly what the server wrote.
  const parsed = parseIncomingPassengerSync(body);
  assert.ok(parsed);
  assert.equal(parsed.HealthArmour.x, 100);
});

test("passengerSeatId extracts the low 6 bits (SA-MP seat index)", () => {
  assert.equal(passengerSeatId({ DriveBySeatAdditionalKeyWeapon: (24 << 8) | 0x41 }), 1);
  assert.equal(passengerSeatId({ DriveBySeatAdditionalKeyWeapon: 2 }), 2);
  assert.equal(passengerSeatId({ DriveBySeatAdditionalKeyWeapon: 0x3f }), 0x3f);
  // driveBy/cuffed/weapon/additionalKey bits never leak into the seat index.
  assert.equal(passengerSeatId({ DriveBySeatAdditionalKeyWeapon: 0xffff }), 0x3f);
});
