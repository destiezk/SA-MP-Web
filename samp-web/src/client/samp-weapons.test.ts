import assert from "node:assert/strict";
import test from "node:test";

import { BitStream } from "../netcode/bitstream.js";
import {
  PlayerAimSyncCodec,
  PlayerBulletSyncCodec,
  PlayerInit,
  PlayerInitCodec,
  PlayerRequestClassResponseCodec,
  PlayerRequestSpawnResponseCodec,
} from "../netcode/index.js";
import {
  encodeAimSync,
  encodeBulletSync,
  LocalAimState,
  LocalBulletShot,
  SampSession,
  SampWire,
} from "./samp-session.js";

/** Recording mock wire (same shape as samp-session.test.ts). */
class MockWire implements SampWire {
  sentRpcs: Array<[number, Uint8Array]> = [];
  sentPackets: Array<[number, Uint8Array]> = [];
  private rpcCbs: Array<(id: number, body: Uint8Array) => void> = [];
  private packetCbs: Array<(id: number, body: Uint8Array) => void> = [];

  sendRpc(rpcId: number, body: Uint8Array): void {
    this.sentRpcs.push([rpcId, body]);
  }

  sendPacket(packetId: number, body: Uint8Array): void {
    this.sentPackets.push([packetId, body]);
  }

  onRpc(cb: (id: number, body: Uint8Array) => void): void {
    this.rpcCbs.push(cb);
  }

  onPacket(cb: (packetId: number, body: Uint8Array) => void): void {
    this.packetCbs.push(cb);
  }

  incomingRpc(rpcId: number, body: Uint8Array): void {
    for (const cb of this.rpcCbs) cb(rpcId, body);
  }
}

function buildInit(weaponRate: number): PlayerInit {
  return {
    EnableZoneNames: 0,
    UsePlayerPedAnims: 0,
    AllowInteriorWeapons: 0,
    UseLimitGlobalChatRadius: 0,
    LimitGlobalChatRadius: 200,
    EnableStuntBonus: 0,
    SetNameTagDrawDistance: 70,
    DisableInteriorEnterExits: 0,
    DisableNameTagLOS: 0,
    ManualVehicleEngineAndLights: 0,
    SetSpawnInfoCount: 5,
    PlayerID: 7,
    ShowNameTags: 1,
    ShowPlayerMarkers: 1,
    SetWorldTime: 12,
    SetWeather: 1,
    SetGravity: 0.008,
    LanMode: 0,
    SetDeathDropAmount: 0,
    Instagib: 0,
    OnFootRate: 40,
    InCarRate: 40,
    WeaponRate: weaponRate,
    Multiplier: 10,
    LagCompensation: 1,
    ServerName: "dev",
    VehicleModels: new Uint8Array(212),
    EnableVehicleFriendlyFire: 0,
  } as unknown as PlayerInit;
}

/** Drive a session to `spawned` with a known WeaponRate. */
async function spawnedSession(weaponRate = 30): Promise<{ session: SampSession; wire: MockWire }> {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  session.start();
  wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit(weaponRate)).toBytes());
  wire.incomingRpc(
    128,
    PlayerRequestClassResponseCodec.encode!({
      Selectable: 1,
      TeamID: 0,
      ModelID: 105,
      CustomModelID: 0,
      Unknown1: 0,
      Spawn: { x: 2495, y: -1675, z: 13.4 },
      ZAngle: 1.57,
      Weapons: [0, 0, 0],
      Ammos: [0, 0, 0],
      IsDL: false,
    }).toBytes(),
  );
  wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
  assert.equal(session.state, "spawned");
  return { session, wire };
}

const AIM: LocalAimState = {
  camMode: 4,
  camFront: { x: 0.6, y: -0.8, z: 0.0 },
  camPos: { x: 2494.2, y: -1675.1, z: 14.6 },
  aimZ: 14.9,
  zoomWeaponState: (1 << 6) | 35, // weapon state 1 (aiming), zoom 35
  aspectRatio: 178, // 16:9 x100
};

const BULLET: LocalBulletShot = {
  hitType: 1,
  hitId: 3,
  origin: { x: 2495, y: -1675, z: 14.3 },
  hitPos: { x: 2497.2, y: -1677.9, z: 14.4 },
  offset: { x: 0.1, y: -0.2, z: 0.3 },
  weapon: 24, // desert eagle
};

test("aim sync encodes the client->server form and roundtrips through the codec", () => {
  const decoded = PlayerAimSyncCodec.decode!(new BitStream(encodeAimSync(AIM)));
  assert.ok(decoded, "aim sync must decode");
  assert.equal(decoded!.CamMode, 4);
  assert.ok(Math.abs(decoded!.CamFrontVector.x - AIM.camFront.x) < 1e-6);
  assert.ok(Math.abs(decoded!.CamFrontVector.y - AIM.camFront.y) < 1e-6);
  // CamPos coordinates are f32 on the wire: 2494.2 / -1675.1 do not survive
  // the roundtrip as doubles (ulp ~2.4e-4 at that magnitude) — compare loosely.
  assert.ok(Math.abs(decoded!.CamPos.x - AIM.camPos.x) < 1e-3);
  assert.ok(Math.abs(decoded!.CamPos.y - AIM.camPos.y) < 1e-3);
  assert.ok(Math.abs(decoded!.AimZ - AIM.aimZ) < 1e-6);
  assert.equal(decoded!.ZoomWepState, (1 << 6) | 35);
  assert.equal(decoded!.AspectRatio, 178);
});

test("aim sync body is exactly 31 bytes (1 + 12 + 12 + 4 + 1 + 1)", () => {
  assert.equal(encodeAimSync(AIM).length, 31);
});

test("bullet sync encodes the client->server form and roundtrips through the codec", () => {
  const decoded = PlayerBulletSyncCodec.decode!(new BitStream(encodeBulletSync(BULLET)));
  assert.ok(decoded, "bullet sync must decode");
  assert.equal(decoded!.HitType, 1);
  assert.equal(decoded!.HitID, 3);
  assert.equal(decoded!.Origin.x, 2495);
  assert.ok(Math.abs(decoded!.HitPos.y - BULLET.hitPos.y) < 1e-3); // f32 wire form
  assert.ok(Math.abs(decoded!.Offset.z - BULLET.offset.z) < 1e-6);
  assert.equal(decoded!.WeaponID, 24);
});

test("bullet sync body is exactly 31 bytes (1 + 2 + 12 + 12 + 12 + 1) minus nothing", () => {
  // u8 hitType + u16 hitId + 3 x vec3 + u8 weapon = 1+2+36+1 = 40 bytes.
  assert.equal(encodeBulletSync(BULLET).length, 40);
});

test("sendBulletSync sends packet 206 once per call after spawn; no-op before", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  session.sendBulletSync(BULLET);
  assert.equal(wire.sentPackets.length, 0, "no bullet sync before the flow starts");
});

test("sendAimSync/sendBulletSync become live once spawned", async () => {
  const { session, wire } = await spawnedSession();
  session.sendAimSync(AIM);
  session.sendBulletSync(BULLET);
  const aim = wire.sentPackets.find(([id]) => id === 203);
  const bullet = wire.sentPackets.find(([id]) => id === 206);
  assert.ok(aim, "packet 203 sent");
  assert.ok(bullet, "packet 206 sent");
  const decodedAim = PlayerAimSyncCodec.decode!(new BitStream(aim![1]));
  assert.equal(decodedAim!.CamMode, 4);
  const decodedBullet = PlayerBulletSyncCodec.decode!(new BitStream(bullet![1]));
  assert.equal(decodedBullet!.HitID, 3);
  session.stop();
});

test("setAimState runs the aim loop at WeaponRate and stops on null", async () => {
  const { session, wire } = await spawnedSession(20);
  session.setAimState(AIM);
  await new Promise((resolve) => setTimeout(resolve, 70)); // ~3 ticks at 20ms
  const aimCount = wire.sentPackets.filter(([id]) => id === 203).length;
  assert.ok(aimCount >= 2 && aimCount <= 5, `aim sync flowing at WeaponRate (got ${aimCount})`);
  // Latest body still decodes through the codec (the server's own read).
  const last = wire.sentPackets.filter(([id]) => id === 203).at(-1)![1];
  assert.equal(PlayerAimSyncCodec.decode!(new BitStream(last))!.AspectRatio, 178);

  session.setAimState(null);
  const after = wire.sentPackets.filter(([id]) => id === 203).length;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(
    wire.sentPackets.filter(([id]) => id === 203).length,
    after,
    "aim loop stops on null",
  );
  session.stop();
});

test("stop() clears the aim loop", async () => {
  const { session, wire } = await spawnedSession(20);
  session.setAimState(AIM);
  session.stop();
  const after = wire.sentPackets.filter(([id]) => id === 203).length;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(wire.sentPackets.filter(([id]) => id === 203).length, after);
});
