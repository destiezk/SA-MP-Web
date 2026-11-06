/**
 * Tests for the victim half of combat: the server->client bullet relay parser
 * (oracle: PlayerBulletSyncCodec.encode — the byte-verified netcode codec),
 * the pure LocalVitals damage model, and the session's health-driven death →
 * RPC 53 → auto-respawn flow.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { BitStream } from "../netcode/bitstream.js";
import { PACKET, RPC } from "../netcode/ids.js";
import {
  PlayerBulletSyncCodec,
  PlayerInit,
  PlayerInitCodec,
  PlayerRequestClassResponseCodec,
  PlayerRequestSpawnResponseCodec,
} from "../netcode/index.js";
import { LocalVitals, parseIncomingBulletSync } from "./incoming-bullet.js";
import { PumpLoopHarness } from "../client/port-rate-loop.js";
import { LocalPlayerState, LocalVehicleState, SampSession, SampWire, type SampSessionConfig } from "../client/samp-session.js";

/** Recording mock wire: captures outgoing traffic, lets tests inject incoming. */
class MockWire implements SampWire {
  sentPackets: Array<[number, Uint8Array]> = [];
  sentRpcs: Array<[number, Uint8Array]> = [];
  private rpcCbs: Array<(id: number, body: Uint8Array) => void> = [];
  private packetCbs: Array<(packetId: number, body: Uint8Array) => void> = [];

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

  incomingPacket(packetId: number, body: Uint8Array): void {
    for (const cb of this.packetCbs) cb(packetId, body);
  }
}

function buildInit(playerId: number): PlayerInit {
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
    PlayerID: playerId,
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
    WeaponRate: 30,
    Multiplier: 10,
    LagCompensation: 1,
    ServerName: "dev",
    VehicleModels: new Uint8Array(212),
    EnableVehicleFriendlyFire: 0,
  } as unknown as PlayerInit;
}

/** Drive a session through the full flow to `spawned` (foot sync loop running). */
async function spawnedSession(playerId: number, config: Partial<SampSessionConfig> = {}): Promise<{ session: SampSession; wire: MockWire }> {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "victim", token: 42, ...config });
  session.start();
  wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit(playerId)).toBytes());
  wire.incomingRpc(
    128,
    PlayerRequestClassResponseCodec.encode!({
      Selectable: 1,
      TeamID: 0,
      ModelID: 105,
      CustomModelID: 0,
      Unknown1: 0,
      Spawn: { x: -280, y: 2167, z: 106.7 },
      ZAngle: 4.7,
      Weapons: [0, 0, 0],
      Ammos: [0, 0, 0],
      IsDL: false,
    }).toBytes(),
  );
  wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
  assert.equal(session.state, "spawned");
  return { session, wire };
}

/** The relay body the server sends: the codec's encode minus the packet id byte. */
type RelayShot = Parameters<NonNullable<typeof PlayerBulletSyncCodec.encode>>[0];
function relayBody(shot: RelayShot): Uint8Array {
  return PlayerBulletSyncCodec.encode!(shot).toBytes().slice(1);
}

test("parseIncomingBulletSync decodes the codec-encoded relay (oracle)", () => {
  const shot = {
    PlayerID: 3,
    HitType: 1,
    HitID: 7,
    Origin: { x: -280.5, y: 2168.25, z: 108.1 },
    HitPos: { x: -282.0, y: 2167.0, z: 107.7 },
    Offset: { x: 0.1, y: -0.2, z: 0.05 },
    WeaponID: 24,
  };
  const parsed = parseIncomingBulletSync(relayBody(shot));
  assert.ok(parsed, "relay must parse");
  assert.equal(parsed.PlayerID, 3);
  assert.equal(parsed.HitType, 1);
  assert.equal(parsed.HitID, 7);
  assert.equal(parsed.WeaponID, 24);
  const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-4, `${a} != ${b}`);
  near(parsed.Origin.x, shot.Origin.x);
  near(parsed.HitPos.y, shot.HitPos.y);
  near(parsed.Offset.z, shot.Offset.z);
});

test("parseIncomingBulletSync rejects malformed bodies", () => {
  assert.equal(parseIncomingBulletSync(new Uint8Array(0)), null);
  assert.equal(parseIncomingBulletSync(new Uint8Array(20)), null); // zeros run past the end
  const full = relayBody({
    PlayerID: 1,
    HitType: 1,
    HitID: 2,
    Origin: { x: 0, y: 0, z: 0 },
    HitPos: { x: 1, y: 1, z: 1 },
    Offset: { x: 0, y: 0, z: 0 },
    WeaponID: 22,
  });
  assert.equal(parseIncomingBulletSync(full.slice(0, full.length - 1)), null); // truncated
});

test("LocalVitals accumulates damage, latches death and resets", () => {
  const vitals = new LocalVitals(100);
  assert.equal(vitals.health(), 100);
  assert.equal(vitals.hit(8.25), 8.25);
  assert.equal(vitals.health(), 91.75);
  assert.equal(vitals.hit(50), 50);
  assert.equal(vitals.hit(50), 41.75); // clamped to the remaining health
  assert.equal(vitals.health(), 0);
  assert.equal(vitals.isDead(), true);
  assert.equal(vitals.hit(5), 0); // dead players take no further damage
  vitals.reset();
  assert.equal(vitals.health(), 100);
  assert.equal(vitals.isDead(), false);
  // Bad input is ignored, not fatal.
  assert.equal(vitals.hit(-3), 0);
  assert.equal(vitals.hit(Number.NaN), 0);
  assert.equal(vitals.health(), 100);
});

test("session reports death (RPC 53) when the pushed health reaches 0", async () => {
  const { session, wire } = await spawnedSession(7);
  const push = (health: number): void =>
    session.setLocalState({ position: { x: 0, y: 0, z: 0 }, health } as LocalPlayerState);

  push(100); // living push arms the death latch
  // Someone shot us (the relay targets our id): reason + killer come from it.
  wire.incomingPacket(
    PACKET.PlayerBulletSync,
    relayBody({
      PlayerID: 3,
      HitType: 1,
      HitID: 7,
      Origin: { x: 1, y: 2, z: 3 },
      HitPos: { x: 4, y: 5, z: 6 },
      Offset: { x: 0, y: 0, z: 0 },
      WeaponID: 22,
    }),
  );
  push(0);

  assert.equal(session.state, "wasted");
  const death = wire.sentRpcs.filter(([id]) => id === RPC.OnPlayerDeath).at(-1);
  assert.ok(death, "RPC 53 must be sent");
  const bs = new BitStream(death[1]);
  assert.equal(bs.readU8(), 22); // reason = the killing weapon
  assert.equal(bs.readU16(), 3); // killer = the shooter
  session.stop(); // clears the respawn timer
});

test("session stays dead-silent on a second 0-health push (no double death RPC)", async () => {
  const { session, wire } = await spawnedSession(7);
  const push = (health: number): void =>
    session.setLocalState({ position: { x: 0, y: 0, z: 0 }, health } as LocalPlayerState);
  push(100);
  push(0);
  push(0); // respawned state would push 100 first; a stray 0 must not re-kill
  assert.equal(wire.sentRpcs.filter(([id]) => id === RPC.OnPlayerDeath).length, 1);
  session.stop();
});

test("session goes silent while wasted, then respawns when the server allows it", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = new PumpLoopHarness();
  const { session, wire } = await spawnedSession(7, { wastedRespawnMs: 200, makeLoopChannel: harness.makeLoopChannel, loopClock: harness.loopClock });
  context.after(() => session.stop());
  const push = (health: number): void =>
    session.setLocalState({ position: { x: 0, y: 0, z: 0 }, health } as LocalPlayerState);

  push(100);
  wire.incomingPacket(
    PACKET.PlayerBulletSync,
    relayBody({
      PlayerID: 3,
      HitType: 1,
      HitID: 7,
      Origin: { x: 1, y: 2, z: 3 },
      HitPos: { x: 4, y: 5, z: 6 },
      Offset: { x: 0, y: 0, z: 0 },
      WeaponID: 24,
    }),
  );
  push(0);
  assert.equal(session.state, "wasted");

  // Vanilla clients go SILENT while wasted: a stray foot/vehicle sync packet would
  // flip the server's state back to OnFoot/Driver and it would then REJECT the
  // respawn request (PlayerRequestSpawnRPCHandler's state check). The game loop
  // keeps pushing — nothing may leave the wire for the whole wasted window.
  const beforeQuiet = wire.sentPackets.length;
  push(0);
  session.setVehicleState({
    position: { x: 9, y: 9, z: 9 },
    vehicleId: 5,
  } as LocalVehicleState);
  harness.advance(120); // several sync-rate ticks
  context.mock.timers.tick(120); // the wasted-fade respawn timer rides mocked setTimeout
  assert.equal(
    wire.sentPackets.length,
    beforeQuiet,
    "no sync packets may be sent while wasted",
  );
  assert.equal(
    wire.sentRpcs.filter(([id]) => id === RPC.EnterVehicle).length,
    0,
    "no enter announcement from a dead driver",
  );

  // The respawn: request (129) -> allow response -> confirm spawn (52) -> sync resumes.
  const spawnsBefore = wire.sentRpcs.filter(([id]) => id === RPC.PlayerSpawn).length;
  context.mock.timers.tick(80);
  assert.equal(session.state, "spawnRequested", "the wasted fade sends a real respawn request first");
  wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
  assert.equal(session.state, "spawned");
  assert.equal(
    wire.sentRpcs.filter(([id]) => id === RPC.PlayerSpawn).length,
    spawnsBefore + 1,
    "the respawn confirms with exactly one more PlayerSpawn (52)",
  );
  push(100); // the health model reset on respawn (the app does this)
  harness.advance(120);
  const footSyncs = wire.sentPackets.filter(([id]) => id === PACKET.PlayerFootSync).length;
  assert.ok(footSyncs > 0, "foot sync must resume after the respawn");
  assert.equal(
    wire.sentRpcs.filter(([id]) => id === RPC.OnPlayerDeath).length,
    1,
    "the respawned player is not dead anymore",
  );
  session.stop();
});

test("relayed shots not targeting us are ignored", async () => {
  const { session, wire } = await spawnedSession(7);
  let sawBullet = false;
  session.onRemoteUpdate((update) => {
    if (update.type === "incomingBullet") sawBullet = true;
  });
  wire.incomingPacket(
    PACKET.PlayerBulletSync,
    relayBody({
      PlayerID: 3,
      HitType: 1,
      HitID: 9, // someone else
      Origin: { x: 1, y: 2, z: 3 },
      HitPos: { x: 4, y: 5, z: 6 },
      Offset: { x: 0, y: 0, z: 0 },
      WeaponID: 22,
    }),
  );
  assert.equal(sawBullet, false);
  session.stop();
});

function targetedShot(shooterId = 3, weaponId = 22): Uint8Array {
  return relayBody({
    PlayerID: shooterId, HitType: 1, HitID: 7,
    Origin: { x: 1, y: 2, z: 3 }, HitPos: { x: 4, y: 5, z: 6 },
    Offset: { x: 0, y: 0, z: 0 }, WeaponID: weaponId,
  });
}

function deathAttribution(wire: MockWire): { weapon: number | null; killer: number | null } {
  const death = wire.sentRpcs.filter(([id]) => id === RPC.OnPlayerDeath).at(-1);
  assert.ok(death);
  const bs = new BitStream(death[1]);
  return { weapon: bs.readU8(), killer: bs.readU16() };
}

test("accepted-hit mode does not attribute rejected raw relays or nonpositive/given/invalid damage reports", async () => {
  const { session, wire } = await spawnedSession(7, { acceptedHitAttribution: true });
  try {
    session.setLocalState({ position: { x: 0, y: 0, z: 0 }, health: 100 });
    wire.incomingPacket(PACKET.PlayerBulletSync, targetedShot(3, 22));
    for (const damage of [0, -1, NaN, Infinity]) {
      session.reportDamage({ taking: true, playerId: 4, damage, weaponId: 24, bodypart: 3 });
    }
    session.reportDamage({ taking: false, playerId: 4, damage: 10, weaponId: 24, bodypart: 3 });
    session.reportDamage({ taking: true, playerId: 4, damage: 10, weaponId: 24, bodypart: 0 });
    session.reportDamage({ taking: true, playerId: -1, damage: 10, weaponId: 24, bodypart: 3 });
    session.reportDamage({ taking: true, playerId: 65535, damage: 10, weaponId: 24, bodypart: 3 });
    session.setLocalState({ position: { x: 0, y: 0, z: 0 }, health: 0 });
    assert.deepEqual(deathAttribution(wire), { weapon: 255, killer: 65535 });
  } finally { session.stop(); }
});

test("accepted drowning/fall damage replaces prior shooter attribution with an environmental death", async () => {
  for (const weaponId of [53, 54]) {
    const { session, wire } = await spawnedSession(7, { acceptedHitAttribution: true });
    try {
      session.setLocalState({ position: { x: 0, y: 0, z: 0 }, health: 100 });
      session.reportDamage({ taking: true, playerId: 3, damage: 8.25, weaponId: 22, bodypart: 9 });
      session.reportDamage({ taking: true, playerId: 65535, damage: 1, weaponId, bodypart: 3 });
      session.setLocalState({ position: { x: 0, y: 0, z: 0 }, health: 0 });
      assert.deepEqual(deathAttribution(wire), { weapon: weaponId, killer: 65535 });
    } finally { session.stop(); }
  }
});

test("accepted-hit mode attributes death to the last accepted taking report rather than a later rejected relay", async () => {
  const { session, wire } = await spawnedSession(7, { acceptedHitAttribution: true });
  try {
    session.setLocalState({ position: { x: 0, y: 0, z: 0 }, health: 100 });
    session.reportDamage({ taking: true, playerId: 3, damage: 8.25, weaponId: 22, bodypart: 9 });
    wire.incomingPacket(PACKET.PlayerBulletSync, targetedShot(4, 24));
    session.setLocalState({ position: { x: 0, y: 0, z: 0 }, health: 0 });
    assert.deepEqual(deathAttribution(wire), { weapon: 22, killer: 3 });
  } finally { session.stop(); }
});

test("accepted-hit attribution clears on server teleport and a fresh spawn", async () => {
  const { session, wire } = await spawnedSession(7, { acceptedHitAttribution: true });
  try {
    const alive = (): void => session.setLocalState({ position: { x: 0, y: 0, z: 0 }, health: 100 });
    const die = (): void => session.setLocalState({ position: { x: 0, y: 0, z: 0 }, health: 0 });
    alive();
    session.reportDamage({ taking: true, playerId: 3, damage: 8.25, weaponId: 22, bodypart: 3 });
    const pos = new BitStream(); pos.writeVec3({ x: 100, y: 200, z: 20 });
    wire.incomingRpc(RPC.SetPlayerPosition, pos.toBytes());
    die();
    assert.deepEqual(deathAttribution(wire), { weapon: 255, killer: 65535 });
    wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 2 }).toBytes()); // SpawnPlayer native
    alive();
    session.reportDamage({ taking: true, playerId: 4, damage: 8.25, weaponId: 24, bodypart: 3 });
    die();
    assert.deepEqual(deathAttribution(wire), { weapon: 24, killer: 4 });
    wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 2 }).toBytes());
    alive();
    die();
    assert.deepEqual(deathAttribution(wire), { weapon: 255, killer: 65535 });
  } finally { session.stop(); }
});

test("incoming bullet receipt time is stamped before remote-update callbacks can queue or delay it", async (t) => {
  const { session, wire } = await spawnedSession(7);
  let now = 1700000000123;
  t.mock.method(Date, "now", () => now);
  let receipt: number | undefined;
  session.onRemoteUpdate((update) => {
    if (update.type === "remoteBullet") now += 2000;
    if (update.type === "incomingBullet") receipt = update.receivedAtMs;
  });
  try {
    wire.incomingPacket(PACKET.PlayerBulletSync, targetedShot());
    assert.equal(receipt, 1700000000123);
    assert.equal(Date.now(), 1700000002123);
  } finally { session.stop(); }
});
