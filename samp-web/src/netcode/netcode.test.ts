/**
 * Codec tests for the ported open.mp NetCode structs.
 *
 * Because several sync packets are DIRECTIONALLY asymmetric on the wire
 * (decode mirrors the C++ read = client->server form, encode mirrors the
 * C++ write = server->client form), each is tested against a hand-built
 * "0.3.7 client encoder" for decode and its server-format bytes for encode.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { BitStream } from "./bitstream.js";
import { SurfingType } from "./common.js";
import { PACKET, RPC } from "./ids.js";
import {
  PlayerConnectCodec,
  PlayerInitCodec,
  PlayerFootSyncCodec,
  PlayerAimSyncCodec,
  PlayerBulletSyncCodec,
  PlayerSpectatorSyncCodec,
  type PlayerConnect,
  type PlayerInit,
  type PlayerFootSync,
} from "./core.js";
import { PlayerVehicleSyncCodec, type PlayerVehicleSync } from "./vehicle.js";
import { PlayerChatMessageCodec, PlayerRequestChatMessageCodec } from "./core.js";
import { ShowDialogCodec, OnPlayerDialogResponseCodec } from "./dialog.js";
import { PlayerShowTextDrawCodec } from "./textdraw.js";
import { byPacketId, byRpcId, decodeUserPacket, encodeRpc } from "./index.js";

function roundtrip<T>(
  codec: { decode?: (bs: BitStream) => T | null; encode?: (v: T, bs?: BitStream) => BitStream },
  value: T,
): T {
  const enc = codec.encode!;
  const dec = codec.decode!;
  const bytes = enc(value).toBytes();
  const out = dec(new BitStream(bytes));
  assert.notEqual(out, null, "decode(encode(x)) must not fail");
  return out as T;
}

// ---------------------------------------------------------------------------
// PlayerConnect (RPC 25)
// ---------------------------------------------------------------------------

test("PlayerConnect encode -> decode roundtrip (0.3.7 form)", () => {
  const p: PlayerConnect = {
    VersionNumber: 4057, // 0.3.7
    Modded: 0,
    Name: "Test_Player",
    ChallengeResponse: 0x11223344,
    Key: "18503586124658642756345",
    VersionString: "0.3.7-R5",
  };
  const out = roundtrip(PlayerConnectCodec, p);
  assert.equal(out.VersionNumber, 4057);
  assert.equal(out.Name, "Test_Player");
  assert.equal(out.ChallengeResponse, 0x11223344);
  assert.equal(out.VersionString, "0.3.7-R5");
  // 0.3.7-R5 clients do NOT append the OMP uint32.
  assert.equal(out.IsUsingOfficialClient, undefined);
  assert.equal(out.OmpVersion, undefined);
});

test("PlayerConnect with OMP negotiation extension", () => {
  const p: PlayerConnect = {
    VersionNumber: 4057,
    Modded: 0,
    Name: "ompuser",
    ChallengeResponse: 999,
    Key: "0123456789abcdef",
    VersionString: "0.3.7-R5",
    IsUsingOfficialClient: true,
    OmpVersion: 0x03000a00,
  };
  const out = roundtrip(PlayerConnectCodec, p);
  assert.equal(out.IsUsingOfficialClient, true);
  assert.equal(out.OmpVersion, 0x03000a00);
});

test("PlayerConnect wire bytes are exactly the server's read order", () => {
  const bs = PlayerConnectCodec.encode!({
    VersionNumber: 4057,
    Modded: 1,
    Name: "abc",
    ChallengeResponse: 7,
    Key: "k",
    VersionString: "v",
  })!;
  const bytes = bs.toBytes();
  // u32 LE version (4057 = 0x0FD9), u8 modded, dynStr8 "abc", u32 LE challenge, ...
  assert.deepEqual(Array.from(bytes.subarray(0, 5)), [0xd9, 0x0f, 0x00, 0x00, 0x01]);
  assert.deepEqual(Array.from(bytes.subarray(5, 9)), [0x03, 0x61, 0x62, 0x63]);
});

// ---------------------------------------------------------------------------
// PlayerInit (RPC 139)
// ---------------------------------------------------------------------------

test("PlayerInit encode -> decode roundtrip", () => {
  const p: PlayerInit = {
    EnableZoneNames: true,
    UsePlayerPedAnims: false,
    AllowInteriorWeapons: true,
    UseLimitGlobalChatRadius: true,
    LimitGlobalChatRadius: 200.5,
    EnableStuntBonus: false,
    SetNameTagDrawDistance: 70.25,
    DisableInteriorEnterExits: true,
    DisableNameTagLOS: false,
    ManualVehicleEngineAndLights: true,
    SetSpawnInfoCount: 42,
    PlayerID: 7,
    ShowNameTags: true,
    ShowPlayerMarkers: 1,
    SetWorldTime: 12,
    SetWeather: 8,
    SetGravity: Math.fround(0.008), // f32 on the wire
    LanMode: false,
    SetDeathDropAmount: 0,
    Instagib: false,
    OnFootRate: 30,
    InCarRate: 40,
    WeaponRate: 50,
    Multiplier: 1,
    LagCompensation: 1,
    ServerName: "open.mp test server",
    VehicleModels: (() => {
      const models = new Uint8Array(212);
      models[16] = 1; // model 416 (helicopter) available
      return models;
    })(),
    EnableVehicleFriendlyFire: 1,
  };
  const out = roundtrip(PlayerInitCodec, p);
  assert.deepEqual(out, p);
  // leading bits pack: zone=1, pedanims=0, interiorweapons=1, limit=1, (f32), stunt=0...
  const bytes = PlayerInitCodec.encode!(p)!.toBytes();
  assert.equal((bytes[0] >> 7) & 1, 1); // EnableZoneNames
  assert.equal((bytes[0] >> 6) & 1, 0); // UsePlayerPedAnims
  assert.equal((bytes[0] >> 5) & 1, 1); // AllowInteriorWeapons
});

// ---------------------------------------------------------------------------
// PlayerFootSync (packet 207)
// ---------------------------------------------------------------------------

/** Builds the CLIENT -> SERVER form of packet 207 (after the packet id byte). */
function buildClientFootSync(p: PlayerFootSync): Uint8Array {
  const bs = new BitStream();
  bs.writeU16(p.LeftRight);
  bs.writeU16(p.UpDown);
  bs.writeU16(p.Keys);
  bs.writeVec3(p.Position);
  // Raw quat = glm::quat memory order, forced to w,x,y,z by the SDK (GLM_FORCE_QUAT_DATA_WXYZ).
  bs.writeF32(p.Rotation.w);
  bs.writeF32(p.Rotation.x);
  bs.writeF32(p.Rotation.y);
  bs.writeF32(p.Rotation.z);
  bs.writeU8(p.HealthArmour.x); // 2 raw bytes client->server
  bs.writeU8(p.HealthArmour.y);
  bs.writeU8(p.WeaponAdditionalKey);
  bs.writeU8(p.SpecialAction);
  bs.writeVec3(p.Velocity); // raw vec3 client->server
  bs.writeVec3(p.SurfingData.offset);
  bs.writeU16(p.SurfingData.type === SurfingType.Vehicle ? p.SurfingData.id : 0);
  bs.writeU16(p.AnimationID);
  bs.writeU16(p.AnimationFlags);
  return bs.toBytes();
}

test("PlayerFootSync decode (client -> server form)", () => {
  const p: PlayerFootSync = {
    PlayerID: 3,
    LeftRight: 128,
    UpDown: 65400,
    Keys: 6,
    WeaponAdditionalKey: 0x86, // weapon 6, additional key 2
    SpecialAction: 0,
    Position: { x: 1950.5, y: -2200.25, z: 13.75 },
    Rotation: {
      x: Math.fround(0.1),
      y: Math.fround(0.2),
      z: Math.fround(0.3),
      w: Math.fround(Math.sqrt(1 - 0.01 - 0.04 - 0.09)),
    },
    HealthArmour: { x: 88, y: 42 },
    Velocity: { x: 1.5, y: -0.5, z: 0 },
    AnimationID: 0,
    AnimationFlags: 0,
    SurfingData: { type: SurfingType.Vehicle, id: 5, offset: { x: 0, y: 0, z: 1 } },
  };
  const body = buildClientFootSync(p);
  const decoded = PlayerFootSyncCodec.decode!(new BitStream(body));
  assert.ok(decoded);
  assert.equal(decoded.LeftRight, 128);
  assert.equal(decoded.UpDown, 65400);
  assert.equal(decoded.Keys, 6);
  assert.equal(decoded.WeaponAdditionalKey, 0x86);
  assert.deepEqual(decoded.Position, p.Position);
  assert.deepEqual(decoded.Rotation, p.Rotation);
  assert.deepEqual(decoded.HealthArmour, { x: 88, y: 42 });
  assert.deepEqual(decoded.Velocity, p.Velocity);
  assert.equal(decoded.SurfingData.type, SurfingType.Vehicle);
  assert.equal(decoded.SurfingData.id, 5);

  // full-packet helper: [207][body]
  const full = new Uint8Array(body.length + 1);
  full[0] = PACKET.PlayerFootSync;
  full.set(body, 1);
  const viaHelper = decodeUserPacket(PACKET.PlayerFootSync, full) as PlayerFootSync;
  assert.ok(viaHelper);
  assert.equal(viaHelper.LeftRight, 128);
});

test("PlayerFootSync encode (server -> client form)", () => {
  const p: PlayerFootSync = {
    PlayerID: 9,
    LeftRight: 0,
    UpDown: 65400,
    Keys: 6,
    WeaponAdditionalKey: 0x24,
    SpecialAction: 7,
    Position: { x: 100, y: 200, z: 300 },
    Rotation: { x: 0, y: 0, z: 0.70710678, w: 0.70710678 },
    HealthArmour: { x: 98, y: 57 },
    Velocity: { x: 5, y: 0, z: -5 },
    AnimationID: 1180,
    AnimationFlags: 0x41,
    SurfingData: { type: SurfingType.None, id: 0, offset: { x: 0, y: 0, z: 0 } },
  };
  const bytes = PlayerFootSyncCodec.encode!(p)!.toBytes();
  assert.equal(bytes[0], PACKET.PlayerFootSync);
  const reader = new BitStream(bytes);
  assert.equal(reader.readU8(), PACKET.PlayerFootSync);
  assert.equal(reader.readU16(), 9);
  assert.equal(reader.readBit(), false); // LeftRight == 0 -> single 0 bit
  assert.equal(reader.readBit(), true); // UpDown > 0 -> flag + u16
  assert.equal(reader.readU16(), 65400);
  assert.equal(reader.readU16(), 6); // keys
  assert.deepEqual(reader.readVec3(), p.Position);
  const q = reader.readNormQuat(); // compressed quaternion server->client
  assert.ok(q);
  assert.ok(Math.abs(q.z - p.Rotation.z) < 0.001);
  assert.equal(reader.readU8(), 0xe9); // nibble pair: 98->0xE, 57->0x9
  assert.equal(reader.readU8(), 0x24);
  assert.equal(reader.readU8(), 7);
  const vel = reader.readVector(); // compressed velocity server->client
  assert.ok(vel);
  assert.ok(Math.abs(vel.x - 5) < 0.05);
  assert.equal(reader.readBit(), false); // no surfing
  assert.equal(reader.readBit(), true); // animation present
  assert.equal(reader.readU16(), 1180);
  assert.equal(reader.readU16(), 0x41);
});

// ---------------------------------------------------------------------------
// PlayerVehicleSync (packet 200)
// ---------------------------------------------------------------------------

function buildClientVehicleSync(p: PlayerVehicleSync): Uint8Array {
  const bs = new BitStream();
  bs.writeU16(p.VehicleID);
  bs.writeU16(p.LeftRight);
  bs.writeU16(p.UpDown);
  bs.writeU16(p.Keys);
  // Raw quat = glm::quat memory order, forced to w,x,y,z by the SDK (GLM_FORCE_QUAT_DATA_WXYZ).
  bs.writeF32(p.Rotation.w);
  bs.writeF32(p.Rotation.x);
  bs.writeF32(p.Rotation.y);
  bs.writeF32(p.Rotation.z);
  bs.writeVec3(p.Position);
  bs.writeVec3(p.Velocity);
  bs.writeF32(p.Health); // client sends vehicle health as FLOAT
  bs.writeU8(p.PlayerHealthArmour.x);
  bs.writeU8(p.PlayerHealthArmour.y);
  bs.writeU8(p.AdditionalKeyWeapon);
  bs.writeU8(p.Siren);
  bs.writeU8(p.LandingGear);
  bs.writeU16(p.TrailerID);
  bs.writeU32(p.HydraThrustAngle);
  return bs.toBytes();
}

test("PlayerVehicleSync decode (client -> server form)", () => {
  const p: PlayerVehicleSync = {
    PlayerID: 0,
    VehicleID: 77,
    LeftRight: 300,
    UpDown: 0,
    Keys: 128,
    Rotation: { x: 0, y: 0, z: 0.5, w: Math.fround(0.866) },
    Position: { x: -500, y: 1000, z: 50 },
    Velocity: { x: 30, y: -10, z: 0 },
    Health: 995.5,
    PlayerHealthArmour: { x: 100, y: 0 },
    AdditionalKeyWeapon: 0x19,
    Siren: 1,
    LandingGear: 0,
    TrailerID: 456,
    HasTrailer: true,
    HydraThrustAngle: 0,
  };
  const decoded = PlayerVehicleSyncCodec.decode!(new BitStream(buildClientVehicleSync(p)));
  assert.ok(decoded);
  assert.equal(decoded.VehicleID, 77);
  assert.equal(decoded.LeftRight, 300);
  assert.equal(decoded.UpDown, 0);
  assert.deepEqual(decoded.Rotation, p.Rotation);
  assert.deepEqual(decoded.Position, p.Position);
  assert.deepEqual(decoded.Velocity, p.Velocity);
  assert.equal(decoded.Health, 995.5); // float, not u16
  assert.deepEqual(decoded.PlayerHealthArmour, { x: 100, y: 0 });
  assert.equal(decoded.Siren, 1);
  assert.equal(decoded.TrailerID, 456);
});

test("PlayerVehicleSync encode (server -> client form)", () => {
  const p: PlayerVehicleSync = {
    PlayerID: 4,
    VehicleID: 77,
    LeftRight: 300,
    UpDown: 0,
    Keys: 4,
    Rotation: { x: 0, y: 0, z: 0, w: 1 },
    Position: { x: 1, y: 2, z: 3 },
    Velocity: { x: 1, y: 2, z: 3 },
    Health: 65000,
    PlayerHealthArmour: { x: 100, y: 100 },
    AdditionalKeyWeapon: 0,
    Siren: 1,
    LandingGear: 1,
    TrailerID: 0,
    HasTrailer: false,
    HydraThrustAngle: 20000,
  };
  const bytes = PlayerVehicleSyncCodec.encode!(p)!.toBytes();
  assert.equal(bytes[0], PACKET.PlayerVehicleSync);
  const reader = new BitStream(bytes);
  assert.equal(reader.readU8(), PACKET.PlayerVehicleSync);
  assert.equal(reader.readU16(), 4); // player id
  assert.equal(reader.readU16(), 77); // vehicle id
  assert.equal(reader.readU16(), 300);
  assert.equal(reader.readU16(), 0);
  assert.equal(reader.readU16(), 4);
  reader.readNormQuat();
  assert.deepEqual(reader.readVec3(), p.Position);
  reader.readVector(); // compressed velocity
  assert.equal(reader.readU16(), 65000); // vehicle health is u16 server->client
  assert.equal(reader.readU8(), 0xff); // nibble pair 100|100 -> 0xF|0xF
  assert.equal(reader.readU8(), 0); // additional key / weapon
  assert.equal(reader.readBit(), true); // siren
  assert.equal(reader.readBit(), true); // landing gear
  assert.equal(reader.readBit(), true); // hydra thrust present
  assert.equal(reader.readU32(), 20000);
  assert.equal(reader.readBit(), false); // no trailer
});

// ---------------------------------------------------------------------------
// PlayerAimSync (packet 203)
// ---------------------------------------------------------------------------

test("PlayerAimSync decode(encode) roundtrip (fields symmetric, encode has prefix)", () => {
  const p = {
    PlayerID: 12,
    AimZ: 14.5,
    CamFrontVector: { x: Math.fround(0.577), y: Math.fround(0.577), z: Math.fround(0.577) },
    CamPos: { x: 100, y: 200, z: 300 },
    ZoomWepState: 0x45,
    AspectRatio: 0x34,
    CamMode: 4,
  };
  const bytes = PlayerAimSyncCodec.encode!(p)!.toBytes();
  assert.equal(bytes[0], PACKET.PlayerAimSync);
  assert.deepEqual(Array.from(bytes.subarray(1, 3)), [12, 0]); // u16 LE player id
  const decoded = PlayerAimSyncCodec.decode!(new BitStream(bytes.subarray(3)));
  assert.ok(decoded);
  assert.equal(decoded.CamMode, 4);
  assert.deepEqual(decoded.CamFrontVector, p.CamFrontVector);
  assert.deepEqual(decoded.CamPos, p.CamPos);
  assert.equal(decoded.AimZ, 14.5);
  assert.equal(decoded.ZoomWepState, 0x45);
  assert.equal(decoded.AspectRatio, 0x34);
});

// ---------------------------------------------------------------------------
// PlayerBulletSync (packet 206)
// ---------------------------------------------------------------------------

test("PlayerBulletSync decode(encode) roundtrip", () => {
  const p = {
    PlayerID: 1,
    HitType: 3,
    HitID: 456,
    Origin: { x: 1.5, y: 2.5, z: 3.5 },
    HitPos: { x: 4.5, y: 5.5, z: 6.5 },
    Offset: { x: Math.fround(0.1), y: Math.fround(0.2), z: Math.fround(0.3) },
    WeaponID: 24,
  };
  const bytes = PlayerBulletSyncCodec.encode!(p)!.toBytes();
  assert.equal(bytes[0], PACKET.PlayerBulletSync);
  const decoded = PlayerBulletSyncCodec.decode!(new BitStream(bytes.subarray(3)));
  assert.ok(decoded);
  assert.deepEqual(decoded, {
    PlayerID: 0, // client->server form has no player id (sender implicit)
    HitType: 3,
    HitID: 456,
    Origin: p.Origin,
    HitPos: p.HitPos,
    Offset: p.Offset,
    WeaponID: 24,
  });
});

// ---------------------------------------------------------------------------
// PlayerSpectatorSync (packet 212)
// ---------------------------------------------------------------------------

test("PlayerSpectatorSync decode (client -> server, raw LR/UD)", () => {
  const bs = new BitStream();
  bs.writeU16(1000);
  bs.writeU16(60000);
  bs.writeU16(8);
  bs.writeVec3({ x: 500, y: -500, z: 40 });
  const decoded = PlayerSpectatorSyncCodec.decode!(new BitStream(bs.toBytes()));
  assert.ok(decoded);
  assert.equal(decoded.LeftRight, 1000);
  assert.equal(decoded.UpDown, 60000);
  assert.equal(decoded.Keys, 8);
  assert.deepEqual(decoded.Position, { x: 500, y: -500, z: 40 });
});

test("PlayerSpectatorSync encode (server -> client, conditional LR/UD)", () => {
  const bytes = PlayerSpectatorSyncCodec.encode!({
    LeftRight: 0,
    UpDown: 65535,
    Keys: 8,
    Position: { x: 1, y: 2, z: 3 },
  })!.toBytes();
  assert.equal(bytes[0], PACKET.PlayerSpectatorSync);
  const reader = new BitStream(bytes);
  assert.equal(reader.readU8(), PACKET.PlayerSpectatorSync);
  assert.equal(reader.readBit(), false); // LR == 0 omitted
  assert.equal(reader.readBit(), true);
  assert.equal(reader.readU16(), 65535);
  assert.equal(reader.readU16(), 8);
  assert.deepEqual(reader.readVec3(), { x: 1, y: 2, z: 3 });
});

// ---------------------------------------------------------------------------
// Chat (RPC 101)
// ---------------------------------------------------------------------------

test("PlayerChatMessage encode -> decode roundtrip (server broadcast form)", () => {
  const p = { PlayerID: 42, message: "hello from the other side" };
  const out = roundtrip(PlayerChatMessageCodec, p);
  assert.deepEqual(out, p);
});

test("PlayerRequestChatMessage decode (client -> server form)", () => {
  const bs = new BitStream();
  bs.writeDynStr8("/me waves");
  const out = PlayerRequestChatMessageCodec.decode!(new BitStream(bs.toBytes()));
  assert.deepEqual(out, { message: "/me waves" });
  // The request variant has no C++ write (server never sends it), so a client
  // composes it directly with the BitStream; the broadcast variant encodes via
  // the registry (first codec for id 101 that HAS an encode).
  const bytes = encodeRpc(RPC.PlayerChatMessage, { PlayerID: 42, message: "hi" });
  const back = PlayerChatMessageCodec.decode!(new BitStream(bytes));
  assert.deepEqual(back, { PlayerID: 42, message: "hi" });
});

// ---------------------------------------------------------------------------
// Dialog (RPC 61/62)
// ---------------------------------------------------------------------------

test("ShowDialog encode -> decode roundtrip (huffman body)", () => {
  const p = {
    ID: 1337,
    Style: 1,
    Title: "Login",
    FirstButton: "OK",
    SecondButton: "Cancel",
    Body: "Welcome!\nPlease enter your password:\t\t(tabbed)",
  };
  const bytes = ShowDialogCodec.encode!(p)!.toBytes();
  // i16 id LE, u8 style
  assert.deepEqual(Array.from(bytes.subarray(0, 3)), [0x39, 0x05, 1]);
  const out = ShowDialogCodec.decode!(new BitStream(bytes));
  assert.ok(out);
  assert.deepEqual(out, p);
});

test("OnPlayerDialogResponse roundtrip", () => {
  const p = { ID: 1337, Response: 1, ListItem: 3, Text: "input text" };
  const out = roundtrip(OnPlayerDialogResponseCodec, p);
  assert.deepEqual(out, p);
});

// ---------------------------------------------------------------------------
// Textdraw (RPC 134)
// ---------------------------------------------------------------------------

test("PlayerShowTextDraw encode -> decode roundtrip", () => {
  const p = {
    PlayerTextDraw: false,
    TextDrawID: 512,
    UseBox: true,
    Alignment: 2,
    Proportional: true,
    LetterSize: { x: 0.5, y: 1.0 },
    LetterColour: { r: 0xff, g: 0xff, b: 0xff, a: 0xff },
    TextSize: { x: 200.0, y: 100.0 },
    BoxColour: { r: 0x00, g: 0x00, b: 0x00, a: 0x80 },
    Shadow: 1,
    Outline: 0,
    BackgroundColour: { r: 0x11, g: 0x22, b: 0x33, a: 0x44 },
    Style: 2,
    Selectable: true,
    Position: { x: 320.0, y: 240.0 },
    Model: 411,
    Rotation: { x: 0, y: 0, z: 90 },
    Zoom: 1.0,
    Color1: -1,
    Color2: -1, // 65535 masked into i16 reads back as -1
    Text: "Textdraw text with spaces",
  };
  const bytes = PlayerShowTextDrawCodec.encode!(p)!.toBytes();
  // flags byte: UseBox | Alignment<<1 | Proportional<<4 = 1 | 4 | 16 = 21
  assert.deepEqual(Array.from(bytes.subarray(0, 4)), [0x00, 0x02, 21, 0x00]);
  const out = PlayerShowTextDrawCodec.decode!(new BitStream(bytes));
  assert.ok(out);
  assert.deepEqual(out, p);
});

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

test("registry covers every codec with unique names", () => {
  const rpcCount = Array.from(byRpcId.values()).reduce((n, l) => n + l.length, 0);
  const packetCount = Array.from(byPacketId.values()).reduce((n, l) => n + l.length, 0);
  assert.equal(rpcCount + packetCount, 178); // every struct in every NetCode hpp
  // spot checks
  assert.equal(byRpcId.get(RPC.PlayerConnect)?.[0].name, "PlayerConnect");
  assert.equal(byRpcId.get(RPC.PlayerInit)?.[0].name, "PlayerInit");
  assert.equal(byPacketId.get(PACKET.PlayerFootSync)?.[0].name, "PlayerFootSync");
  assert.equal(byPacketId.get(PACKET.PlayerVehicleSync)?.[0].name, "PlayerVehicleSync");
  assert.equal(byPacketId.get(201)?.[0].name, "PlayerRconCommand");
  // shared ids expose all variants
  assert.equal(byRpcId.get(101)?.length, 2);
  assert.equal(byRpcId.get(129)?.length, 3);
});

test("decodeUserPacket validates the leading id byte", () => {
  const bs = new BitStream();
  bs.writeU16(5); // target player
  bs.writeU16(6); // target actor
  const body = bs.toBytes();
  const full = new Uint8Array(body.length + 1);
  full[0] = PACKET.PlayerWeaponsUpdate;
  full.set(body, 1);
  const out = decodeUserPacket(PACKET.PlayerWeaponsUpdate, full) as { TargetPlayer: number; TargetActor: number };
  assert.deepEqual(out, { TargetPlayer: 5, TargetActor: 6, WeaponData: [] });
  const wrong = new Uint8Array(full);
  wrong[0] = 0xff;
  assert.equal(decodeUserPacket(PACKET.PlayerWeaponsUpdate, wrong), null);
});
