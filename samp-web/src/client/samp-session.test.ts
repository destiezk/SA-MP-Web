import assert from "node:assert/strict";
import test, { describe } from "node:test";

import { BitStream, colour, colourToRGBA } from "../netcode/bitstream.js";
import type { ShowDialog } from "../netcode/index.js";
import {
  CreateObjectCodec,
  DestroyObjectCodec,
  MoveObjectCodec,
  OnPlayerDialogResponseCodec,
  OnPlayerInteriorChangeCodec,
  OnPlayerPickUpPickupCodec,
  ShowDialogCodec,
  PlayerCreatePickupCodec,
  PlayerDestroyPickupCodec,
  PlayerHideTextDrawCodec,
  PlayerShowTextDrawCodec,
  PlayerTextDrawSetStringCodec,
  SetObjectPositionCodec,
  PlayerAimSyncCodec,
  PlayerBulletSyncCodec,
  PlayerChatMessageCodec,
  PlayerDeathCodec,
  PlayerFootSyncCodec,
  PlayerInit,
  PlayerInitCodec,
  PlayerJoinCodec,
  PlayerRequestClassResponseCodec,
  PlayerRequestSpawnResponseCodec,
  PlayerStatsSyncCodec,
  PutPlayerInVehicleCodec,
  SendClientMessageCodec,
  SendPlayerScoresAndPingsCodec,
  SetPlayerColorCodec,
  StreamInVehicleCodec,
  StreamOutVehicleCodec,
  GivePlayerMoneyCodec,
  GivePlayerWeaponCodec,
  SetPlayerArmourCodec,
  SetPlayerGravityCodec,
  SetPlayerHealthCodec,
  SetPlayerInteriorCodec,
  SetPlayerPositionCodec,
  SetPlayerPositionFindZCodec,
  SetPlayerTimeCodec,
  SetPlayerWeatherCodec,
  SetPlayerWorldTimeCodec,
} from "../netcode/index.js";
import { PlayerPassengerSyncCodec, PlayerVehicleSyncCodec } from "../netcode/vehicle.js";
import type { PlayerShowTextDraw } from "../netcode/index.js";
import {
  encodeFootSync,
  encodePlayerConnect,
  encodeTrailerSync,
  encodeUnoccupiedSync,
  encodeVehicleSync,
  type LocalUnoccupiedVehicleState,
  type ClassInfo,
  type LocalPlayerState,
  type LocalVehicleState,
  quatFromZAngle,
  SampSession,
  SampSessionConfig,
  SampWire,
  TextdrawEvent,
  WorldStateEvent,
} from "./samp-session.js";
import { PumpLoopHarness } from "./port-rate-loop.js";

/** Recording mock wire: captures outgoing traffic, lets tests inject incoming. */
class MockWire implements SampWire {
  sentRpcs: Array<[number, Uint8Array]> = [];
  sentPackets: Array<[number, Uint8Array]> = [];
  sentTraffic: Array<{ kind: "rpc" | "packet"; id: number }> = [];
  rpcReliability: Array<string | undefined> = [];
  private rpcCbs: Array<(id: number, body: Uint8Array) => void> = [];
  private packetCbs: Array<(id: number, body: Uint8Array) => void> = [];

  sendRpc(rpcId: number, body: Uint8Array, reliability?: "reliable" | "reliableOrdered"): void {
    this.rpcReliability.push(reliability);
    this.sentRpcs.push([rpcId, body]);
    this.sentTraffic.push({ kind: "rpc", id: rpcId });
  }

  sendPacket(packetId: number, body: Uint8Array): void {
    this.sentPackets.push([packetId, body]);
    this.sentTraffic.push({ kind: "packet", id: packetId });
  }

  onRpc(cb: (id: number, body: Uint8Array) => void): void {
    this.rpcCbs.push(cb);
  }

  onPacket(cb: (id: number, body: Uint8Array) => void): void {
    this.packetCbs.push(cb);
  }

  incomingRpc(rpcId: number, body: Uint8Array): void {
    for (const cb of this.rpcCbs) cb(rpcId, body);
  }

  incomingPacket(packetId: number, body: Uint8Array): void {
    for (const cb of this.packetCbs) cb(packetId, body);
  }

  lastRpc(id: number): Uint8Array {
    const hit = this.sentRpcs.filter(([rpcId]) => rpcId === id).at(-1);
    assert.ok(hit, `no RPC ${id} sent`);
    return hit[1];
  }
}

function buildInit(deathDropAmount = 0): PlayerInit {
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
    SetDeathDropAmount: deathDropAmount,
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
async function spawnedSession(
  config: Partial<SampSessionConfig> = {},
): Promise<{ session: SampSession; wire: MockWire }> {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42, ...config });
  session.start();
  wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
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

function streamInFixture(vehicleId: number, modelId: number) {
  return {
    VehicleID: vehicleId,
    ModelID: modelId,
    Position: { x: -286.0, y: 2170.4, z: 113.2 },
    Angle: 0.4358,
    Colour1: 12,
    Colour2: 84,
    Interior: 0,
    Paintjob: 0,
    Health: 1000,
    DoorDamage: 0,
    PanelDamage: 0,
    LightDamage: 0,
    TyreDamage: 0,
    Siren: 1,
    Mods: new Array(14).fill(0),
    BodyColour1: 0,
    BodyColour2: 0,
  };
}

test("PlayerConnect body encodes the documented 0.3.7-R5 fields", () => {
  const body = encodePlayerConnect({ name: "webclient", token: 0xdeadbeef });
  const bs = new BitStream(body);
  assert.equal(bs.readU32(), 4057);
  // The "Modded" byte is 1 for a real client — vanilla 0.3.7 servers deny 0 with
  // RPC 130 reason 3 "bad mod" (M6, live-proven on a 0.3.7-R2 server; RakSAMP's
  // vanilla-compatible client writes byteMod = 1; open.mp carries but never gates it).
  assert.equal(bs.readU8(), 1);
  assert.equal(bs.readDynStr8(), "webclient");
  assert.equal(bs.readU32(), (0xdeadbeef ^ 4057) >>> 0);
  const key = bs.readDynStr8()!;
  assert.ok(key.length > 8, "key should look like a serial");
  // Server-side check: hex bignum divisible by 1001.
  assert.equal(BigInt(`0x${key}`) % 1001n, 0n);
  assert.equal(bs.readDynStr8(), "0.3.7-R5");
});

test("foot sync encodes the client->server form and roundtrips through the codec", () => {
  const state: LocalPlayerState = {
    position: { x: 2495, y: -1675, z: 13.4 },
    rotation: quatFromZAngle(1.25),
    leftRight: 0,
    upDown: 128,
    keys: 0,
    health: 97,
    armour: 42,
    weapon: 24,
    velocity: { x: 0.5, y: -0.25, z: 0 },
  };
  const decoded = PlayerFootSyncCodec.decode!(new BitStream(encodeFootSync(state)));
  assert.ok(decoded, "foot sync must decode");
  assert.equal(decoded!.LeftRight, 0);
  assert.equal(decoded!.UpDown, 128);
  assert.equal(decoded!.Position.x, 2495);
  assert.equal(decoded!.Position.y, -1675);
  assert.ok(Math.abs(decoded.Rotation.w - state.rotation!.w) < 1e-5);
  assert.equal(decoded!.HealthArmour.x, 97);
  assert.equal(decoded!.HealthArmour.y, 42);
  assert.equal(decoded!.WeaponAdditionalKey & 0x3f, 24);
});

test("foot sync carries the state's animation pair through the frozen codec's decode (OPEN 4)", () => {
  const state: LocalPlayerState = {
    position: { x: 2495, y: -1675, z: 13.4 },
    animationId: 1136, // PED:FIGHTA_1 — the fist combo's first clip
    animationFlags: 0,
  };
  const decoded = PlayerFootSyncCodec.decode!(new BitStream(encodeFootSync(state)));
  assert.ok(decoded, "foot sync must decode");
  assert.equal(decoded!.AnimationID, 1136);
  assert.equal(decoded!.AnimationFlags, 0);
});

test("an unset animation state keeps the historical zeros in the 207 tail", () => {
  const state: LocalPlayerState = { position: { x: 2495, y: -1675, z: 13.4 } };
  const decoded = PlayerFootSyncCodec.decode!(new BitStream(encodeFootSync(state)));
  assert.ok(decoded, "foot sync must decode");
  assert.equal(decoded!.AnimationID, 0);
  assert.equal(decoded!.AnimationFlags, 0);
});

test("session walks the full connect flow to the sync loop", () => {
  const harness = new PumpLoopHarness();
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42, makeLoopChannel: harness.makeLoopChannel, loopClock: harness.loopClock });

  session.start();
  assert.equal(session.state, "connecting");
  assert.equal(wire.sentRpcs[0]?.[0], 25); // PlayerConnect

  // Welcome burst: PlayerJoin for an existing player + PlayerInit for us.
  wire.incomingRpc(
    137,
    PlayerJoinCodec.encode!({ PlayerID: 3, Col: colour(255, 0, 0), IsNPC: 0, Name: "otherguy" }).toBytes(),
  );

  const initBody = PlayerInitCodec.encode!(buildInit()).toBytes();
  wire.incomingRpc(139, initBody);
  assert.equal(session.state, "classSelection");
  assert.ok(session.init, "init parsed");
  assert.equal(session.init!.PlayerID, 7);
  assert.equal(session.init!.OnFootRate, 40);
  // RequestClass(0) sent next.
  const classBody = wire.lastRpc(128);
  assert.equal(new BitStream(classBody).readU16(), 0);

  // Class response -> RequestSpawn.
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
  assert.equal(session.state, "spawnRequested");
  assert.equal(session.classSpawn?.model, 105);

  // Spawn allowed -> PlayerSpawn + sync loop running at OnFootRate.
  wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
  assert.equal(session.state, "spawned");
  assert.equal(wire.sentRpcs.filter(([id]) => id === 52).length, 1);

  harness.advance(130);
  assert.equal(wire.sentPackets.filter(([id]) => id === 207).length, 3, "three foot sync ticks at 40 ms");
});

/** Encode one RPC 128 class response (class-selection tests; distinct skin per call). */
function classResponse(skin: number): Uint8Array {
  return PlayerRequestClassResponseCodec.encode!({
    Selectable: 1,
    TeamID: 255,
    ModelID: skin,
    CustomModelID: 0,
    Unknown1: 0,
    Spawn: { x: 2495, y: -1675, z: 13.4 },
    ZAngle: 1.57,
    Weapons: [24, 0, 0],
    Ammos: [123, 0, 0],
    IsDL: false,
  }).toBytes();
}

describe("ordered fresh-life effects", () => {
  describe("negative cases", () => {
    test("unsolicited normal replies and pre-init forced spawns cannot create a life", (context) => {
      const wire = new MockWire();
      const session = new SampSession(wire, { name: "webclient", token: 42, classSelection: true });
      context.after(() => session.stop());
      const effects: PlayerEffect[] = [];
      session.onPlayerEffect((effect) => effects.push(effect));
      wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 2 }).toBytes());
      assert.equal(session.state, "idle");
      session.start();
      wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
      wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
      wire.incomingRpc(128, classResponse(7));
      wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
      assert.equal(session.state, "classSelection");
      assert.deepEqual(effects, []);
      assert.equal(wire.sentRpcs.filter(([id]) => id === 52).length, 0);
    });

    test("truncated, unsupported and denied responses emit no fresh life", (context) => {
      const wire = new MockWire();
      const session = new SampSession(wire, { name: "webclient", token: 42, classSelection: true });
      context.after(() => session.stop());
      const effects: PlayerEffect[] = [];
      session.onPlayerEffect((effect) => effects.push(effect));
      session.start();
      wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
      wire.incomingRpc(128, classResponse(7));
      session.requestSpawn();
      wire.incomingRpc(129, new Uint8Array([1]));
      wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 3 }).toBytes());
      assert.equal(session.state, "spawnRequested");
      wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 0 }).toBytes());
      assert.equal(session.state, "classSelection");
      assert.deepEqual(effects, []);
      session.requestSpawn();
      wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
      assert.deepEqual(effects, [{ kind: "spawn", life: 1 }]);
    });

    test("a duplicate normal reply does not reset server vitals or emit another life", async () => {
      const harness = new PumpLoopHarness();
      const { session, wire } = await spawnedSession({ makeLoopChannel: harness.makeLoopChannel, loopClock: harness.loopClock });
      const effects: PlayerEffect[] = [];
      session.onPlayerEffect((effect) => effects.push(effect));
      wire.incomingRpc(14, SetPlayerHealthCodec.encode!({ Health: 50 }).toBytes());
      wire.incomingRpc(66, SetPlayerArmourCodec.encode!({ Armour: 25 }).toBytes());
      wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
      harness.advance(40);
      assert.deepEqual(effects, [{ kind: "health", health: 50 }, { kind: "armour", armour: 25 }]);
      assert.equal(wire.sentRpcs.filter(([id]) => id === 52).length, 1);
      assert.deepEqual(lastFoot(wire).HealthArmour, { x: 50, y: 25 });
    });
  });

  describe("positive cases", () => {
    test("requested respawn precedes script vitals without a render frame", (context) => {
      context.mock.timers.enable({ apis: ["setTimeout"] });
      const harness = new PumpLoopHarness();
      const wire = new MockWire();
      const session = new SampSession(wire, { name: "webclient", token: 42, wastedRespawnMs: 10, makeLoopChannel: harness.makeLoopChannel, loopClock: harness.loopClock });
      context.after(() => session.stop());
      const effects: PlayerEffect[] = [];
      let health = 0;
      let armour = 0;
      session.onPlayerEffect((effect) => {
        effects.push(effect);
        if (effect.kind === "spawn") {
          assert.equal(session.state, "spawned");
          health = 100;
          armour = 0;
        } else if (effect.kind === "health") health = effect.health;
        else if (effect.kind === "armour") armour = effect.armour;
      });
      session.start();
      wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
      wire.incomingRpc(128, classResponse(7));
      wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
      session.setLocalState({ position: { x: 1, y: 2, z: 3 }, health });
      session.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 0 });
      assert.equal(session.state, "wasted");
      context.mock.timers.tick(10);
      assert.equal(session.state, "spawnRequested");
      wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
      wire.incomingRpc(14, SetPlayerHealthCodec.encode!({ Health: 50 }).toBytes());
      wire.incomingRpc(66, SetPlayerArmourCodec.encode!({ Armour: 25 }).toBytes());
      assert.deepEqual(effects, [
        { kind: "spawn", life: 1 }, { kind: "spawn", life: 2 },
        { kind: "health", health: 50 }, { kind: "armour", armour: 25 },
      ]);
      assert.equal(health, 50);
      assert.equal(armour, 25);
      harness.advance(40);
      assert.deepEqual(lastFoot(wire).HealthArmour, { x: 50, y: 25 });
    });

    test("SpawnPlayer Allow 2 starts a new ordered life while already spawned", async (context) => {
      const { session, wire } = await spawnedSession();
      context.after(() => session.stop());
      const effects: PlayerEffect[] = [];
      session.onPlayerEffect((effect) => effects.push(effect));
      wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 2 }).toBytes());
      wire.incomingRpc(14, SetPlayerHealthCodec.encode!({ Health: 50 }).toBytes());
      wire.incomingRpc(66, SetPlayerArmourCodec.encode!({ Armour: 25 }).toBytes());
      assert.deepEqual(effects, [
        { kind: "spawn", life: 2 }, { kind: "health", health: 50 }, { kind: "armour", armour: 25 },
      ]);
      assert.equal(wire.sentRpcs.filter(([id]) => id === 52).length, 2);
    });
  });
});

test("manual class selection: responses emit classInfo and never auto-spawn", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42, classSelection: true });
  const infos: ClassInfo[] = [];
  session.onClassInfo((info) => infos.push(info));

  session.start();
  wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
  // PlayerInit still auto-requests class 0 — the panel seed (same wire path).
  assert.equal(new BitStream(wire.lastRpc(128)).readU16(), 0);
  assert.equal(session.state, "classSelection");
  assert.equal(session.isSelectingClass(), true);

  wire.incomingRpc(128, classResponse(7));
  assert.equal(session.state, "classSelection", "manual mode must NOT auto-request spawn");
  assert.equal(wire.sentRpcs.filter(([id]) => id === 129).length, 0, "no RPC 129 before requestSpawn()");
  assert.equal(infos.length, 1);
  assert.equal(infos[0]!.classId, 0);
  assert.equal(infos[0]!.ModelID, 7);
  assert.equal(infos[0]!.TeamID, 255);
  assert.deepEqual(infos[0]!.Weapons, [24, 0, 0]);
  assert.deepEqual(infos[0]!.Ammos, [123, 0, 0]);
  assert.equal(session.currentClassInfo()?.classId, 0);

  // Cycling: requestClass sends the u16 body and pairs the NEXT response with it.
  session.requestClass(3);
  assert.equal(new BitStream(wire.lastRpc(128)).readU16(), 3);
  wire.incomingRpc(128, classResponse(101));
  assert.equal(session.currentClassInfo()?.classId, 3);
  assert.equal(session.currentClassInfo()?.ModelID, 101);
  assert.equal(infos.length, 2);
  assert.equal(session.isSelectingClass(), true);

  // requestSpawn finishes the flow exactly like the auto path does.
  session.requestSpawn();
  assert.equal(session.state, "spawnRequested");
  wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
  assert.equal(session.state, "spawned");
  assert.equal(wire.sentRpcs.filter(([id]) => id === 52).length, 1);
  assert.equal(session.isSelectingClass(), false);

  // Post-spawn the manual methods go quiet (the server drops them too).
  const rpcsBefore = wire.sentRpcs.length;
  session.requestClass(1);
  session.requestSpawn();
  assert.equal(wire.sentRpcs.length, rpcsBefore);
  session.stop();
});

test("default mode regression: class response auto-spawns and still emits classInfo", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const infos: ClassInfo[] = [];
  session.onClassInfo((info) => infos.push(info));

  session.start();
  wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
  assert.equal(session.isSelectingClass(), false); // auto mode is never "selecting"
  wire.incomingRpc(128, classResponse(7));
  assert.equal(session.state, "spawnRequested"); // auto RPC 129 on the response
  assert.equal(wire.sentRpcs.filter(([id]) => id === 129).length, 1);
  assert.equal(infos.length, 1);
  assert.equal(infos[0]!.classId, 0);
  assert.equal(session.currentClassInfo()?.ModelID, 7);
  session.stop();
});

test("requestSpawn is gated on the classSelection state (no double-send)", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42, classSelection: true });

  session.start();
  session.requestSpawn(); // before any class response: nothing to spawn on
  assert.equal(wire.sentRpcs.filter(([id]) => id === 129).length, 0);

  wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
  wire.incomingRpc(128, classResponse(0));
  session.requestSpawn();
  assert.equal(wire.sentRpcs.filter(([id]) => id === 129).length, 1);
  assert.equal(session.state, "spawnRequested");
  session.requestSpawn(); // already requested: no second RPC 129
  assert.equal(wire.sentRpcs.filter(([id]) => id === 129).length, 1);
  session.stop();
});

test("connection denial is surfaced", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  session.start();
  const bs = new BitStream();
  bs.writeU8(8); // reason: name in use, say
  wire.incomingRpc(130, bs.toBytes());
  assert.equal(session.state, "denied");
  assert.equal(session.lastDeniedReason, 8);
});

test("onRemoteUpdate fires for incoming foot sync (server->client form)", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const updates: Array<{ playerId: number; type: string }> = [];
  session.onRemoteUpdate((u) => updates.push({ playerId: u.playerId, type: u.type }));

  const wire0 = PlayerFootSyncCodec.encode!({
    PlayerID: 9,
    LeftRight: 128,
    UpDown: 0,
    Keys: 4,
    WeaponAdditionalKey: 30,
    SpecialAction: 0,
    Position: { x: 2500, y: -1670, z: 13.3 },
    Rotation: { x: 0, y: 0, z: 0.38, w: 0.92 },
    HealthArmour: { x: 100, y: 0 },
    Velocity: { x: 1, y: 0, z: 0 },
    AnimationID: 0,
    AnimationFlags: 0,
    SurfingData: { type: 0, id: 0, offset: { x: 0, y: 0, z: 0 } },
  }).toBytes();
  wire.incomingPacket(207, wire0.subarray(1)); // wire strips the id byte

  assert.equal(updates.length, 1);
  assert.equal(updates[0]!.playerId, 9);
  assert.equal(updates[0]!.type, "foot");
});

test("onRemoteUpdate fires for incoming vehicle sync and the unsubscribe works", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const updates: string[] = [];
  const off = session.onRemoteUpdate((u) => updates.push(u.type));

  const wire0 = PlayerVehicleSyncCodec.encode!({
    PlayerID: 5,
    VehicleID: 411,
    LeftRight: 0,
    UpDown: 0,
    Keys: 0,
    Rotation: { x: 0, y: 0, z: 0, w: 1 },
    Position: { x: 2100, y: -1100, z: 24 },
    Velocity: { x: 0, y: 0, z: 0 },
    Health: 1000,
    PlayerHealthArmour: { x: 100, y: 0 },
    AdditionalKeyWeapon: 0,
    Siren: 0,
    LandingGear: 0,
    TrailerID: 0,
    HasTrailer: false,
    HydraThrustAngle: 0,
  }).toBytes();
  wire.incomingPacket(200, wire0.subarray(1));
  off();
  wire.incomingPacket(200, wire0.subarray(1));

  assert.deepEqual(updates, ["vehicle"]);
});

test("onChat fires for RPC 93 server messages with the RGBA colour", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const messages: Array<{ color: number; text: string }> = [];
  session.onChat((m) => messages.push(m));

  wire.incomingRpc(
    93,
    SendClientMessageCodec.encode!({ Message: "Welcome to the server", Col: colour(255, 220, 0) }).toBytes(),
  );

  assert.equal(messages.length, 1);
  assert.equal(messages[0]!.text, "Welcome to the server");
  assert.equal(messages[0]!.color, colourToRGBA(colour(255, 220, 0)));
});

test("onChat fires for RPC 101 player chat with the sender's name and colour", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const messages: Array<{ color: number; text: string }> = [];
  session.onChat((m) => messages.push(m));

  // The sender must be known first (PlayerJoin carries name + colour).
  wire.incomingRpc(
    137,
    PlayerJoinCodec.encode!({ PlayerID: 3, Col: colour(0, 255, 0), IsNPC: 0, Name: "otherguy" }).toBytes(),
  );
  wire.incomingRpc(101, PlayerChatMessageCodec.encode!({ PlayerID: 3, message: "hi" }).toBytes());

  assert.equal(messages.length, 1);
  assert.equal(messages[0]!.text, "otherguy: hi");
  assert.equal(messages[0]!.color, colourToRGBA(colour(0, 255, 0)));
});

// ---------------------------------------------------------------------------
// Vehicles (packet 200 driver sync + RPC 164/165/70/71)
// ---------------------------------------------------------------------------

test("vehicle sync encodes the client->server form and roundtrips through the codec", () => {
  const state: LocalVehicleState = {
    vehicleId: 495,
    position: { x: -286.0, y: 2170.4, z: 113.2 },
    rotation: quatFromZAngle(0.75),
    velocity: { x: 8.5, y: -2.25, z: 0 },
    health: 995.5,
    leftRight: 0xff80,
    upDown: 0x0080,
    keys: 4,
    playerHealth: 88,
    playerArmour: 25,
    weapon: 0,
    siren: 1,
    landingGear: 0,
    trailerId: 0,
    hydraThrustAngle: 0,
  };
  const decoded = PlayerVehicleSyncCodec.decode!(new BitStream(encodeVehicleSync(state)));
  assert.ok(decoded, "vehicle sync must decode");
  assert.equal(decoded!.VehicleID, 495);
  assert.equal(decoded!.LeftRight, 0xff80);
  assert.equal(decoded!.UpDown, 0x0080);
  assert.equal(decoded!.Keys, 4);
  assert.equal(decoded!.Position.x, -286);
  assert.equal(decoded!.Position.y, Math.fround(2170.4));
  // The wire carries the GTA-convention CONJUGATE (toWireQuat — the live /angle
  // oracle): the raw read gives back -z, same w.
  assert.ok(Math.abs(decoded!.Rotation.z + state.rotation!.z) < 1e-5);
  assert.ok(Math.abs(decoded!.Rotation.w - state.rotation!.w) < 1e-5);
  assert.ok(Math.abs(decoded!.Velocity.x - 8.5) < 1e-5);
  assert.equal(decoded!.Health, 995.5); // f32 client->server (u16 only server->client)
  assert.equal(decoded!.PlayerHealthArmour.x, 88);
  assert.equal(decoded!.PlayerHealthArmour.y, 25);
  assert.equal(decoded!.Siren, 1);
  assert.equal(decoded!.HasTrailer, false);
});

test("setVehicleState switches the sync loop between foot and vehicle cadence", async () => {
  const { session, wire } = await spawnedSession();
  await new Promise((resolve) => setTimeout(resolve, 90)); // foot sync flowing
  const footBefore = wire.sentPackets.filter(([id]) => id === 207).length;
  assert.ok(footBefore >= 2, "foot sync flowing before entering");

  session.setVehicleState({ vehicleId: 495, position: { x: -286, y: 2170, z: 113 } });
  // Entering announces RPC 26 {u16 vehicleId, u8 passenger=0} while still on foot.
  const enter = wire.lastRpc(26);
  const enterBs = new BitStream(enter);
  assert.equal(enterBs.readU16(), 495);
  assert.equal(enterBs.readU8(), 0);
  const footAfterEnter = wire.sentPackets.filter(([id]) => id === 207).length;

  await new Promise((resolve) => setTimeout(resolve, 90));
  const vehicleSyncs = wire.sentPackets.filter(([id]) => id === 200).length;
  assert.ok(vehicleSyncs >= 2, "vehicle sync flowing");
  assert.equal(
    wire.sentPackets.filter(([id]) => id === 207).length,
    footAfterEnter,
    "no foot sync while driving (it would reset the server's state to OnFoot)",
  );

  session.setVehicleState(null);
  // Exiting announces RPC 154 {u16 vehicleId} while the server still sees a driver.
  const exit = wire.lastRpc(154);
  assert.equal(new BitStream(exit).readU16(), 495);
  const vehicleAfterExit = wire.sentPackets.filter(([id]) => id === 200).length;
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.ok(
    wire.sentPackets.filter(([id]) => id === 200).length === vehicleAfterExit,
    "no vehicle sync after exiting",
  );
  assert.ok(
    wire.sentPackets.filter(([id]) => id === 207).length > footAfterEnter,
    "foot sync resumed after exiting",
  );
  session.stop();
});

test("per-frame null vehicle updates preserve foot sync before and after driving", async () => {
  const harness = new PumpLoopHarness();
  const { session, wire } = await spawnedSession({ makeLoopChannel: harness.makeLoopChannel, loopClock: harness.loopClock });
  const framePushes = (driving: boolean): void => {
    for (let frame = 0; frame < 20; frame++) {
      session.setVehicleState(driving ? { vehicleId: 495, position: { x: frame, y: 0, z: 13 } } : null);
      harness.advance(16); // a 60 Hz renderer, faster than the 40 ms sync cadence
    }
  };
  try {
    framePushes(false);
    assert.equal(wire.sentPackets.filter(([id]) => id === 207).length, 8, "null-to-null pushes keep foot sync flowing");
    framePushes(true);
    const driven = wire.sentPackets.filter(([id]) => id === 200);
    assert.equal(driven.length, 8, "same-vehicle refreshes keep driving sync flowing");
    assert.equal(PlayerVehicleSyncCodec.decode!(new BitStream(driven.at(-1)![1]))?.Position.x, 19);
    assert.equal(wire.sentPackets.filter(([id]) => id === 207).length, 8, "driving suppresses foot sync");
    framePushes(false);
    assert.equal(wire.sentPackets.filter(([id]) => id === 207).length, 16, "exiting restarts foot sync despite subsequent null pushes");
    assert.equal(wire.sentRpcs.filter(([id]) => id === 26).length, 1, "one enter announcement");
    assert.equal(wire.sentRpcs.filter(([id]) => id === 154).length, 1, "one exit announcement");
  } finally {
    session.stop();
  }
});

describe("explicit vehicle announcements and renderer stream lifetimes", () => {
  const rpcCount = (wire: MockWire, id: number): number => wire.sentRpcs.filter(([sent]) => sent === id).length;
  const drive = (vehicleId = 5): LocalVehicleState => ({ vehicleId, position: { x: 10, y: 20, z: 13 } });
  describe("negative cases", () => {
    test("unmatched explicit vehicle/role announcements cannot suppress another transition", async () => {
      const { session, wire } = await spawnedSession();
      try {
        session.sendEnterVehicle(5, true); session.setVehicleState(drive());
        assert.equal(rpcCount(wire, 26), 2, "passenger entry cannot satisfy driver entry");
        session.sendExitVehicle(99); session.setVehicleState(null);
        assert.equal(rpcCount(wire, 154), 2, "another car cannot satisfy this exit");
        session.sendEnterVehicle(99, false); session.setVehicleState(drive(6));
        assert.equal(rpcCount(wire, 26), 4);
      } finally { session.stop(); }
    });
    test("blocked exit retries explicitly announce again, then consume only the final setter fallback", async () => {
      const { session, wire } = await spawnedSession();
      try {
        session.setVehicleState(drive()); session.sendExitVehicle(5);
        for (let frame = 0; frame < 10; frame++) session.setVehicleState(drive());
        session.sendExitVehicle(5); session.setVehicleState(null); session.setVehicleState(null);
        assert.equal(rpcCount(wire, 154), 2, "two actual attempts without a third automatic callback");
        session.setVehicleState(drive()); session.setVehicleState(null);
        assert.equal(rpcCount(wire, 154), 3, "next bare ride has its own exit");
      } finally { session.stop(); }
    });
    test("streamout/restream/removal clear suppression without inventing154 or affecting a reused ride", async () => {
      for (const reset of ["streamout", "restream", "remove"] as const) {
        const { session, wire } = await spawnedSession();
        try {
          const stream = StreamInVehicleCodec.encode!(streamInFixture(5, 560)).toBytes();
          wire.incomingRpc(164, stream); session.sendEnterVehicle(5, false); session.setVehicleState(drive()); session.sendExitVehicle(5);
          if (reset === "streamout") wire.incomingRpc(165, StreamOutVehicleCodec.encode!({ VehicleID: 5 }).toBytes());
          else if (reset === "restream") wire.incomingRpc(164, stream);
          else wire.incomingRpc(71, new Uint8Array());
          session.setVehicleState(null); assert.equal(rpcCount(wire, 154), 1, reset);
          if (reset === "streamout") wire.incomingRpc(164, stream);
          if (reset === "remove") session.sendEnterVehicle(5, false); // a fresh manual attempt, not a stale leave-frame push
          session.setVehicleState(drive()); session.setVehicleState(null);
          assert.equal(rpcCount(wire, 26), 2, reset); assert.equal(rpcCount(wire, 154), 2, reset);
        } finally { session.stop(); }
      }
    });
    test("stop/reconnect and death clear pending announcements before another life", async (context) => {
      context.mock.timers.enable({ apis: ["setTimeout"] });
      for (const reset of ["reconnect", "death"] as const) {
        const { session, wire } = await spawnedSession({ wastedRespawnMs: 60000 });
        try {
          session.sendEnterVehicle(5, false); session.sendExitVehicle(5);
          if (reset === "reconnect") {
            session.stop(); session.start(); wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
            wire.incomingRpc(128, PlayerRequestClassResponseCodec.encode!({ Selectable: 1, TeamID: 0, ModelID: 105, CustomModelID: 0, Unknown1: 0, Spawn: { x: 0, y: 0, z: 13 }, ZAngle: 0, Weapons: [0, 0, 0], Ammos: [0, 0, 0], IsDL: false }).toBytes());
          } else {
            session.setLocalState({ position: { x: 0, y: 0, z: 13 }, health: 100 });
            session.setLocalState({ position: { x: 0, y: 0, z: 13 }, health: 0 }); assert.equal(session.state, "wasted");
            context.mock.timers.tick(60000); assert.equal(session.state, "spawnRequested");
          }
          wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
          session.setVehicleState(drive()); session.setVehicleState(null);
          assert.equal(rpcCount(wire, 26), 2, reset); assert.equal(rpcCount(wire, 154), 2, reset);
        } finally { session.stop(); }
      }
    });
    test("stale renderer200/211/209/210 after165+164 cannot restart authority or overwrite accepted current state", async () => {
      const harness = new PumpLoopHarness();
      for (const mode of ["driver", "passenger", "unoccupied", "trailer"] as const) {
        const { session, wire } = await spawnedSession({ makeLoopChannel: harness.makeLoopChannel, loopClock: harness.loopClock });
        try {
          const stream = StreamInVehicleCodec.encode!(streamInFixture(5, 560)).toBytes(); wire.incomingRpc(164, stream);
          if (mode === "trailer") session.setVehicleState(drive(7));
          const oldGeneration = session.vehicles.get(5)!.StreamGeneration!;
          const make = (streamGeneration: number, x: number) => ({ vehicleId: 5, streamGeneration, seat: 1, position: { x, y: 20, z: 13 }, velocity: { x: 0, y: 0, z: 0 } });
          const publish = (generation: number, x: number): void => {
            const state = make(generation, x);
            if (mode === "driver") session.setVehicleState(state);
            else if (mode === "passenger") session.setPassengerState(state);
            else if (mode === "unoccupied") session.setUnoccupiedVehicleState(state);
            else session.setTrailerState(state);
          };
          const packetId = { driver: 200, passenger: 211, unoccupied: 209, trailer: 210 }[mode];
          publish(oldGeneration, 10); harness.advance(80);
          assert.ok(wire.sentPackets.some(([id]) => id === packetId));
          wire.incomingRpc(165, StreamOutVehicleCodec.encode!({ VehicleID: 5 }).toBytes());
          const packets = wire.sentPackets.filter(([id]) => id === packetId).length;
          const announcements = wire.sentRpcs.filter(([id]) => id === 26 || id === 154).length;
          publish(oldGeneration, -100);
          if (mode === "driver") session.setVehicleState(null);
          wire.incomingRpc(164, stream); publish(oldGeneration, -200);
          if (mode === "driver") session.setVehicleState(null);
          harness.advance(80);
          assert.equal(wire.sentPackets.filter(([id]) => id === packetId).length, packets, mode + ": stale stream");
          assert.equal(wire.sentRpcs.filter(([id]) => id === 26 || id === 154).length, announcements, mode + ": stale callbacks");
          const generation = session.vehicles.get(5)!.StreamGeneration!;
          publish(generation, 50); publish(oldGeneration, -300); harness.advance(80);
          const current = make(generation, 50);
          const encode = mode === "driver" ? encodeVehicleSync : mode === "passenger" ? encodePassengerSync : mode === "unoccupied" ? encodeUnoccupiedSync : encodeTrailerSync;
          assert.deepEqual(wire.sentPackets.filter(([id]) => id === packetId).at(-1)![1], encode(current), mode + ": accepted current state survives stale update");
          const { streamGeneration: _generation, ...untagged } = current;
          assert.deepEqual(encode(current), encode(untagged), "metadata does not change wire bytes");
        } finally { session.stop(); }
      }
    });
  });
  describe("positive cases", () => {
    test("explicit entry and delayed exit each announce once through state refreshes", async () => {
      const { session, wire } = await spawnedSession();
      try {
        session.sendEnterVehicle(5, false); session.setVehicleState(null); session.setVehicleState(drive());
        for (let frame = 0; frame < 10; frame++) session.setVehicleState(drive());
        assert.equal(rpcCount(wire, 26), 1);
        session.sendExitVehicle(5);
        for (let frame = 0; frame < 10; frame++) session.setVehicleState(drive());
        session.setVehicleState(null); session.setVehicleState(null); assert.equal(rpcCount(wire, 154), 1);
      } finally { session.stop(); }
    });
    test("bare setter transitions retain legacy callbacks, including switching cars", async () => {
      const { session, wire } = await spawnedSession();
      try {
        session.setVehicleState(drive(5)); session.setVehicleState(drive(6)); session.setVehicleState(null);
        assert.deepEqual(wire.sentRpcs.filter(([id]) => id === 26 || id === 154).map(([id, bytes]) => [id, new BitStream(bytes).readU16()]), [[26, 5], [154, 5], [26, 6], [154, 6]]);
      } finally { session.stop(); }
    });
    test("passenger explicit callbacks cannot suppress a later driver ride in the same car", async () => {
      const { session, wire } = await spawnedSession();
      try {
        session.sendEnterVehicle(5, true); session.setPassengerState({ ...drive(), seat: 1 }); session.sendExitVehicle(5); session.setPassengerState(null);
        session.setVehicleState(drive()); session.setVehicleState(null); assert.equal(rpcCount(wire, 26), 2); assert.equal(rpcCount(wire, 154), 2);
      } finally { session.stop(); }
    });
  });
});

test("the driven packet 200 body decodes with the expected vehicle id", async () => {
  const { session, wire } = await spawnedSession();
  session.setVehicleState({
    vehicleId: 77,
    position: { x: 100, y: -200, z: 5 },
    rotation: quatFromZAngle(2),
    health: 900,
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  const sent = wire.sentPackets.filter(([id]) => id === 200).at(-1);
  assert.ok(sent, "vehicle sync sent");
  const decoded = PlayerVehicleSyncCodec.decode!(new BitStream(sent![1]));
  assert.ok(decoded);
  assert.equal(decoded!.VehicleID, 77);
  assert.equal(decoded!.Health, 900);
  session.stop();
});

test("a repeated vehicle stream-in retires cached driver and passenger authority before any render frame", async () => {
  const harness = new PumpLoopHarness();
  for (const passenger of [false, true]) {
    const { session, wire } = await spawnedSession({ makeLoopChannel: harness.makeLoopChannel, loopClock: harness.loopClock });
    try {
      const payload = StreamInVehicleCodec.encode!(streamInFixture(5, 411)).toBytes();
      wire.incomingRpc(164, payload);
      const state = { vehicleId: 5, position: { x: 10, y: 20, z: 13 } };
      if (passenger) session.setPassengerState({ ...state, seat: 1 });
      else session.setVehicleState(state);
      harness.advance(80);
      const packetId = passenger ? 211 : 200;
      const before = wire.sentPackets.filter(([id]) => id === packetId).length;
      assert.ok(before > 0);
      const exits = wire.sentRpcs.filter(([id]) => id === 154).length;
      wire.incomingRpc(164, payload);
      harness.advance(80);
      assert.equal(wire.sentPackets.filter(([id]) => id === packetId).length, before);
      assert.ok(wire.sentPackets.some(([id]) => id === 207));
      assert.equal(wire.sentRpcs.filter(([id]) => id === 154).length, exits, "replacement is not a manual exit");
    } finally {
      session.stop();
    }
  }
});

test("identical same-id vehicle streams have distinct local lifetimes without changing wire bytes", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  // BodyColour -1 (u32) = never recoloured, as open.mp streams it: the stream-in keeps the spawn Colour1/2,
  // so the pool row still re-encodes to the wire bytes. A set BodyColour is folded into Colour1/2 (RPC 96 tests).
  const unpainted = { BodyColour1: 0xffffffff, BodyColour2: 0xffffffff };
  const payload = StreamInVehicleCodec.encode!({ ...streamInFixture(1, 495), ...unpainted }).toBytes();
  wire.incomingRpc(164, payload);
  const first = session.vehicles.get(1)!;
  wire.incomingRpc(147, SetVehicleHealthCodec.encode!({ VehicleID: 1, health: 800 }).toBytes());
  assert.equal(session.vehicles.get(1)?.StreamGeneration, first.StreamGeneration, "ordinary state patches retain lifetime");
  wire.incomingRpc(165, StreamOutVehicleCodec.encode!({ VehicleID: 1 }).toBytes());
  wire.incomingRpc(164, payload);
  const second = session.vehicles.get(1)!;
  assert.ok(first.StreamGeneration !== undefined);
  assert.ok(second.StreamGeneration! > first.StreamGeneration);
  assert.deepEqual(StreamInVehicleCodec.encode!(second).toBytes(), payload, "local generation is not a codec field");
  wire.incomingRpc(164, payload);
  assert.ok(session.vehicles.get(1)!.StreamGeneration! > second.StreamGeneration!, "even a repeated stream-in is a new lifetime");
  session.stop();
});

test("RPC 164/165 maintain the vehicle pool and fire stream events", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const streamedIn: number[] = [];
  const streamedOut: number[] = [];
  session.onVehicleStreamIn((v) => streamedIn.push(v.VehicleID));
  session.onVehicleStreamOut((id) => streamedOut.push(id));

  wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(1, 495)).toBytes());
  wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(2, 411)).toBytes());
  assert.deepEqual(streamedIn, [1, 2]);
  assert.deepEqual(
    [...session.vehicles.keys()].sort(),
    [1, 2],
  );
  assert.equal(session.vehicles.get(1)!.ModelID, 495);
  assert.equal(session.vehicles.get(1)!.Siren, 1);

  wire.incomingRpc(165, StreamOutVehicleCodec.encode!({ VehicleID: 1 }).toBytes());
  assert.deepEqual(streamedOut, [1]);
  assert.deepEqual([...session.vehicles.keys()], [2]);
});

test("RPC 70/71 update the local seating and fire events", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const seatings: Array<null | { seat: number; vehicleId: number }> = [];
  session.onLocalSeating((s) => seatings.push(s && { ...s }));

  wire.incomingRpc(70, PutPlayerInVehicleCodec.encode!({ VehicleID: 5, SeatID: 0 }).toBytes());
  assert.deepEqual(session.localSeating, { seat: 0, vehicleId: 5 });
  wire.incomingRpc(71, new Uint8Array(0));
  assert.equal(session.localSeating, null);
  assert.deepEqual(seatings, [{ seat: 0, vehicleId: 5 }, null]);
});

// ---------------------------------------------------------------------------
// Remote combat (packet 203 aim relays, packet 206 tracers, RPC 166 deaths)
// ---------------------------------------------------------------------------

test("onRemoteUpdate fires for incoming aim sync (packet 203 relay)", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const updates: Array<{ playerId: number; type: string }> = [];
  session.onRemoteUpdate((u) => updates.push({ playerId: u.playerId, type: u.type }));

  const wire0 = PlayerAimSyncCodec.encode!({
    PlayerID: 9,
    CamMode: 4, // third-person weapon aim
    CamFrontVector: { x: 0.36, y: -0.48, z: 0.8 },
    CamPos: { x: -280.5, y: 2168.25, z: 108.1 },
    AimZ: 106.9,
    ZoomWepState: (2 << 6) | 35,
    AspectRatio: 178,
  }).toBytes();
  wire.incomingPacket(203, wire0.subarray(1)); // wire strips the id byte

  assert.equal(updates.length, 1);
  assert.equal(updates[0]!.playerId, 9);
  assert.equal(updates[0]!.type, "aim");
});

test("onRemoteUpdate fires for incoming passenger sync (packet 211 relay)", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const updates: Array<{ playerId: number; type: string }> = [];
  session.onRemoteUpdate((u) => updates.push({ playerId: u.playerId, type: u.type }));

  // Low byte: SeatID=1 (front passenger); high byte: WeaponID=24 (deagle).
  const wire0 = PlayerPassengerSyncCodec.encode!({
    PlayerID: 9,
    VehicleID: 411,
    DriveBySeatAdditionalKeyWeapon: (24 << 8) | 0x01,
    HealthArmour: { x: 88, y: 0 }, // two raw bytes server->client
    LeftRight: 0,
    UpDown: 0,
    Keys: 0,
    Position: { x: 2100, y: -1100, z: 24 },
  }).toBytes();
  wire.incomingPacket(211, wire0.subarray(1)); // wire strips the id byte

  assert.equal(updates.length, 1);
  assert.equal(updates[0]!.playerId, 9);
  assert.equal(updates[0]!.type, "passenger");

  // Truncated relay bodies are dropped silently (no update, no throw).
  wire.incomingPacket(211, wire0.subarray(1, 10));
  assert.equal(updates.length, 1);
});

test("every relayed 206 emits remoteBullet; incomingBullet only when it targets us", async () => {
  const { session, wire } = await spawnedSession(); // our PlayerID is 7
  const seen: string[] = [];
  session.onRemoteUpdate((u) => seen.push(u.type));

  const shot = (hitId: number): Uint8Array =>
    PlayerBulletSyncCodec.encode!({
      PlayerID: 3,
      HitType: 1,
      HitID: hitId,
      Origin: { x: 1, y: 2, z: 3 },
      HitPos: { x: 4, y: 5, z: 6 },
      Offset: { x: 0, y: 0, z: 0 },
      WeaponID: 22,
    }).toBytes().subarray(1); // wire strips the id byte

  wire.incomingPacket(206, shot(7)); // US
  wire.incomingPacket(206, shot(9)); // someone else

  // Shot at us: the tracer first, then the victim-side damage event (unchanged).
  // Shot past us: the tracer only.
  assert.deepEqual(seen, ["remoteBullet", "incomingBullet", "remoteBullet"]);
  session.stop();
});

/** Exact server relay shape from the frozen codec; no client->server prefix assumptions. */
function vehicleShotRelay(vehicleId: number, shooterId = 3): Uint8Array {
  return PlayerBulletSyncCodec.encode!({
    PlayerID: shooterId, HitType: 2, HitID: vehicleId, WeaponID: 24,
    Origin: { x: -286, y: 2160, z: 114 },
    HitPos: { x: -286, y: 2170, z: 114 },
    Offset: { x: 0, y: -0.4, z: 0.8 },
  }).toBytes().subarray(1);
}

test("vehicle 206 relays route a timestamped candidate only to the streamed local driver", async () => {
  const { session, wire } = await spawnedSession();
  const updates: RemoteUpdate[] = [];
  session.onRemoteUpdate((update) => updates.push(update));
  wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(5, 411)).toBytes());
  session.setVehicleState({ vehicleId: 5, position: streamInFixture(5, 411).Position, health: 900 });
  const rpcCount = wire.sentRpcs.length;
  const before = Date.now();
  wire.incomingPacket(206, vehicleShotRelay(5));
  const after = Date.now();
  assert.deepEqual(updates.map((update) => update.type), ["remoteBullet", "incomingVehicleBullet"]);
  const incoming = updates[1];
  assert.ok(incoming?.type === "incomingVehicleBullet");
  assert.equal(incoming.vehicleId, 5);
  assert.equal(incoming.playerId, 3);
  assert.equal(incoming.data.HitType, 2);
  assert.deepEqual(incoming.data.Offset, { x: 0, y: Math.fround(-0.4), z: Math.fround(0.8) });
  assert.ok(incoming.receivedAtMs >= before && incoming.receivedAtMs <= after);
  assert.equal(session.vehicles.get(5)?.Health, 1000, "routing never changes health; game-side validation owns that");
  assert.equal(wire.sentRpcs.length, rpcCount, "a vehicle candidate sends neither player damage nor death RPCs");
  session.stop();
});

test("parked, passenger, other-car, self and dead vehicle shots grant no local vehicle damage authority", async () => {
  const { session, wire } = await spawnedSession();
  const updates: RemoteUpdate[] = [];
  session.onRemoteUpdate((update) => updates.push(update));
  for (const id of [5, 6]) wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(id, 411)).toBytes());
  wire.incomingPacket(206, vehicleShotRelay(5)); // parked
  session.setPassengerState({ vehicleId: 5, seat: 1, position: streamInFixture(5, 411).Position });
  wire.incomingPacket(206, vehicleShotRelay(5));
  session.setVehicleState({ vehicleId: 5, position: streamInFixture(5, 411).Position, health: 1000 });
  wire.incomingPacket(206, vehicleShotRelay(6));
  wire.incomingPacket(206, vehicleShotRelay(5, 7)); // impossible server relay from ourselves
  session.setVehicleState({ vehicleId: 5, position: streamInFixture(5, 411).Position, health: 0 });
  wire.incomingPacket(206, vehicleShotRelay(5));
  session.setVehicleState({ vehicleId: 5, position: streamInFixture(5, 411).Position, health: 1000 });
  wire.incomingRpc(147, SetVehicleHealthCodec.encode!({ VehicleID: 5, health: 0 }).toBytes());
  wire.incomingPacket(206, vehicleShotRelay(5));
  assert.deepEqual(updates.map((update) => update.type), new Array(6).fill("remoteBullet"));
  session.stop();
});

test("vehicle shot authority ends on exit, stream-out, death and disconnect, including reused vehicle ids", async () => {
  for (const end of ["exit", "streamOut", "death", "disconnect"] as const) {
    const { session, wire } = await spawnedSession();
    const updates: RemoteUpdate[] = [];
    session.onRemoteUpdate((update) => updates.push(update));
    wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(5, 411)).toBytes());
    session.setVehicleState({ vehicleId: 5, position: streamInFixture(5, 411).Position, health: 1000 });
    if (end === "exit") session.setVehicleState(null);
    if (end === "streamOut") {
      wire.incomingRpc(165, StreamOutVehicleCodec.encode!({ VehicleID: 5 }).toBytes());
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(5, 411)).toBytes());
    }
    if (end === "death") {
      session.setLocalState({ position: { x: 0, y: 0, z: 0 }, health: 100 });
      session.setLocalState({ position: { x: 0, y: 0, z: 0 }, health: 0 });
    }
    if (end === "disconnect") session.stop();
    wire.incomingPacket(206, vehicleShotRelay(5));
    assert.deepEqual(updates.map((update) => update.type), ["remoteBullet"], end);
    session.stop();
  }
});

test("RPC 166 PlayerDeath emits a death update for the dead player", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const updates: Array<{ playerId: number; type: string }> = [];
  session.onRemoteUpdate((u) => updates.push({ playerId: u.playerId, type: u.type }));

  wire.incomingRpc(166, PlayerDeathCodec.encode!({ PlayerID: 3 }).toBytes());

  assert.deepEqual(updates, [{ playerId: 3, type: "death" }]);
});

// Script-created world state (RPC 44 family + pickups 95/63) — the frozen codecs'
// encode is the golden-byte oracle for what the server writes.

test("object and pickup RPCs emit world events verbatim", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: Array<{ type: string; data: unknown }> = [];
  session.onWorldEvent((e) => events.push({ type: e.type, data: e.data }));

  const object = CreateObjectCodec.encode!({
    AttachmentData: { id: 0, offset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, syncRotation: false, type: 0 },
    CameraCollision: true,
    DrawDistance: 300,
    isDL: true,
    Materials: [],
    MaterialsCount: 0,
    ModelID: 19309,
    ObjectID: 7,
    Position: { x: 2495, y: -1675, z: 13.5 },
    Rotation: { x: 0, y: 0, z: 1.2 },
  });
  wire.incomingRpc(44, object.toBytes());
  wire.incomingRpc(47, DestroyObjectCodec.encode!({ ObjectID: 7 }).toBytes());
  wire.incomingRpc(99, MoveObjectCodec.encode!({
    CurrentPosition: { x: 0, y: 0, z: 0 },
    ObjectID: 7,
    Speed: 0.01,
    TargetPos: { x: 1, y: 2, z: 3 },
    TargetRot: { x: 0, y: 0, z: 0 },
  }).toBytes());
  wire.incomingRpc(95, PlayerCreatePickupCodec.encode!({
    Model: 1240,
    PickupID: 1,
    Position: { x: 2496, y: -1676, z: 13.5 },
    Type: 12,
  }).toBytes());
  wire.incomingRpc(63, PlayerDestroyPickupCodec.encode!({ PickupID: 1 }).toBytes());

  assert.deepEqual(
    events.map((e) => e.type),
    ["objectCreate", "objectDestroy", "objectMove", "pickupCreate", "pickupDestroy"],
  );
  const created = events[0].data as { ModelID: number; ObjectID: number };
  assert.equal(created.ObjectID, 7);
  assert.equal(created.ModelID, 19309);
  session.stop();
});

test("malformed object RPCs are dropped without emitting", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: string[] = [];
  session.onWorldEvent((e) => events.push(e.type));

  wire.incomingRpc(44, new Uint8Array([7, 0])); // truncated far past any field
  wire.incomingRpc(45, SetObjectPositionCodec.encode!({ ObjectID: 9, Position: { x: 1, y: 2, z: 3 } }).toBytes());

  assert.deepEqual(events, ["objectSetPosition"]);
  session.stop();
});

// Script-shown HUD textdraws (RPC 134/135/105) — the frozen codecs' encode is the
// golden-byte oracle for what the server writes; the relay must be verbatim.

/** A full RPC 134 payload (both global and per-player variants by override). */
function showTextDraw(overrides: Partial<PlayerShowTextDraw> = {}): PlayerShowTextDraw {
  return {
    PlayerTextDraw: false,
    TextDrawID: 12,
    UseBox: false,
    Alignment: 2,
    Proportional: true,
    LetterSize: { x: 0.5, y: 1 },
    LetterColour: { a: 0xff, b: 0x34, g: 0x16, r: 0x9c },
    TextSize: { x: 200, y: 20 },
    BoxColour: { a: 0x80, b: 0, g: 0, r: 0 },
    Shadow: 1,
    Outline: 2,
    BackgroundColour: { a: 0xff, b: 0, g: 0, r: 0 },
    Style: 2,
    Selectable: false,
    Position: { x: 500, y: 150 },
    Model: 0,
    Rotation: { x: 0, y: 0, z: 0 },
    Zoom: 1,
    Color1: -1,
    Color2: -1,
    Text: "DERBY PROOF",
    ...overrides,
  };
}

test("textdraw RPCs 134/105/135 emit textdraw events verbatim", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: TextdrawEvent[] = [];
  session.onTextdraw((event) => events.push(event));

  const draw = showTextDraw();
  wire.incomingRpc(134, PlayerShowTextDrawCodec.encode!(draw).toBytes());
  wire.incomingRpc(
    105,
    PlayerTextDrawSetStringCodec.encode!({ PlayerTextDraw: false, TextDrawID: 12, Text: "CHANGED 7" }).toBytes(),
  );
  wire.incomingRpc(135, PlayerHideTextDrawCodec.encode!({ PlayerTextDraw: false, TextDrawID: 12 }).toBytes());

  // Byte-symmetric decode: the relayed payloads equal the encoded ones exactly.
  assert.deepEqual(events[0], { type: "show", data: draw });
  assert.deepEqual(events[1], { type: "setString", data: { PlayerTextDraw: false, TextDrawID: 12, Text: "CHANGED 7" } });
  assert.deepEqual(events[2], { type: "hide", data: { PlayerTextDraw: false, TextDrawID: 12 } });
  session.stop();
});

test("per-player textdraws decode the raw wire id into their own namespace", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: TextdrawEvent[] = [];
  session.onTextdraw((event) => events.push(event));

  // PlayerTextDraw encodes as raw id 2048 + TextDrawID (GLOBAL_TEXTDRAW_POOL_SIZE).
  wire.incomingRpc(134, PlayerShowTextDrawCodec.encode!(showTextDraw({ PlayerTextDraw: true, TextDrawID: 3 })).toBytes());
  wire.incomingRpc(135, PlayerHideTextDrawCodec.encode!({ PlayerTextDraw: true, TextDrawID: 3 }).toBytes());

  assert.equal(events[0].type, "show");
  assert.equal(events[0].data.PlayerTextDraw, true);
  assert.equal(events[0].data.TextDrawID, 3);
  assert.deepEqual(events[1], { type: "hide", data: { PlayerTextDraw: true, TextDrawID: 3 } });
  session.stop();
});

test("malformed textdraw RPCs are dropped without emitting", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: TextdrawEvent[] = [];
  session.onTextdraw((event) => events.push(event));

  wire.incomingRpc(134, new Uint8Array([12, 0])); // truncated far past any field
  wire.incomingRpc(105, new Uint8Array([12])); // id but no string

  assert.deepEqual(events, []);
  session.stop();
});

test("onTextdraw unsubscribes", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: TextdrawEvent[] = [];
  const off = session.onTextdraw((event) => events.push(event));

  wire.incomingRpc(135, PlayerHideTextDrawCodec.encode!({ PlayerTextDraw: false, TextDrawID: 1 }).toBytes());
  off();
  wire.incomingRpc(135, PlayerHideTextDrawCodec.encode!({ PlayerTextDraw: false, TextDrawID: 2 }).toBytes());

  assert.equal(events.length, 1);
  session.stop();
});

// ---------------------------------------------------------------------------
// Scoreboard (RPC 155 request loop + score/ping merge)
// ---------------------------------------------------------------------------

test("spawn sends the empty RPC 155 request immediately, then on the cadence; stop() halts it", async () => {
  const { session, wire } = await spawnedSession({ scoresPollMs: 60 });
  assert.deepEqual(
    wire.sentRpcs.some(([id, body]) => id === 155 && body.length === 0),
    true,
    "one empty RPC 155 request fires on spawn",
  );
  const immediate = wire.sentRpcs.filter(([id]) => id === 155).length;
  assert.equal(immediate, 1);

  await new Promise((resolve) => setTimeout(resolve, 200)); // ~3 cadence ticks
  const polled = wire.sentRpcs.filter(([id]) => id === 155).length;
  assert.ok(polled >= 3, `cadence requests flowing (got ${polled})`);

  session.stop();
  const afterStop = wire.sentRpcs.filter(([id]) => id === 155).length;
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(
    wire.sentRpcs.filter(([id]) => id === 155).length,
    afterStop,
    "no requests after stop()",
  );
});

test("playerBoard synthesizes the local row before any 155 response", async () => {
  const { session } = await spawnedSession();
  const board = session.playerBoard();
  assert.equal(board.length, 1); // ourselves — the server never pools our own id
  assert.equal(board[0]!.id, 7);
  assert.equal(board[0]!.name, "webclient");
  assert.equal(board[0]!.isNpc, false);
  assert.equal(board[0]!.score, undefined);
  assert.equal(board[0]!.ping, undefined);
  session.stop();
});

test("RPC 155 response merges score/ping into pool rows and our own synthesized row", async () => {
  const { session, wire } = await spawnedSession();
  wire.incomingRpc(
    137,
    PlayerJoinCodec.encode!({ PlayerID: 3, Col: colour(255, 0, 0), IsNPC: 0, Name: "otherguy" }).toBytes(),
  );
  const boardUpdates: number[] = [];
  session.onBoardUpdate(() => boardUpdates.push(session.playerBoard().length));
  assert.deepEqual(session.playerBoard().map((row) => row.id), [3, 7]);

  // Before the reply: score/ping undefined, local row already synthesized (init landed).
  const before = session.playerBoard().find((row) => row.id === 7);
  assert.ok(before, "local row present pre-reply");
  assert.equal(before!.name, "webclient");
  assert.equal(before!.score, undefined);

  wire.incomingRpc(
    155,
    SendPlayerScoresAndPingsCodec.encode!({
      Players: [
        { id: 3, score: 5, ping: 42 },
        { id: 7, score: 9, ping: 13 },
      ],
    }).toBytes(),
  );

  const board = session.playerBoard();
  assert.equal(board.length, 2);
  const other = board.find((row) => row.id === 3);
  assert.equal(other!.name, "otherguy");
  assert.equal(other!.score, 5);
  assert.equal(other!.ping, 42);
  const self = board.find((row) => row.id === 7);
  assert.equal(self!.name, "webclient");
  assert.equal(self!.isNpc, false);
  assert.equal(self!.score, 9);
  assert.equal(self!.ping, 13);
  assert.ok(boardUpdates.at(-1) === 2, "score merge fired a board update");
  session.stop();
});

test("RPC 72 SetPlayerColor for ourselves lands on the synthesized row", async () => {
  const { session, wire } = await spawnedSession();
  wire.incomingRpc(72, SetPlayerColorCodec.encode!({ PlayerID: 7, Col: colour(0, 255, 0) }).toBytes());
  const self = session.playerBoard().find((row) => row.id === 7);
  assert.equal(self?.color, colourToRGBA(colour(0, 255, 0)));
  session.stop();
});

// ---------------------------------------------------------------------------
// Dialogs (RPC 61 ShowDialog in / RPC 62 OnPlayerDialogResponse out)
// ---------------------------------------------------------------------------

/** One incoming RPC 61 body, built with the frozen codec's symmetric encode. */
function showDialogWire(dialog: ShowDialog): Uint8Array {
  return ShowDialogCodec.encode!(dialog).toBytes();
}

test("RPC 61 opens a dialog: onDialog fires and currentDialog() holds the decoded fields", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: Array<ShowDialog | null> = [];
  session.onDialog((dialog) => events.push(dialog && { ...dialog }));

  // The body rides huffman compression on the wire — repetitive multiline text
  // makes the round-trip non-trivial.
  const dialog: ShowDialog = {
    ID: 7,
    Style: 2, // LIST
    Title: "Derby shop",
    FirstButton: "Select",
    SecondButton: "Quit",
    Body: "Alpha\nBravo\nCharlie\nCharlie\nBravo\nAlpha\nthe quick brown fox jumps over the lazy dog",
  };
  wire.incomingRpc(61, showDialogWire(dialog));

  assert.equal(events.length, 1);
  assert.deepEqual(events[0], dialog); // decompressed body identical to the source
  assert.equal(session.currentDialog()?.ID, 7);
  assert.equal(session.currentDialog()?.Style, 2);
  assert.equal(session.currentDialog()?.Body, dialog.Body);
});

test("a second RPC 61 replaces the open dialog; ID -1 closes it", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: Array<number | null> = []; // dialog IDs (null = closed)
  session.onDialog((dialog) => events.push(dialog === null ? null : dialog.ID));

  wire.incomingRpc(61, showDialogWire({
    ID: 3, Style: 0, Title: "First", FirstButton: "OK", SecondButton: "", Body: "replaced immediately",
  }));
  wire.incomingRpc(61, showDialogWire({
    ID: 4, Style: 1, Title: "Second", FirstButton: "Send", SecondButton: "Cancel", Body: "name?",
  }));
  // Replacement is immediate — no null in between (vanilla has no stacking).
  assert.deepEqual(events, [3, 4]);
  assert.equal(session.currentDialog()?.ID, 4);

  wire.incomingRpc(61, showDialogWire({
    ID: -1, Style: 0, Title: "", FirstButton: "", SecondButton: "", Body: "",
  }));
  assert.deepEqual(events, [3, 4, null]);
  assert.equal(session.currentDialog(), null);
});

test("respondDialog sends the byte-exact RPC 62 body, clears the dialog and fires null", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: Array<number | null> = [];
  session.onDialog((dialog) => events.push(dialog === null ? null : dialog.ID));

  wire.incomingRpc(61, showDialogWire({
    ID: 9, Style: 2, Title: "Pick", FirstButton: "Pick", SecondButton: "Close", Body: "Alpha\nBravo\nCharlie",
  }));
  session.respondDialog(1, 1, "Bravo"); // first button, row 1 selected

  // Byte-exact against the frozen codec — the ID comes from the open dialog.
  const expected = OnPlayerDialogResponseCodec.encode!({
    ID: 9, Response: 1, ListItem: 1, Text: "Bravo",
  }).toBytes();
  assert.deepEqual(wire.lastRpc(62), expected);
  assert.equal(session.currentDialog(), null);
  assert.deepEqual(events, [9, null]);

  // Second respond with nothing open: silent no-op (no RPC, no callback).
  session.respondDialog(0, -1, "");
  assert.equal(wire.sentRpcs.filter(([id]) => id === 62).length, 1);
  assert.deepEqual(events, [9, null]);
  assert.equal(session.currentDialog(), null);
});

// ---------------------------------------------------------------------------
// Money (RPC 18 GivePlayerMoney in / RPC 20 ResetPlayerMoney in / packet 205 out)
// ---------------------------------------------------------------------------

test("RPC 18 adds (negative works) and RPC 20 zeroes; each change pushes a byte-exact 205 and fires onMoney", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const seen: number[] = [];
  session.onMoney((total) => seen.push(total));

  const give = (amount: number): void => wire.incomingRpc(18, GivePlayerMoneyCodec.encode!({ Money: amount }).toBytes());
  const statsSent = (): Array<[number, Uint8Array]> => wire.sentPackets.filter(([id]) => id === 205);

  give(1000);
  assert.equal(session.money(), 1000);
  give(-250);
  assert.equal(session.money(), 750, "negative GivePlayerMoney subtracts (raw total, no clamp in the model)");
  wire.incomingRpc(20, new Uint8Array(0)); // ResetPlayerMoney: empty body
  assert.equal(session.money(), 0);
  assert.deepEqual(seen, [1000, 750, 0], "onMoney fired once per change with the new total");

  // One stats sync per change, byte-exact against the frozen encode (DrunkLevel 0).
  const expected = [1000, 750, 0].map((total) =>
    PlayerStatsSyncCodec.encode!({ Money: total, DrunkLevel: 0 }).toBytes()
  );
  assert.deepEqual(statsSent().map(([, body]) => body), expected);
  session.stop();
});

test("no 205 and no onMoney when the total does not actually change", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const seen: number[] = [];
  session.onMoney((total) => seen.push(total));

  wire.incomingRpc(20, new Uint8Array(0)); // zero at 0: nothing changes
  wire.incomingRpc(18, GivePlayerMoneyCodec.encode!({ Money: 0 }).toBytes()); // +0: nothing changes
  assert.equal(session.money(), 0);
  assert.deepEqual(seen, []);
  assert.equal(wire.sentPackets.filter(([id]) => id === 205).length, 0);
  session.stop();
});

test("onMoney seeds 0 after PlayerInit, then tracks changes", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const seen: number[] = [];
  session.onMoney((total) => seen.push(total));

  session.start();
  assert.deepEqual(seen, [], "nothing before the welcome burst");
  wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
  assert.deepEqual(seen, [0], "seeded with the starting total right after PlayerInit");

  wire.incomingRpc(18, GivePlayerMoneyCodec.encode!({ Money: 500 }).toBytes());
  assert.deepEqual(seen, [0, 500]);
  session.stop();
});

test("deathDropAmount() exposes PlayerInit.SetDeathDropAmount (0 before init)", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  assert.equal(session.deathDropAmount(), 0);

  session.start();
  wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit(12345)).toBytes());
  assert.equal(session.deathDropAmount(), 12345);
  session.stop();
});

// ---------------------------------------------------------------------------
// Pickups (RPC 95/63 tracking out, RPC 131 OnPlayerPickUpPickup in)
// ---------------------------------------------------------------------------

test("sendPickUp sends the byte-exact RPC 131 body; no-op before spawn", async () => {
  const { session, wire } = await spawnedSession();

  session.sendPickUp(0x0a1b2c3d);
  // Byte-exact vs the frozen codec's read (pickups_main.cpp reads one i32) —
  // little-endian, no length prefix.
  assert.deepEqual(wire.lastRpc(131), new Uint8Array([0x3d, 0x2c, 0x1b, 0x0a]));
  assert.deepEqual(OnPlayerPickUpPickupCodec.decode!(new BitStream(wire.lastRpc(131))), {
    PickupID: 0x0a1b2c3d,
  });
  session.stop();

  // After stop (not spawned): silent no-op.
  session.sendPickUp(1);
  assert.equal(wire.sentRpcs.filter(([id]) => id === 131).length, 1);
});

test("RPC 95 populates pickupsOf (re-sent ids replace); RPC 63 removes", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });

  const create = (id: number, model: number): void =>
    wire.incomingRpc(95, PlayerCreatePickupCodec.encode!({
      Model: model,
      PickupID: id,
      Position: { x: 2496, y: -1676, z: 13.5 },
      Type: 2,
    }).toBytes());

  create(4, 1240);
  create(9, 1242);
  create(4, 1240); // open.mp restreams on move/vw-change: same id replaces
  assert.deepEqual([...session.pickupsOf().keys()].sort(), [4, 9]);
  assert.equal(session.pickupsOf().get(4)?.Model, 1240);
  assert.equal(session.pickupsOf().get(9)?.Type, 2);

  wire.incomingRpc(63, PlayerDestroyPickupCodec.encode!({ PickupID: 4 }).toBytes());
  assert.deepEqual([...session.pickupsOf().keys()], [9]);
  session.stop();
});

// ---------------------------------------------------------------------------
// Server-applied effects (RPC 14 health / 66 armour / 22 weapon in)
// ---------------------------------------------------------------------------

test("RPC 14/66/22 decode into player-effect events with the wire values", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const effects: Array<{ kind: string; [field: string]: unknown }> = [];
  session.onPlayerEffect((effect) => effects.push({ ...effect }));

  wire.incomingRpc(14, SetPlayerHealthCodec.encode!({ Health: 42.75 }).toBytes());
  wire.incomingRpc(66, SetPlayerArmourCodec.encode!({ Armour: 77.5 }).toBytes());
  wire.incomingRpc(22, GivePlayerWeaponCodec.encode!({ Weapon: 24, Ammo: 123 }).toBytes());

  assert.deepEqual(effects, [
    { kind: "health", health: 42.75 },
    { kind: "armour", armour: 77.5 },
    { kind: "weapon", weapon: 24, ammo: 123 },
  ]);
  session.stop();
});

test("malformed effect RPCs are dropped without emitting", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const effects: string[] = [];
  session.onPlayerEffect((effect) => effects.push(effect.kind));

  wire.incomingRpc(14, new Uint8Array([1, 2])); // truncated f32
  wire.incomingRpc(22, new Uint8Array([0, 0, 0])); // truncated u32 pair

  assert.deepEqual(effects, []);
  session.stop();
});

test("server health/armour ride the foot sync until the game pushes a changed value", async () => {
  const { session, wire } = await spawnedSession();
  const footSent = (): Array<Uint8Array> => wire.sentPackets.filter(([id]) => id === 207).map(([, body]) => body);
  const lastHealthArmour = (): { x: number; y: number } => {
    const decoded = PlayerFootSyncCodec.decode!(new BitStream(footSent().at(-1)!));
    return decoded!.HealthArmour;
  };

  // Game pushing its own (unchanged) value: the override must survive it.
  session.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 100, armour: 0 });

  wire.incomingRpc(14, SetPlayerHealthCodec.encode!({ Health: 42.75 }).toBytes());
  wire.incomingRpc(66, SetPlayerArmourCodec.encode!({ Armour: 77.5 }).toBytes());
  await new Promise((resolve) => setTimeout(resolve, 120)); // OnFootRate is 40 in buildInit
  // f32 absolute values, truncated to the sync bytes by the encoder.
  assert.deepEqual(lastHealthArmour(), { x: 42, y: 77 });

  // The game pushing the SAME numbers again (nothing moved): override stays.
  session.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 100, armour: 0 });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(lastHealthArmour(), { x: 42, y: 77 });

  // The game applying the effect (its value MOVED): the push takes over.
  session.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 42, armour: 77 });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(lastHealthArmour(), { x: 42, y: 77 });

  // ...and once the game moves on its own, no override is left to fight it.
  session.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 90, armour: 12 });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(lastHealthArmour(), { x: 90, y: 12 });
  session.stop();
});

test("a fresh spawn clears any leftover server-vitals override", async () => {
  const { session, wire } = await spawnedSession();
  wire.incomingRpc(14, SetPlayerHealthCodec.encode!({ Health: 20 }).toBytes());

  // Scripted SpawnPlayer: 129 Allow 2 -> 52 -> a fresh life with class-default vitals.
  wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 2 }).toBytes());
  await new Promise((resolve) => setTimeout(resolve, 120));
  const decoded = PlayerFootSyncCodec.decode!(
    new BitStream(wire.sentPackets.filter(([id]) => id === 207).at(-1)![1]),
  );
  assert.equal(decoded!.HealthArmour.x, 100, "fallback state carries 100, not the stale RPC 14 value");
  session.stop();
});

// ---------------------------------------------------------------------------
// Server-owned world state (M5): weather / world time / interior / gravity /
// server teleports (RPC 12/13).
// ---------------------------------------------------------------------------

test("PlayerInit seeds weather/worldTime/gravity onto onWorldState + the accessors", async () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const states: WorldStateEvent[] = [];
  session.onWorldState((state) => states.push(state));

  const init = buildInit();
  init.SetWeather = 18; // derby's OnGameModeInit SetWeather(18)
  init.SetWorldTime = 20; // SetWorldTime(20) — HOURS on the wire
  init.SetGravity = 0.0125;
  wire.incomingRpc(139, PlayerInitCodec.encode!(init).toBytes());

  assert.deepEqual(
    states,
    [
      { kind: "weather", weather: 18 },
      { kind: "worldTime", minutes: 1200 }, // hours -> minutes (GameClock's unit)
      { kind: "gravity", gravity: 0.012500000186264515 }, // f32 on the wire
    ],
  );
  assert.equal(session.weather(), 18);
  assert.equal(session.worldTime(), 1200);
  assert.ok(Math.abs(session.gravity() - 0.0125) < 1e-6, "f32 gravity");
  assert.equal(session.interior(), 0, "no interior in the welcome burst — stays 0");
  session.stop();
});

test("live RPCs 152/94/29/156/146 update the world state and fire onWorldState", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const states: WorldStateEvent[] = [];
  session.onWorldState((state) => states.push(state));

  wire.incomingRpc(152, SetPlayerWeatherCodec.encode!({ WeatherID: 8 }).toBytes());
  wire.incomingRpc(94, SetPlayerWorldTimeCodec.encode!({ Time: 6 }).toBytes());
  wire.incomingRpc(29, SetPlayerTimeCodec.encode!({ Hour: 6, Minute: 30 }).toBytes());
  wire.incomingRpc(156, SetPlayerInteriorCodec.encode!({ Interior: 7 }).toBytes());
  wire.incomingRpc(146, SetPlayerGravityCodec.encode!({ Gravity: 0.005 }).toBytes());

  assert.deepEqual(states, [
    { kind: "weather", weather: 8 },
    { kind: "worldTime", minutes: 360 }, // RPC 94 carries HOURS
    { kind: "worldTime", minutes: 390 }, // RPC 29 carries hour + minute
    { kind: "interior", interior: 7 },
    { kind: "gravity", gravity: 0.004999999888241291 }, // f32 on the wire
  ]);
  assert.equal(session.weather(), 8);
  assert.equal(session.worldTime(), 390);
  assert.equal(session.interior(), 7);
  assert.ok(Math.abs(session.gravity() - 0.005) < 1e-6, "f32 gravity");
  session.stop();
});

test("identical world-state RPCs are no-ops (one event per real change)", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const states: WorldStateEvent[] = [];
  session.onWorldState((state) => states.push(state));

  wire.incomingRpc(156, SetPlayerInteriorCodec.encode!({ Interior: 7 }).toBytes());
  wire.incomingRpc(156, SetPlayerInteriorCodec.encode!({ Interior: 7 }).toBytes()); // same again
  wire.incomingRpc(152, SetPlayerWeatherCodec.encode!({ WeatherID: 3 }).toBytes());
  wire.incomingRpc(152, SetPlayerWeatherCodec.encode!({ WeatherID: 3 }).toBytes()); // same again

  assert.deepEqual(states, [
    { kind: "interior", interior: 7 },
    { kind: "weather", weather: 3 },
  ]);
  session.stop();
});

describe("server interior acknowledgements", () => {
  describe("negative cases", () => {
    test("does not acknowledge offline values, connection startup, init seeds or the default exterior", () => {
      const wire = new MockWire();
      const session = new SampSession(wire, { name: "webclient", token: 42 });
      const acknowledgements = (): Array<[number, Uint8Array]> => wire.sentRpcs.filter(([id]) => id === 118);
      wire.incomingRpc(156, Uint8Array.of(7));
      assert.equal(acknowledgements().length, 0);
      session.start();
      wire.incomingRpc(156, Uint8Array.of(8));
      assert.equal(acknowledgements().length, 0, "RakNet connection alone is not an accepted SA-MP session");
      wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
      assert.equal(session.interior(), 0, "the accepted connection begins outside; PlayerInit has no interior field");
      wire.incomingRpc(156, Uint8Array.of(0));
      assert.equal(acknowledgements().length, 0, "no initial zero acknowledgement or seed echo");
      session.stop();
    });

    test("does not acknowledge truncated commands or echo client-only RPC 118", () => {
      const wire = new MockWire();
      const session = new SampSession(wire, { name: "webclient", token: 42 });
      wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
      wire.incomingRpc(156, new Uint8Array());
      wire.incomingRpc(118, Uint8Array.of(5));
      assert.equal(session.interior(), 0);
      assert.equal(wire.sentRpcs.filter(([id]) => id === 118).length, 0);
      session.stop();
    });

    test("stops acknowledging disconnected or denied sessions and accepts the same interior in a new connection", () => {
      const wire = new MockWire();
      const session = new SampSession(wire, { name: "webclient", token: 42 });
      session.start();
      wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
      wire.incomingRpc(156, Uint8Array.of(5));
      session.stop();
      wire.incomingRpc(156, Uint8Array.of(0));
      session.start();
      wire.incomingRpc(156, Uint8Array.of(5));
      assert.deepEqual(wire.sentRpcs.filter(([id]) => id === 118).map(([, body]) => [...body]), [[5]]);
      wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
      wire.incomingRpc(156, Uint8Array.of(5));
      wire.incomingRpc(130, Uint8Array.of(1));
      wire.incomingRpc(156, Uint8Array.of(0));
      assert.deepEqual(wire.sentRpcs.filter(([id]) => id === 118).map(([, body]) => [...body]), [[5], [5]]);
      session.stop();
    });

    test("does not send a stale acknowledgement when a world listener disconnects or replaces the connection", () => {
      for (const reconnect of [false, true]) {
        const wire = new MockWire();
        const session = new SampSession(wire, { name: "webclient", token: 42 });
        wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
        session.onWorldState((state) => {
          if (state.kind !== "interior") return;
          session.stop();
          if (reconnect) {
            session.start();
            wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
          }
        });
        wire.incomingRpc(156, Uint8Array.of(5));
        assert.equal(wire.sentRpcs.filter(([id]) => id === 118).length, 0);
        session.stop();
      }
    });
  });

  describe("positive cases", () => {
    test("acknowledges real RPC 156 changes after the area event with exactly one u8, including zero and repeat suppression", () => {
      const wire = new MockWire();
      const session = new SampSession(wire, { name: "webclient", token: 42 });
      const order: string[] = [];
      const send = wire.sendRpc.bind(wire);
      wire.sendRpc = (id, body): void => {
        if (id === OnPlayerInteriorChangeCodec.id) order.push(`ack:${body[0]}`);
        send(id, body);
      };
      session.start();
      wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
      session.onWorldState((state) => {
        if (state.kind !== "interior") return;
        assert.equal(session.interior(), state.interior, "the accepted area is stored before listeners run");
        order.push(`area:${state.interior}`);
      });
      for (const interior of [5, 5, 0, 0, 255, 255, 5]) {
        wire.incomingRpc(156, SetPlayerInteriorCodec.encode!({ Interior: interior }).toBytes());
      }
      const bodies = wire.sentRpcs.filter(([id]) => id === OnPlayerInteriorChangeCodec.id).map(([, body]) => body);
      assert.deepEqual(bodies.map((body) => [...body]), [[5], [0], [255], [5]], "exact RPC118 payloads, no u32 or prior-interior field");
      assert.deepEqual(bodies.map((body) => OnPlayerInteriorChangeCodec.decode!(new BitStream(body))), [
        { Interior: 5 }, { Interior: 0 }, { Interior: 255 }, { Interior: 5 },
      ]);
      assert.deepEqual(order, ["area:5", "ack:5", "area:0", "ack:0", "area:255", "ack:255", "area:5", "ack:5"]);
      session.stop();
    });

    test("reports the final accepted interior when an area callback replaces the command before acknowledgement", () => {
      const wire = new MockWire();
      const session = new SampSession(wire, { name: "webclient", token: 42 });
      wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
      session.onWorldState((state) => {
        if (state.kind === "interior" && state.interior === 5) wire.incomingRpc(156, Uint8Array.of(7));
      });
      wire.incomingRpc(156, Uint8Array.of(5));
      assert.equal(session.interior(), 7);
      assert.deepEqual(wire.sentRpcs.filter(([id]) => id === 118).map(([, body]) => [...body]), [[7]]);
      session.stop();
    });
  });
});

test("RPC 12/13 SetPlayerPosition teleports ride the foot sync until the game lands on them", async () => {
  const { session, wire } = await spawnedSession();
  const states: WorldStateEvent[] = [];
  session.onWorldState((state) => states.push(state));
  const lastFootPosition = (): { x: number; y: number; z: number } => {
    const decoded = PlayerFootSyncCodec.decode!(
      new BitStream(wire.sentPackets.filter(([id]) => id === 207).at(-1)![1]),
    );
    return decoded!.Position;
  };

  // The game pushes its own position (walking around Ganton) — no override yet.
  session.setLocalState({ position: { x: 2495, y: -1675, z: 13 }, health: 100 });
  await new Promise((resolve) => setTimeout(resolve, 120));

  // RPC 12: the server moves us (derby /int).
  wire.incomingRpc(12, SetPlayerPositionCodec.encode!({ Pos: { x: 2500, y: -1680, z: 13 } }).toBytes());
  assert.deepEqual(states, [{ kind: "position", position: { x: 2500, y: -1680, z: 13 } }]);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(lastFootPosition(), { x: 2500, y: -1680, z: 13 }, "override rides the wire");

  // The game still pushing the OLD spot (it has not teleported yet): override stays.
  session.setLocalState({ position: { x: 2495, y: -1675, z: 13 }, health: 100 });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(lastFootPosition(), { x: 2500, y: -1680, z: 13 });

  // The game lands ON the server position (within 2 m): the teleport is consumed.
  session.setLocalState({ position: { x: 2501, y: -1680, z: 13 }, health: 100 });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(lastFootPosition(), { x: 2501, y: -1680, z: 13 }, "the game's push wins back");

  // ...and the game walking on from there is unconstrained again.
  session.setLocalState({ position: { x: 2503, y: -1682, z: 13 }, health: 100 });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(lastFootPosition(), { x: 2503, y: -1682, z: 13 });

  // RPC 13 (SetPlayerPositionFindZ) overrides the same way.
  wire.incomingRpc(13, SetPlayerPositionFindZCodec.encode!({ Pos: { x: 0, y: 0, z: 10 } }).toBytes());
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(lastFootPosition(), { x: 0, y: 0, z: 10 });
  assert.equal(states.length, 2, "one event per teleport");
  session.stop();
});

test("a server teleport is cleared by a fresh spawn (the game re-places at the class spawn)", async () => {
  const { session, wire } = await spawnedSession();
  wire.incomingRpc(12, SetPlayerPositionCodec.encode!({ Pos: { x: 5, y: 5, z: 5 } }).toBytes());

  wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 2 }).toBytes());
  await new Promise((resolve) => setTimeout(resolve, 120));
  const decoded = PlayerFootSyncCodec.decode!(
    new BitStream(wire.sentPackets.filter(([id]) => id === 207).at(-1)![1]),
  );
  assert.equal(decoded!.Position.x, 2495, "the fallback class spawn flows, not the stale teleport");
  assert.equal(decoded!.Position.y, -1675);
  assert.ok(Math.abs(decoded!.Position.z - 13.4) < 0.01, "f32 class-spawn z");
  session.stop();
});

test("onWorldState unsubscribes", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const states: string[] = [];
  const off = session.onWorldState((state) => states.push(state.kind));

  wire.incomingRpc(152, SetPlayerWeatherCodec.encode!({ WeatherID: 1 }).toBytes());
  off();
  wire.incomingRpc(152, SetPlayerWeatherCodec.encode!({ WeatherID: 2 }).toBytes());
  assert.deepEqual(states, ["weather"]);
  assert.equal(session.weather(), 2, "accessor tracks regardless of subscribers");
  session.stop();
});

// ---------------------------------------------------------------------------
// M5-8 world markers: text labels (36/58), gang zones (108/120/121/85),
// checkpoints (107/37/38/39), map icons (56/144) + the client-local death drop.
// ---------------------------------------------------------------------------

import {
  DisableCheckpointCodec,
  DisableRaceCheckpointCodec,
  FlashGangZoneCodec,
  HideGangZoneCodec,
  PlayerHideTextLabelCodec,
  type PlayerShowTextLabel,
  PlayerShowTextLabelCodec,
  RemovePlayerMapIconCodec,
  SetCheckpointCodec,
  SetPlayerMapIconCodec,
  SetRaceCheckpointCodec,
  ShowGangZoneCodec,
  StopFlashGangZoneCodec,
} from "../netcode/index.js";

function showLabel(overrides: Partial<PlayerShowTextLabel> = {}) {
  return PlayerShowTextLabelCodec.encode!({
    PlayerTextLabel: false,
    TextLabelID: 3,
    Col: colour(0, 255, 0, 0xaa),
    Position: { x: 1, y: 2, z: 3 },
    DrawDistance: 200,
    LOS: true,
    PlayerAttachID: 0xffff,
    VehicleAttachID: 0xffff,
    Text: "{00FF00}hello",
    ...overrides,
  }).toBytes();
}

test("text labels: RPC 36 shows (verbatim + raw-id store), RPC 58 hides", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: string[] = [];
  session.onTextLabel((event) => events.push(event.type));

  wire.incomingRpc(36, showLabel());
  assert.deepEqual(events, ["show"]);
  const label = session.textLabelsOf().get(3);
  assert.ok(label, "stored at the raw global id");
  assert.equal(label!.Text, "{00FF00}hello");
  assert.equal(label!.DrawDistance, 200);
  assert.equal(label!.Col.g, 255);
  assert.equal(label!.Col.a, 0xaa);

  // Per-player namespace: same pool-relative id, different raw key.
  wire.incomingRpc(36, showLabel({ PlayerTextLabel: true, TextLabelID: 3, Text: "mine" }));
  assert.deepEqual(events, ["show", "show"]);
  assert.equal(session.textLabelsOf().size, 2, "both namespaces coexist");
  assert.equal(session.textLabelsOf().get(1024 + 3)!.Text, "mine");

  wire.incomingRpc(58, PlayerHideTextLabelCodec.encode!({ PlayerTextLabel: false, TextLabelID: 3 }).toBytes());
  assert.deepEqual(events, ["show", "show", "hide"]);
  assert.equal(session.textLabelsOf().size, 1, "only the global one is gone");
  session.stop();
});

test("gang zones: show/hide/flash/stopFlash events + the tracked flash state", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: string[] = [];
  session.onGangZone((event) => events.push(event.type));

  wire.incomingRpc(
    108,
    ShowGangZoneCodec.encode!({ ID: 9, Min: { x: 0, y: 0 }, Max: { x: 40, y: 40 }, Col: colour(255, 0, 0, 0x80) }).toBytes(),
  );
  assert.deepEqual(events, ["show"]);
  const zone = session.gangZonesOf().get(9);
  assert.ok(zone, "tracked at the client-mapped id");
  assert.equal(zone!.FlashColor, null);
  assert.equal(zone!.Col.r, 255);

  wire.incomingRpc(121, FlashGangZoneCodec.encode!({ ID: 9, Col: colour(0, 0, 255, 0x80) }).toBytes());
  assert.deepEqual(events, ["show", "flash"]);
  assert.equal(session.gangZonesOf().get(9)!.FlashColor!.b, 255, "flash colour tracked");

  wire.incomingRpc(85, StopFlashGangZoneCodec.encode!({ ID: 9 }).toBytes());
  assert.equal(session.gangZonesOf().get(9)!.FlashColor, null);

  wire.incomingRpc(120, HideGangZoneCodec.encode!({ ID: 9 }).toBytes());
  assert.deepEqual(events, ["show", "flash", "stopFlash", "hide"]);
  assert.equal(session.gangZonesOf().size, 0);
  session.stop();
});

test("checkpoints: set/disable for both kinds, singletons, accessors", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: string[] = [];
  session.onCheckpoint((event) => events.push(event.type));

  wire.incomingRpc(107, SetCheckpointCodec.encode!({ position: { x: 1, y: 2, z: 3 }, size: 5 }).toBytes());
  assert.deepEqual(events, ["set"]);
  assert.equal(session.checkpoint()!.size, 5, "size is the RADIUS");

  wire.incomingRpc(38, SetRaceCheckpointCodec.encode!({
    type: 0,
    position: { x: 1, y: 2, z: 3 },
    nextPosition: { x: 11, y: 2, z: 3 },
    size: 6,
  }).toBytes());
  assert.deepEqual(events, ["set", "setRace"]);
  assert.equal(session.raceCheckpoint()!.type, 0);

  wire.incomingRpc(37, DisableCheckpointCodec.encode!({}).toBytes());
  wire.incomingRpc(39, DisableRaceCheckpointCodec.encode!({}).toBytes());
  assert.deepEqual(events, ["set", "setRace", "disable", "disableRace"]);
  assert.equal(session.checkpoint(), null);
  assert.equal(session.raceCheckpoint(), null);
  session.stop();
});

test("map icons: RPC 56 set + 144 remove, keyed by IconID", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: string[] = [];
  session.onMapIcon((event) => events.push(event.type));

  wire.incomingRpc(
    56,
    SetPlayerMapIconCodec.encode!({ IconID: 1, Pos: { x: 9, y: 9, z: 3 }, Type: 12, Col: colour(255, 0, 0), Style: 0 }).toBytes(),
  );
  assert.deepEqual(events, ["set"]);
  const icon = session.mapIconsOf().get(1);
  assert.ok(icon);
  assert.equal(icon!.Type, 12);

  wire.incomingRpc(144, RemovePlayerMapIconCodec.encode!({ IconID: 1 }).toBytes());
  assert.deepEqual(events, ["set", "remove"]);
  assert.equal(session.mapIconsOf().size, 0);
  session.stop();
});

test("death drop: a remote death drops at the last synced position; claiming adds money + pushes 205", async () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  session.start();
  wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit(5000)).toBytes());
  wire.incomingRpc(128, classResponse(7));
  wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
  assert.equal(session.state, "spawned");
  assert.equal(session.deathDropAmount(), 5000);

  // Player 5 walks to a known spot (server->client foot form).
  wire.incomingPacket(207, PlayerFootSyncCodec.encode!({
    PlayerID: 5,
    LeftRight: 0,
    UpDown: 0,
    Keys: 0,
    WeaponAdditionalKey: 0,
    SpecialAction: 0,
    Position: { x: 100, y: 200, z: 10 },
    Rotation: { x: 0, y: 0, z: 0, w: 1 },
    HealthArmour: { x: 100, y: 0 },
    Velocity: { x: 0, y: 0, z: 0 },
    AnimationID: 0,
    AnimationFlags: 0,
    SurfingData: { type: 0, id: 0, offset: { x: 0, y: 0, z: 0 } },
  }).toBytes().subarray(1));

  // They die elsewhere-streamed: RPC 166 -> a local drop at their last spot.
  wire.incomingRpc(166, PlayerDeathCodec.encode!({ PlayerID: 5 }).toBytes());
  const drop = [...session.deathDropsOf().values()][0];
  assert.ok(drop, "drop spawned");
  assert.equal(drop.amount, 5000);
  assert.equal(drop.playerId, 5);
  assert.equal(drop.position.x, 100);

  // Claim: walk onto it (the money change pushes packet 205, like RPC 18).
  const statsBefore = wire.sentPackets.filter(([id]) => id === 205).length;
  session.setLocalState({ health: 100, position: { x: 100, y: 200, z: 10 } });
  assert.equal(session.money(), 5000);
  assert.equal(session.deathDropsOf().size, 0, "claimed one-shot");
  assert.equal(wire.sentPackets.filter(([id]) => id === 205).length, statsBefore + 1);

  // Standing beside it (3 m) claims nothing.
  wire.incomingRpc(166, PlayerDeathCodec.encode!({ PlayerID: 5 }).toBytes());
  session.setLocalState({ health: 100, position: { x: 103.5, y: 200, z: 10 } });
  assert.equal(session.money(), 5000, "outside the 1.5 m bubble");
  session.stop();
});

test("death drop: no amount (0) or no synced position -> no drop", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  session.start();
  wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit(0)).toBytes()); // deathDropAmount 0
  wire.incomingRpc(166, PlayerDeathCodec.encode!({ PlayerID: 5 }).toBytes());
  assert.equal(session.deathDropsOf().size, 0, "no amount configured");
  session.stop();
});

// ---------------------------------------------------------------------------
// M5-9 vehicle sync: unoccupied (209) + trailer (210) out/in, trailer links
// (RPC 148/149), special actions (RPC 88).
// ---------------------------------------------------------------------------

import { AttachTrailerCodec, DetachTrailerCodec, SetPlayerSpecialActionCodec } from "../netcode/index.js";
import { PlayerUnoccupiedSyncCodec, PlayerTrailerSyncCodec } from "../netcode/vehicle.js";

test("encodeUnoccupiedSync emits a server-acceptable orthonormal basis (the 1e-6 gate)", () => {
  // A yaw far from the axis-aligned specials — the worst case for f32 drift.
  const state: LocalUnoccupiedVehicleState = {
    position: { x: -256, y: 2167, z: 107.6 },
    rotation: quatFromZAngle(0.9),
    vehicleId: 7,
    velocity: { x: 8, y: 0, z: 0 },
  };
  const bs = new BitStream(encodeUnoccupiedSync(state));
  bs.readU16(); // VehicleID
  bs.readU8(); // SeatID
  const roll = bs.readVec3()!;
  const rotation = bs.readVec3()!;
  const len = (v: { x: number; y: number; z: number }): number => Math.hypot(v.x, v.y, v.z);
  assert.ok(Math.abs(len(roll) - 1) < 1e-6, `|Roll|-1 = ${Math.abs(len(roll) - 1)}`);
  assert.ok(Math.abs(len(rotation) - 1) < 1e-6, `|Rotation|-1 = ${Math.abs(len(rotation) - 1)}`);
  const dot = Math.abs(roll.x * rotation.x + roll.y * rotation.y + roll.z * rotation.z);
  assert.ok(dot < 1e-6, `dot = ${dot}`);
  // Angular velocity clamps to the server's +/-1 gate.
  const clamped = encodeUnoccupiedSync({
    angularVelocity: { x: 5, y: -5, z: 0.5 },
    position: { x: 0, y: 0, z: 0 },
    vehicleId: 1,
    velocity: { x: 0, y: 0, z: 0 },
  });
  const cbs = new BitStream(clamped);
  cbs.readU16();
  cbs.readU8();
  cbs.readVec3();
  cbs.readVec3();
  cbs.readVec3();
  cbs.readVec3();
  const av = cbs.readVec3()!;
  assert.equal(av.x, 1);
  assert.equal(av.y, -1);
});

test("unoccupied sync accompanies foot sync; trailer rides with the cab's 200; null stops secondary sync", async () => {
  const { session, wire } = await spawnedSession();
  await new Promise((resolve) => setTimeout(resolve, 60));
  const footBefore = wire.sentPackets.filter(([id]) => id === 207).length;
  const vehicleBefore = wire.sentPackets.filter(([id]) => id === 200).length;

  session.setUnoccupiedVehicleState({
    position: { x: 1, y: 2, z: 3 },
    rotation: quatFromZAngle(0.5),
    vehicleId: 9,
    velocity: { x: 4, y: 0, z: 0 },
  });
  await new Promise((resolve) => setTimeout(resolve, 130));
  const after209 = wire.sentPackets.filter(([id]) => id === 209).length;
  assert.ok(after209 >= 2, "packet 209 flowing");
  assert.ok(wire.sentPackets.filter(([id]) => id === 207).length > footBefore, "on-foot primary sync continues while simulating an unoccupied car");

  session.setVehicleState({ position: { x: 0, y: 0, z: 0 }, vehicleId: 9 });
  session.setTrailerState({ position: { x: 0, y: 0, z: 0 }, vehicleId: 10 });
  await new Promise((resolve) => setTimeout(resolve, 130));
  assert.ok(wire.sentPackets.filter(([id]) => id === 200).length > vehicleBefore, "cab 200 resumed");
  assert.ok(wire.sentPackets.filter(([id]) => id === 210).length >= 2, "trailer 210 rides with the 200");

  session.setVehicleState(null);
  session.setTrailerState(null);
  session.setUnoccupiedVehicleState(null);
  await new Promise((resolve) => setTimeout(resolve, 130));
  assert.ok(wire.sentPackets.filter(([id]) => id === 207).length > footBefore, "foot sync restored");
  session.stop();
});

test("a released rider sends foot and driverless sync; death keeps only the secondary stream", async () => {
  const { session, wire } = await spawnedSession();
  try {
    session.setLocalState({ position: { x: 10, y: 20, z: 3 }, health: 100 });
    session.setVehicleState({ position: { x: 0, y: 0, z: 0 }, vehicleId: 9 });
    session.setUnoccupiedVehicleState({ position: { x: 0, y: 0, z: 0 }, vehicleId: 9, velocity: { x: 2, y: 0, z: 0 } });
    session.setVehicleState(null);
    await tick(100);
    const feet = wire.sentPackets.filter(([id]) => id === 207).length;
    const cars = wire.sentPackets.filter(([id]) => id === 209).length;
    assert.ok(feet >= 2 && cars >= 2, "independent player and vehicle states both flow after release");
    session.setLocalState({ position: { x: 10, y: 20, z: 3 }, health: 0 });
    await tick(100);
    assert.equal(wire.sentPackets.filter(([id]) => id === 207).length, feet, "a corpse cannot return the server to OnFoot");
    assert.ok(wire.sentPackets.filter(([id]) => id === 209).length > cars, "driverless simulation survives the player's death");
  } finally { session.stop(); }
});

test("relayed 209/210 parse (PlayerID-prefixed server form) and emit unoccupied/trailer updates", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const updates: Array<{ playerId: number; type: string; vehicleId?: number }> = [];
  session.onRemoteUpdate((update) => {
    if (update.type === "unoccupied" || update.type === "trailer") {
      updates.push({ playerId: update.playerId, type: update.type, vehicleId: update.data.VehicleID });
    }
  });

  // The relay wire form is the codec's encode output minus its leading packet
  // id byte: [PlayerID u16][body] — the server prefixes the simulator's id.
  const relayOf = (encoded: Uint8Array): Uint8Array => encoded.subarray(1);
  wire.incomingPacket(
    209,
    relayOf(
      PlayerUnoccupiedSyncCodec.encode!({
        PlayerID: 3,
        VehicleID: 9,
        SeatID: 0,
        Roll: { x: 1, y: 0, z: 0 },
        Rotation: { x: 0, y: 1, z: 0 },
        Position: { x: -256, y: 2167, z: 107 },
        Velocity: { x: 8, y: 0, z: 0 },
        AngularVelocity: { x: 0, y: 0, z: 0 },
        Health: 1000,
      } as never).toBytes(),
    ),
  );
  wire.incomingPacket(
    210,
    relayOf(
      PlayerTrailerSyncCodec.encode!({
        PlayerID: 3,
        VehicleID: 10,
        Position: { x: 1, y: 2, z: 3 },
        Quat: { x: 0, y: 0, z: 0, w: 1 },
        Velocity: { x: 5, y: 0, z: 0 },
        TurnVelocity: { x: 0, y: 0, z: 0 },
      } as never).toBytes(),
    ),
  );
  assert.deepEqual(updates, [
    { playerId: 3, type: "unoccupied", vehicleId: 9 },
    { playerId: 3, type: "trailer", vehicleId: 10 },
  ]);
  session.stop();
});

test("encodeTrailerSync writes the client->server form (no player prefix)", () => {
  const body = encodeTrailerSync({
    position: { x: 1, y: 2, z: 3 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    turnVelocity: { x: 9, y: 0, z: 0 },
    vehicleId: 10,
    velocity: { x: 5, y: 0, z: 0 },
  });
  const bs = new BitStream(body);
  assert.equal(bs.readU16(), 10);
  assert.equal(bs.readVec3()!.x, 1);
  assert.equal(bs.readGTAQuat()!.w, 1, "raw quat in glm memory order (w first) — the server's readGTAQuat");
  assert.equal(bs.readVec3()!.x, 5);
  assert.equal(bs.readVec3()!.x, 1, "turn velocity clamped to the +/-1 gate");
});

test("RPC 148/149 track the trailer link and emit world events; RPC 88 sets the special action", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: string[] = [];
  const effects: string[] = [];
  session.onWorldEvent((event) => events.push(event.type));
  session.onPlayerEffect((effect) => effects.push(effect.kind));

  wire.incomingRpc(148, AttachTrailerCodec.encode!({ TrailerID: 6, VehicleID: 5 }).toBytes());
  assert.deepEqual(events, ["trailerAttach"]);
  assert.equal(session.trailerOf(5), 6);

  wire.incomingRpc(149, DetachTrailerCodec.encode!({ VehicleID: 5 }).toBytes());
  assert.deepEqual(events, ["trailerAttach", "trailerDetach"]);
  assert.equal(session.trailerOf(5), null);

  wire.incomingRpc(88, SetPlayerSpecialActionCodec.encode!({ Action: 10 }).toBytes());
  assert.equal(session.specialAction(), 10);
  assert.deepEqual(effects, ["specialAction"]);
  session.stop();
});

// ---------------------------------------------------------------------------
// M5-10 outgoing reports: RPC 115 damage, RPC 26/154 enter/exit announcements
// (bodies byte-verified through the frozen codecs' server-side decode).
// ---------------------------------------------------------------------------

test("M5-10: reportDamage body decodes through the frozen server-side codec (bit Taking, u16, f32, u32, u32)", async () => {
  const { OnPlayerGiveTakeDamageCodec } = await import("../netcode/index.js");
  const { encodeGiveTakeDamage, BODY_PART } = await import("./samp-session.js");
  for (const taking of [true, false]) {
    const body = encodeGiveTakeDamage({ taking, playerId: 3, damage: 8.25, weaponId: 24, bodypart: BODY_PART.Head });
    assert.equal(body.length, 15, "1 bit + 2 + 4 + 4 + 4 bytes = 14 bytes + 1 bit -> 15 bytes");
    const decoded = OnPlayerGiveTakeDamageCodec.decode!(new BitStream(body));
    assert.deepEqual(decoded, { Taking: taking, PlayerID: 3, Damage: 8.25, WeaponID: 24, Bodypart: 9 });
  }
});

test("M5-10: reportDamage / sendEnterVehicle / sendExitVehicle are gated on spawned and drop negative damage", async () => {
  const { OnPlayerEnterVehicleCodec, OnPlayerExitVehicleCodec } = await import("../netcode/index.js");
  const idle = new MockWire();
  const idleSession = new SampSession(idle, { name: "dmg", token: 1 });
  idleSession.start();
  idleSession.reportDamage({ taking: true, playerId: 1, damage: 5, weaponId: 22, bodypart: 3 });
  idleSession.sendEnterVehicle(4, false);
  idleSession.sendExitVehicle(4);
  assert.equal(idle.sentRpcs.filter(([id]) => id === 115 || id === 26 || id === 154).length, 0, "nothing before spawn");
  idleSession.stop();

  const { session, wire } = await spawnedSession();
  session.reportDamage({ taking: false, playerId: 1, damage: -1, weaponId: 22, bodypart: 3 });
  assert.equal(wire.sentRpcs.filter(([id]) => id === 115).length, 0, "negative damage is dropped client-side too");
  session.reportDamage({ taking: false, playerId: 1, damage: 5, weaponId: 22, bodypart: 3 });
  assert.equal(wire.sentRpcs.filter(([id]) => id === 115).length, 1);

  session.sendEnterVehicle(4, true);
  assert.deepEqual(OnPlayerEnterVehicleCodec.decode!(new BitStream(wire.lastRpc(26))), { VehicleID: 4, Passenger: 1 });
  session.sendExitVehicle(4);
  assert.deepEqual(OnPlayerExitVehicleCodec.decode!(new BitStream(wire.lastRpc(154))), { VehicleID: 4 });
  session.stop();
});

// ---------------------------------------------------------------------------
// M5-10 session half A: player effects (RPC 15/19/90/145/67/21/133/35/68/74/80),
// pool (69/11/80/89/34), the UI/world buses (73/16/camera/55/59/86-87/41-42),
// spectating (124/126/127 + packet 212), environment (48/17/30/111), stream
// in/out (32/163), packet 204, degrees on the wire, respawn fixes.
// ---------------------------------------------------------------------------
import {
  ApplyPlayerAnimationCodec,
  AttachCameraToObjectCodec,
  ClearPlayerTasksCodec,
  InterpolateCameraCodec,
  PlayAudioStreamForPlayerCodec,
  PlayerPlaySoundCodec,
  PlayerSpectatePlayerCodec,
  PlayerSpectateVehicleCodec,
  PlayerSpectatorSyncCodec,
  PlayerStreamInCodec,
  PlayerStreamOutCodec,
  PlayerWeaponsUpdateCodec,
  SendDeathMessageCodec,
  SendGameTextCodec,
  SetPlayerAmmoCodec,
  SetPlayerArmedWeaponCodec,
  SetPlayerCameraLookAtCodec,
  SetPlayerCameraPositionCodec,
  SetPlayerChatBubbleCodec,
  SetPlayerDrunkLevelCodec,
  SetPlayerFacingAngleCodec,
  SetPlayerFightingStyleCodec,
  SetPlayerNameCodec,
  SetPlayerSkillLevelCodec,
  SetPlayerSkinCodec,
  SetPlayerTeamCodec,
  SetPlayerVelocityCodec,
  SetPlayerVirtualWorldCodec,
  SetPlayerWantedLevelCodec,
  SetSpawnInfoCodec,
  SetWorldBoundsCodec,
  ShowPlayerNameTagForPlayerCodec,
  TogglePlayerClockCodec,
  TogglePlayerControllableCodec,
  TogglePlayerSpectatingCodec,
  ToggleWidescreenCodec,
} from "../netcode/index.js";
import { PlayerUnoccupiedSyncCodec as UnoccupiedRelayCodec } from "../netcode/vehicle.js";
import {
  type CameraEvent,
  encodeSpectatorSync,
  encodeWeaponsUpdate,
  NO_TARGET,
  type PlayerEffect,
  type RemoteUpdate,
  type SpectateEvent,
  toWireQuat,
} from "./samp-session.js";

const tick = (ms = 120): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function lastFoot(wire: MockWire) {
  const body = wire.sentPackets.filter(([id]) => id === 207).at(-1);
  assert.ok(body, "no 207 sent");
  return PlayerFootSyncCodec.decode!(new BitStream(body[1]))!;
}

function joinPlayer(wire: MockWire, id: number, name: string): void {
  wire.incomingRpc(137, PlayerJoinCodec.encode!({ PlayerID: id, Col: { r: 1, g: 2, b: 3, a: 255 }, IsNPC: 0, Name: name }).toBytes());
}

test("M5-10: quatFromZAngle takes DEGREES (the wire unit) — 90 -> z = sin 45°, 0 -> identity", () => {
  const q = quatFromZAngle(90);
  assert.ok(Math.abs(q.z - Math.sin(Math.PI / 4)) < 1e-12);
  assert.ok(Math.abs(q.w - Math.cos(Math.PI / 4)) < 1e-12);
  assert.deepEqual(quatFromZAngle(0), { x: 0, y: 0, z: 0, w: 1 });
  // 269.14 (the derby class angle as the wire carries it) is NOT a tiny radian turn.
  assert.ok(Math.abs(quatFromZAngle(269.1425).w - Math.cos((269.1425 * Math.PI) / 360)) < 1e-12);
});

test("M5-10: the raw client->server quaternion is written w,x,y,z (glm memory order) in 207/200/210, CONJUGATED", () => {
  // Wire truth from the live /angle oracle (rpc-proof-a): a 90° yaw sent as-is
  // read back 270 server-side; the conjugate (-x,-y,-z, w) reads 90.
  const r = { x: 0.1, y: 0.2, z: 0.3, w: 0.9 };
  assert.deepEqual(toWireQuat(r), { x: -0.1, y: -0.2, z: -0.3, w: 0.9 });
  const foot = new BitStream(encodeFootSync({ position: { x: 1, y: 2, z: 3 }, rotation: r }));
  foot.readU16(); foot.readU16(); foot.readU16(); foot.readVec3();
  assert.ok(Math.abs(foot.readF32()! - 0.9) < 1e-6, "w first");
  assert.ok(Math.abs(foot.readF32()! + 0.1) < 1e-6, "then the conjugated x");
  const car = new BitStream(encodeVehicleSync({ vehicleId: 1, position: { x: 1, y: 2, z: 3 }, rotation: r }));
  car.readU16(); car.readU16(); car.readU16(); car.readU16();
  assert.ok(Math.abs(car.readF32()! - 0.9) < 1e-6, "200: w first");
  const trailer = new BitStream(encodeTrailerSync({ vehicleId: 1, position: { x: 1, y: 2, z: 3 }, rotation: r }));
  trailer.readU16(); trailer.readVec3();
  assert.ok(Math.abs(trailer.readF32()! - 0.9) < 1e-6, "210: w first");
});

test("M5-10: player-effect RPCs decode into events with the wire values + the accessors", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const effects: PlayerEffect[] = [];
  session.onPlayerEffect((effect) => effects.push(effect));

  wire.incomingRpc(15, TogglePlayerControllableCodec.encode!({ Enable: false }).toBytes());
  assert.equal(session.isControllable(), false);
  wire.incomingRpc(19, SetPlayerFacingAngleCodec.encode!({ Angle: 90 }).toBytes());
  wire.incomingRpc(90, SetPlayerVelocityCodec.encode!({ Velocity: { x: 0, y: 0, z: 0.5 } }).toBytes());
  wire.incomingRpc(145, SetPlayerAmmoCodec.encode!({ Weapon: 24, Ammo: 77 }).toBytes());
  wire.incomingRpc(67, SetPlayerArmedWeaponCodec.encode!({ Weapon: 24 }).toBytes());
  wire.incomingRpc(21, new Uint8Array(0));
  wire.incomingRpc(133, SetPlayerWantedLevelCodec.encode!({ Level: 3 }).toBytes());
  assert.equal(session.wantedLevel(), 3);
  wire.incomingRpc(35, SetPlayerDrunkLevelCodec.encode!({ Level: 2000 }).toBytes());
  assert.equal(session.drunkLevel(), 2000);
  wire.incomingRpc(74, new Uint8Array(0));
  joinPlayer(wire, 3, "bob");
  wire.incomingRpc(80, ShowPlayerNameTagForPlayerCodec.encode!({ PlayerID: 3, Show: false }).toBytes());
  assert.equal(session.players.get(3)?.nametagHidden, true);

  assert.deepEqual(effects, [
    { kind: "controllable", enabled: false },
    { kind: "facingAngle", angle: 90 },
    { kind: "velocity", velocity: { x: 0, y: 0, z: 0.5 } },
    { kind: "ammo", weapon: 24, ammo: 77 },
    { kind: "armedWeapon", weapon: 24 },
    { kind: "resetWeapons" },
    { kind: "wantedLevel", level: 3 },
    { kind: "drunkLevel", level: 2000 },
    { kind: "forceClassSelection" },
    { kind: "nameTag", playerId: 3, show: false },
  ]);
  session.stop();
});

test("M5-10: RPC 19 SetPlayerFacingAngle rides the 207 as a rotation override until the game turns within 10°", async () => {
  const { session, wire } = await spawnedSession();
  // The heading the server reads: the wire quaternion is the conjugate of the
  // renderer's, so decode it back through toWireQuat (an involution) first.
  const headingOf = (wire: { x: number; y: number; z: number; w: number }): number => {
    const q = toWireQuat(wire);
    return ((Math.atan2(-(2 * (q.x * q.y - q.w * q.z)), 1 - 2 * (q.x * q.x + q.z * q.z)) * 180) / Math.PI + 360) % 360;
  };
  session.setLocalState({ position: { x: 1, y: 2, z: 3 }, rotation: quatFromZAngle(0), health: 100 });
  await tick();
  assert.ok(Math.abs(headingOf(lastFoot(wire).Rotation)) < 0.5, "the game's own heading flows");

  wire.incomingRpc(19, SetPlayerFacingAngleCodec.encode!({ Angle: 90 }).toBytes());
  await tick();
  assert.ok(Math.abs(headingOf(lastFoot(wire).Rotation) - 90) < 0.5, "override rides the wire");

  // The game still facing elsewhere (45°, outside the 10° window): override stays.
  session.setLocalState({ position: { x: 1, y: 2, z: 3 }, rotation: quatFromZAngle(45), health: 100 });
  await tick();
  assert.ok(Math.abs(headingOf(lastFoot(wire).Rotation) - 90) < 0.5);

  // The game turned to 85° (within 10°): consumed — its own rotation flows again.
  session.setLocalState({ position: { x: 1, y: 2, z: 3 }, rotation: quatFromZAngle(85), health: 100 });
  await tick();
  assert.ok(Math.abs(headingOf(lastFoot(wire).Rotation) - 85) < 0.5, "the game's push wins back");
  session.stop();
});

test("M5-10: RPC 35 drunk level pushes a 205 at once and rides every later stats sync", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const stats = (): Array<{ Money: number; DrunkLevel: number }> =>
    wire.sentPackets.filter(([id]) => id === 205).map(([, body]) => PlayerStatsSyncCodec.decode!(new BitStream(body))!);
  wire.incomingRpc(18, GivePlayerMoneyCodec.encode!({ Money: 100 }).toBytes());
  assert.deepEqual(stats(), [{ Money: 100, DrunkLevel: 0 }], "pre-RPC-35 flows stay byte-identical (DrunkLevel 0)");
  wire.incomingRpc(35, SetPlayerDrunkLevelCodec.encode!({ Level: 2000 }).toBytes());
  wire.incomingRpc(18, GivePlayerMoneyCodec.encode!({ Money: 50 }).toBytes());
  assert.deepEqual(stats().slice(1), [
    { Money: 100, DrunkLevel: 2000 },
    { Money: 150, DrunkLevel: 2000 },
  ]);
  session.stop();
});

test("M5-10: RPC 68 SetSpawnInfo replaces classSpawn; the next respawn streams it (fallback foot state)", async () => {
  const { session, wire } = await spawnedSession();
  const info = {
    TeamID: 255, ModelID: 50, CustomModelID: 0, Unknown1: 0,
    Spawn: { x: 10, y: 20, z: 30 }, ZAngle: 90, Weapons: [24, 0, 0], Ammos: [50, 0, 0], isDL: false,
  };
  const effects: PlayerEffect[] = [];
  session.onPlayerEffect((effect) => effects.push(effect));
  wire.incomingRpc(68, SetSpawnInfoCodec.encode!(info).toBytes());
  assert.deepEqual(session.classSpawn, { model: 50, position: { x: 10, y: 20, z: 30 }, zAngle: 90 });
  assert.equal(effects[0]?.kind, "spawnInfo");
  assert.equal(session.playerBoard().find((row) => row.id === 7)?.skin, 50, "the board row re-skins too");

  wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 2 }).toBytes());
  await tick();
  const foot = lastFoot(wire);
  assert.deepEqual(foot.Position, { x: 10, y: 20, z: 30 });
  assert.ok(Math.abs(foot.Rotation.z + Math.sin(Math.PI / 4)) < 1e-5, "degrees heading -> quaternion (conjugated on the wire)");
  session.stop();
});

test("M5-10: a respawn drops the pre-death local state — the class spawn (hp 100) streams until the next push", async () => {
  const { session, wire } = await spawnedSession();
  session.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 100 });
  session.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 0 }); // dies: RPC 53, wasted, silent
  assert.equal(session.state, "wasted");
  const sentBefore = wire.sentPackets.length;
  await tick();
  assert.equal(wire.sentPackets.length, sentBefore, "wasted = sync silent");

  wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 2 }).toBytes());
  await tick();
  const first = lastFoot(wire);
  assert.equal(first.Position.x, 2495, "class spawn, not the corpse position");
  assert.equal(first.HealthArmour.x, 100, "fresh life, not the dead push's 0");

  session.setLocalState({ position: { x: 5, y: 6, z: 7 }, health: 100 });
  await tick();
  assert.deepEqual(lastFoot(wire).Position, { x: 5, y: 6, z: 7 }, "the game's first push takes over");
  session.stop();
});

test("M5-10: RPC 74 ForcePlayerClassSelection sends the NEXT respawn through class selection (auto + manual)", async () => {
  // Auto mode: wasted -> (short fade) -> RPC 128 for the last class -> response -> 129 -> 52.
  const auto = await spawnedSession({ wastedRespawnMs: 30 });
  auto.wire.incomingRpc(74, new Uint8Array(0));
  auto.session.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 100 });
  auto.session.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 0 });
  assert.equal(auto.session.state, "wasted");
  const classRequestsBefore = auto.wire.sentRpcs.filter(([id]) => id === 128).length;
  await tick(80);
  assert.equal(auto.session.state, "classSelection");
  assert.equal(auto.wire.sentRpcs.filter(([id]) => id === 128).length, classRequestsBefore + 1, "class re-requested, not 129");
  const spawnRequestsBefore = auto.wire.sentRpcs.filter(([id]) => id === 129).length;
  auto.wire.incomingRpc(128, classResponse(7));
  assert.equal(auto.wire.sentRpcs.filter(([id]) => id === 129).length, spawnRequestsBefore + 1, "auto mode spawns on the response");
  auto.wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
  assert.equal(auto.session.state, "spawned");
  // One-shot: the following death respawns directly again.
  auto.session.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 100 });
  auto.session.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 0 });
  await tick(80);
  assert.equal(auto.session.state, "spawnRequested");
  auto.session.stop();

  // Manual mode: classInfo emitted, waits for requestSpawn (the panel's ENTER).
  const manualWire = new MockWire();
  const manual = new SampSession(manualWire, { name: "webclient", token: 42, classSelection: true, wastedRespawnMs: 30 });
  manual.start();
  manualWire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
  manualWire.incomingRpc(128, classResponse(7));
  manual.requestSpawn();
  manualWire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
  assert.equal(manual.state, "spawned");
  const infos: ClassInfo[] = [];
  manual.onClassInfo((info) => infos.push(info));
  manualWire.incomingRpc(74, new Uint8Array(0));
  manual.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 100 });
  manual.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 0 });
  await tick(80);
  assert.equal(manual.state, "classSelection");
  assert.equal(manual.isSelectingClass(), true);
  manualWire.incomingRpc(128, classResponse(46));
  assert.equal(infos.length, 1);
  assert.equal(manual.state, "classSelection", "manual mode waits");
  manual.requestSpawn();
  assert.equal(manual.state, "spawnRequested");
  manual.stop();
});

test("M5-10: spectating switches the loop to packet 212 (plain client form); toggling off re-requests spawn", async () => {
  const { session, wire } = await spawnedSession();
  const events: SpectateEvent[] = [];
  session.onSpectate((event) => events.push(event));
  session.setLocalState({ position: { x: 100, y: 200, z: 30 }, keys: 4, health: 100 });
  await tick();

  wire.incomingRpc(124, TogglePlayerSpectatingCodec.encode!({ Enable: true }).toBytes());
  assert.deepEqual(session.spectatingOf(), { enabled: true, target: null });
  const mark = wire.sentPackets.length;
  await tick();
  const after = wire.sentPackets.slice(mark);
  assert.ok(after.length > 0 && after.every(([id]) => id === 212), "only 212 flows while spectating");
  const spec = PlayerSpectatorSyncCodec.decode!(new BitStream(after[0]![1]))!;
  assert.deepEqual(spec, { LeftRight: 0, UpDown: 0, Keys: 4, Position: { x: 100, y: 200, z: 30 } });
  assert.deepEqual([...new BitStream(encodeSpectatorSync({ position: { x: 1, y: 2, z: 3 } })).toBytes()].length, 18, "u16 x3 + vec3");

  wire.incomingRpc(126, PlayerSpectatePlayerCodec.encode!({ PlayerID: 3, SpecCamMode: 1 }).toBytes());
  assert.deepEqual(session.spectatingOf().target, { kind: "player", playerId: 3, mode: 1 });
  wire.incomingRpc(127, PlayerSpectateVehicleCodec.encode!({ VehicleID: 9, SpecCamMode: 3 }).toBytes());
  assert.deepEqual(session.spectatingOf().target, { kind: "vehicle", vehicleId: 9, mode: 3 });

  const spawnRequestsBefore = wire.sentRpcs.filter(([id]) => id === 129).length;
  wire.incomingRpc(124, TogglePlayerSpectatingCodec.encode!({ Enable: false }).toBytes());
  assert.deepEqual(session.spectatingOf(), { enabled: false, target: null });
  assert.equal(session.state, "spawnRequested");
  assert.equal(wire.sentRpcs.filter(([id]) => id === 129).length, spawnRequestsBefore + 1, "RPC 129 re-requested");
  const silentMark = wire.sentPackets.length;
  await tick();
  assert.equal(wire.sentPackets.length, silentMark, "no sync while the respawn is in flight");
  wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
  assert.equal(session.state, "spawned");
  const footMark = wire.sentPackets.length;
  await tick();
  assert.ok(wire.sentPackets.slice(footMark).some(([id]) => id === 207), "foot sync resumes after 52");
  assert.deepEqual(events.map((event) => event.type), ["toggle", "player", "vehicle", "toggle"]);
  session.stop();
});

test("M5-10: a wasted player put into spectate does not self-respawn; the toggle-off does", async () => {
  const { session, wire } = await spawnedSession({ wastedRespawnMs: 30 });
  session.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 100 });
  session.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 0 });
  wire.incomingRpc(124, TogglePlayerSpectatingCodec.encode!({ Enable: true }).toBytes());
  const before = wire.sentRpcs.filter(([id]) => id === 129).length;
  await tick(80);
  assert.equal(session.state, "wasted");
  assert.equal(wire.sentRpcs.filter(([id]) => id === 129).length, before, "the fade timer was cancelled");
  assert.ok(wire.sentPackets.slice(-1).every(([id]) => id === 212), "212 streams for the spectating corpse");
  wire.incomingRpc(124, TogglePlayerSpectatingCodec.encode!({ Enable: false }).toBytes());
  assert.equal(wire.sentRpcs.filter(([id]) => id === 129).length, before + 1);
  session.stop();
});

test("M5-10: pool — RPC 69 team (remote + self), RPC 11 name (Success only), RPC 89 log and RPC34 skill effects without board changes", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  session.start();
  wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes()); // our id = 7
  let boardUpdates = 0;
  session.onBoardUpdate(() => boardUpdates++);
  joinPlayer(wire, 3, "bob");
  boardUpdates = 0;

  wire.incomingRpc(69, SetPlayerTeamCodec.encode!({ PlayerID: 3, Team: 2 }).toBytes());
  wire.incomingRpc(69, SetPlayerTeamCodec.encode!({ PlayerID: 7, Team: 5 }).toBytes());
  assert.equal(session.players.get(3)?.team, 2);
  assert.equal(session.selfTeam(), 5);
  assert.equal(session.playerBoard().find((row) => row.id === 7)?.team, 5);

  wire.incomingRpc(11, SetPlayerNameCodec.encode!({ PlayerID: 3, Name: "nope", Success: 0 }).toBytes());
  assert.equal(session.players.get(3)?.name, "bob", "Success 0 is ignored");
  wire.incomingRpc(11, SetPlayerNameCodec.encode!({ PlayerID: 3, Name: "robert", Success: 1 }).toBytes());
  wire.incomingRpc(11, SetPlayerNameCodec.encode!({ PlayerID: 7, Name: "renamed", Success: 1 }).toBytes());
  assert.equal(session.players.get(3)?.name, "robert");
  assert.equal(session.selfName(), "renamed");
  assert.equal(session.playerBoard().find((row) => row.id === 7)?.name, "renamed");
  assert.equal(boardUpdates, 4, "team x2 + name x2 (the ignored rename emits nothing)");

  const logBefore = session.log.length;
  wire.incomingRpc(89, SetPlayerFightingStyleCodec.encode!({ PlayerID: 3, Style: 6 }).toBytes());
  wire.incomingRpc(34, SetPlayerSkillLevelCodec.encode!({ PlayerID: 3, SkillType: 2, SkillLevel: 999 }).toBytes());
  assert.equal(session.log.length, logBefore + 2);
  assert.ok(session.log.at(-1)!.includes("999"));
  assert.equal(boardUpdates, 4, "no board update for style/skill");
  session.stop();
});

test("M5-10: RPC 153 SetPlayerSkin for OUR id lands in selfSkin(), the board row and classSpawn.model", async () => {
  const { session, wire } = await spawnedSession();
  wire.incomingRpc(153, SetPlayerSkinCodec.encode!({ PlayerID: 7, Skin: 200, CustomSkin: 0, isDL: false }).toBytes());
  assert.equal(session.selfSkin(), 200);
  assert.equal(session.classSpawn?.model, 200);
  assert.equal(session.playerBoard().find((row) => row.id === 7)?.skin, 200);
  // A class response re-skins from the class: selfSkin resets.
  wire.incomingRpc(128, classResponse(46));
  assert.equal(session.selfSkin(), undefined);
  assert.equal(session.classSpawn?.model, 46);
  session.stop();
});

test("M5-10: our own echoed chat line (RPC 101 with our id) renders with our name and colour", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const lines: Array<{ color: number; text: string }> = [];
  session.onChat((message) => lines.push(message));
  session.start();
  wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
  wire.incomingRpc(72, SetPlayerColorCodec.encode!({ PlayerID: 7, Col: { r: 255, g: 0, b: 0, a: 255 } }).toBytes());
  wire.incomingRpc(101, PlayerChatMessageCodec.encode!({ PlayerID: 7, message: "hi all" }).toBytes());
  assert.deepEqual(lines, [{ color: colourToRGBA({ r: 255, g: 0, b: 0, a: 255 }), text: "webclient: hi all" }]);
  session.stop();
});

test("M5-10: the UI/world buses relay 73/16/camera/55/59/86/87/41/42 verbatim; cameraOf tracks and 162 resets", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const seen: string[] = [];
  session.onGameText((event) => seen.push(`gt:${event.Style}:${event.Time}:${event.Text}`));
  session.onSound((event) => seen.push(`snd:${event.SoundID}:${event.Position.x}`));
  const cameras: CameraEvent[] = [];
  session.onCamera((event) => cameras.push(event));
  session.onDeathMessage((event) => seen.push(`dm:${event.HasKiller}:${event.KillerID}:${event.PlayerID}:${event.reason}`));
  session.onChatBubble((event) => seen.push(`bub:${event.PlayerID}:${event.Text}:${event.ExpireTime}`));
  session.onAnimation((event) => seen.push(event.type === "apply" ? `anim:${event.data.PlayerID}:${event.data.Anim.lib}:${event.data.Anim.name}` : `animclear:${event.playerId}`));
  session.onAudioStream((event) => seen.push(event.type === "play" ? `stream:${event.data.URL}:${event.data.Usepos}` : "streamoff"));

  wire.incomingRpc(73, SendGameTextCodec.encode!({ Style: 3, Time: 3000, Text: "~r~RPC~w~ PROOF" }).toBytes());
  wire.incomingRpc(16, PlayerPlaySoundCodec.encode!({ SoundID: 1057, Position: { x: 0, y: 0, z: 0 } }).toBytes());
  wire.incomingRpc(157, SetPlayerCameraPositionCodec.encode!({ Pos: { x: 1, y: 2, z: 3 } }).toBytes());
  wire.incomingRpc(158, SetPlayerCameraLookAtCodec.encode!({ Pos: { x: 4, y: 5, z: 6 }, CutType: 2 }).toBytes());
  wire.incomingRpc(82, InterpolateCameraCodec.encode!({ PosSet: true, From: { x: 1, y: 1, z: 1 }, To: { x: 2, y: 2, z: 2 }, Time: 2000, Cut: 1 }).toBytes());
  wire.incomingRpc(82, InterpolateCameraCodec.encode!({ PosSet: false, From: { x: 3, y: 3, z: 3 }, To: { x: 4, y: 4, z: 4 }, Time: 2000, Cut: 1 }).toBytes());
  wire.incomingRpc(81, AttachCameraToObjectCodec.encode!({ ObjectID: 12 }).toBytes());
  const tracked = session.cameraOf();
  assert.deepEqual(tracked.position, { Pos: { x: 1, y: 2, z: 3 } });
  assert.deepEqual(tracked.lookAt, { Pos: { x: 4, y: 5, z: 6 }, CutType: 2 });
  assert.equal(tracked.interpolatePosition?.To.x, 2);
  assert.equal(tracked.interpolateLookAt?.To.x, 4);
  assert.equal(tracked.attachedObject, 12);
  wire.incomingRpc(162, new Uint8Array(0));
  assert.deepEqual(session.cameraOf(), { position: null, lookAt: null, interpolatePosition: null, interpolateLookAt: null, attachedObject: null });
  assert.deepEqual(cameras.map((event) => event.type), ["position", "lookAt", "interpolate", "interpolate", "attachToObject", "behindPlayer"]);

  wire.incomingRpc(55, SendDeathMessageCodec.encode!({ HasKiller: false, KillerID: 0, PlayerID: 3, reason: 24 }).toBytes());
  wire.incomingRpc(59, SetPlayerChatBubbleCodec.encode!({ PlayerID: 3, Col: { r: 255, g: 255, b: 0, a: 255 }, DrawDistance: 50, ExpireTime: 5000, Text: "hello" }).toBytes());
  wire.incomingRpc(86, ApplyPlayerAnimationCodec.encode!({ PlayerID: 7, Anim: { lib: "DANCING", name: "DAN_Down_A", delta: 4.1, loop: true, lockX: false, lockY: false, freeze: false, time: 0 } }).toBytes());
  wire.incomingRpc(87, ClearPlayerTasksCodec.encode!({ PlayerID: 7 }).toBytes());
  wire.incomingRpc(41, PlayAudioStreamForPlayerCodec.encode!({ URL: "http://x/y.ogg", Position: { x: 0, y: 0, z: 0 }, Distance: 50, Usepos: false }).toBytes());
  wire.incomingRpc(42, new Uint8Array(0));
  assert.deepEqual(seen, [
    "gt:3:3000:~r~RPC~w~ PROOF",
    "snd:1057:0",
    "dm:false:65535:3:24",
    "bub:3:hello:5000",
    "anim:7:DANCING:DAN_Down_A",
    "animclear:7",
    "stream:http://x/y.ogg:false",
    "streamoff",
  ]);
  session.stop();
});

test("M5-10: environment RPCs 48/17/30/111 fire onWorldState + accessors; repeats are no-ops", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const states: WorldStateEvent[] = [];
  session.onWorldState((state) => states.push(state));
  assert.deepEqual(session.worldBounds(), { x: 20000, y: -20000, z: 20000, w: -20000 });
  wire.incomingRpc(48, SetPlayerVirtualWorldCodec.encode!({ worldId: 5 }).toBytes());
  wire.incomingRpc(17, SetWorldBoundsCodec.encode!({ coords: { x: 500, y: -500, z: 600, w: -600 } }).toBytes());
  wire.incomingRpc(30, TogglePlayerClockCodec.encode!({ Toggle: true }).toBytes());
  wire.incomingRpc(111, ToggleWidescreenCodec.encode!({ enable: true }).toBytes());
  wire.incomingRpc(48, SetPlayerVirtualWorldCodec.encode!({ worldId: 5 }).toBytes());
  wire.incomingRpc(30, TogglePlayerClockCodec.encode!({ Toggle: true }).toBytes());
  assert.deepEqual(states, [
    { kind: "virtualWorld", worldId: 5 },
    { kind: "worldBounds", bounds: { x: 500, y: -500, z: 600, w: -600 } },
    { kind: "clock", shown: true },
    { kind: "widescreen", enabled: true },
  ]);
  assert.equal(session.virtualWorld(), 5);
  assert.deepEqual(session.worldBounds(), { x: 500, y: -500, z: 600, w: -600 });
  assert.equal(session.clockShown(), true);
  assert.equal(session.widescreen(), true);
  session.stop();
});

test("M5-10: RPC 32 streamIn relays verbatim (+ skin/team bookkeeping); RPC 163 streamOut (hand-decoded u16)", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const updates: RemoteUpdate[] = [];
  session.onRemoteUpdate((update) => updates.push(update));
  joinPlayer(wire, 3, "bob");
  const streamIn = {
    PlayerID: 3, Team: 2, Skin: 101, Pos: { x: 10, y: 20, z: 30 }, Angle: 270,
    Col: { r: 255, g: 0, b: 0, a: 255 }, FightingStyle: 4, SkillLevel: new Array(11).fill(999), isDL: false,
  };
  wire.incomingRpc(32, PlayerStreamInCodec.encode!(streamIn).toBytes());
  assert.equal(updates.length, 1);
  assert.equal(updates[0]!.type, "streamIn");
  if (updates[0]!.type === "streamIn") {
    assert.equal(updates[0]!.data.Skin, 101);
    assert.equal(updates[0]!.data.Angle, 270, "degrees, verbatim");
    assert.deepEqual(updates[0]!.data.Pos, { x: 10, y: 20, z: 30 });
    assert.equal(updates[0]!.data.Team, 2);
  }
  assert.equal(session.players.get(3)?.skin, 101);
  assert.equal(session.players.get(3)?.team, 2);
  wire.incomingRpc(163, PlayerStreamOutCodec.encode!({ PlayerID: 3 }).toBytes());
  assert.deepEqual(updates[1], { type: "streamOut", playerId: 3 });
  assert.ok(session.players.has(3), "still connected — only the entity goes");
  session.stop();
});

// Stream-in also seeds the player pool when a server omits a peer's join RPC.
test("O2: RPC 32 on an unknown id CREATES the board entry (skin/team/colour; placeholder name)", async () => {
  const { session, wire } = await spawnedSession();
  const boardUpdates: number[] = [];
  session.onBoardUpdate(() => boardUpdates.push(session.playerBoard().length));
  const streamIn = {
    PlayerID: 3, Team: 2, Skin: 101, Pos: { x: 10, y: 20, z: 30 }, Angle: 270,
    Col: { r: 255, g: 0, b: 0, a: 255 }, FightingStyle: 4, SkillLevel: new Array(11).fill(999), isDL: false,
  };
  wire.incomingRpc(32, PlayerStreamInCodec.encode!(streamIn).toBytes());
  const created = session.players.get(3);
  assert.ok(created, "stream-in created the pool entry");
  assert.equal(created!.id, 3);
  assert.equal(created!.isNpc, false);
  assert.equal(created!.name, "player 3"); // placeholder until a real PlayerJoin upgrades it
  assert.equal(created!.color, colourToRGBA(colour(255, 0, 0)));
  assert.equal(created!.skin, 101);
  assert.equal(created!.team, 2);
  const board = session.playerBoard();
  assert.deepEqual(board.map((row) => row.id), [3, 7]); // renderable pool incl. our own row
  assert.ok(boardUpdates.at(-1) === 2, "the upsert fired a board update");
  session.stop();
});

test("O2: repeated 155 replies with no PlayerJoin keep the pool renderable (score/ping patch, skin/team intact)", async () => {
  const { session, wire } = await spawnedSession();
  const streamIn = {
    PlayerID: 3, Team: 2, Skin: 101, Pos: { x: 10, y: 20, z: 30 }, Angle: 270,
    Col: { r: 255, g: 0, b: 0, a: 255 }, FightingStyle: 4, SkillLevel: new Array(11).fill(999), isDL: false,
  };
  wire.incomingRpc(32, PlayerStreamInCodec.encode!(streamIn).toBytes());
  for (let i = 0; i < 3; i++) {
    wire.incomingRpc(
      155,
      SendPlayerScoresAndPingsCodec.encode!({
        Players: [
          { id: 3, score: 5 + i, ping: 42 + i },
          { id: 7, score: 9, ping: 13 },
        ],
      }).toBytes(),
    );
  }
  const row = session.playerBoard().find((entry) => entry.id === 3);
  assert.ok(row, "still pooled after repeated 155 replies");
  assert.equal(row!.score, 7); // last reply won
  assert.equal(row!.ping, 44);
  assert.equal(row!.skin, 101, "the streamed skin survived the score patches");
  assert.equal(row!.team, 2);
  session.stop();
});

test("O2: an existing PlayerJoin entry is PATCHED by RPC 32, never renamed (join path untouched)", async () => {
  const { session, wire } = await spawnedSession();
  joinPlayer(wire, 3, "bob"); // RPC 137 — the pre-existing create path
  const streamIn = {
    PlayerID: 3, Team: 5, Skin: 102, Pos: { x: 1, y: 2, z: 3 }, Angle: 90,
    Col: { r: 0, g: 255, b: 0, a: 255 }, FightingStyle: 4, SkillLevel: new Array(11).fill(0), isDL: false,
  };
  wire.incomingRpc(32, PlayerStreamInCodec.encode!(streamIn).toBytes());
  const player = session.players.get(3);
  assert.equal(player!.name, "bob", "the joined name is never clobbered by the placeholder");
  assert.equal(player!.color, colourToRGBA(colour(1, 2, 3))); // join colour stays authoritative
  assert.equal(player!.skin, 102);
  assert.equal(player!.team, 5);
  session.stop();
});

test("O2: malformed PlayerJoin is logged without replacing a streamed player", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const streamIn = {
    PlayerID: 3, Team: 2, Skin: 101, Pos: { x: 10, y: 20, z: 30 }, Angle: 270,
    Col: colour(255, 0, 0), FightingStyle: 4, SkillLevel: new Array(11).fill(999), isDL: false,
  };
  wire.incomingRpc(32, PlayerStreamInCodec.encode!(streamIn).toBytes());
  const player = session.players.get(3);
  wire.incomingRpc(137, new Uint8Array([3, 0]));
  assert.equal(session.players.get(3), player);
  assert.ok(session.log.some((line) => line.includes("PlayerJoin decode FAILED (2 bytes)")));
  session.stop();
});

test("O2: a late PlayerJoin upgrades the placeholder and preserves stream metadata and scores", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const streamIn = {
    PlayerID: 3, Team: 2, Skin: 101, Pos: { x: 10, y: 20, z: 30 }, Angle: 270,
    Col: colour(255, 0, 0), FightingStyle: 4, SkillLevel: new Array(11).fill(999), isDL: false,
  };
  wire.incomingRpc(32, PlayerStreamInCodec.encode!(streamIn).toBytes());
  wire.incomingRpc(155, SendPlayerScoresAndPingsCodec.encode!({ Players: [{ id: 3, score: 12, ping: 34 }] }).toBytes());
  wire.incomingRpc(137, PlayerJoinCodec.encode!({ PlayerID: 3, Col: colour(1, 2, 3), IsNPC: 1, Name: "bob" }).toBytes());
  assert.deepEqual(session.players.get(3), {
    id: 3, isNpc: true, name: "bob", color: colourToRGBA(colour(1, 2, 3)),
    skin: 101, team: 2, score: 12, ping: 34,
  });
  session.stop();
});

test("M5-10: packet 204 weapon slots — sent on change, decodes through the server-side codec, <= 1 Hz, spawned only", async () => {
  const idleWire = new MockWire();
  const idle = new SampSession(idleWire, { name: "x", token: 1 });
  idle.setWeaponSlots({ targetPlayer: NO_TARGET, targetActor: NO_TARGET, slots: [{ slot: 2, id: 24, ammo: 50 }] });
  assert.equal(idleWire.sentPackets.filter(([id]) => id === 204).length, 0, "nothing before spawn");
  idle.stop();

  const { session, wire } = await spawnedSession();
  const sent = (): Uint8Array[] => wire.sentPackets.filter(([id]) => id === 204).map(([, body]) => body);
  const slots = { targetPlayer: 3, targetActor: NO_TARGET, slots: [{ slot: 2, id: 24, ammo: 50 }, { slot: 0, id: 0, ammo: 0 }] };
  session.setWeaponSlots(slots);
  assert.equal(sent().length, 1, "first change goes out at once");
  assert.deepEqual(PlayerWeaponsUpdateCodec.decode!(new BitStream(sent()[0]!)), {
    TargetPlayer: 3,
    TargetActor: 0xffff,
    WeaponData: [{ slot: 2, id: 24, ammo: 50 }, { slot: 0, id: 0, ammo: 0 }],
  });
  session.setWeaponSlots(slots);
  session.setWeaponSlots({ ...slots, slots: [...slots.slots] });
  assert.equal(sent().length, 1, "identical set: no resend");
  session.setWeaponSlots({ ...slots, targetPlayer: NO_TARGET });
  assert.equal(sent().length, 1, "inside the 1 s window: deferred");
  await tick(1100);
  assert.equal(sent().length, 2, "the deferred latest state went out after the window");
  assert.equal(PlayerWeaponsUpdateCodec.decode!(new BitStream(sent()[1]!))?.TargetPlayer, 0xffff);
  // Out-of-range slots are dropped (the server would reject the whole packet).
  const filtered = encodeWeaponsUpdate({ targetPlayer: NO_TARGET, targetActor: NO_TARGET, slots: [{ slot: 13, id: 1, ammo: 1 }, { slot: 1, id: 22, ammo: 9 }] });
  assert.deepEqual(PlayerWeaponsUpdateCodec.decode!(new BitStream(filtered))?.WeaponData, [{ slot: 1, id: 22, ammo: 9 }]);
  session.stop();
});

test("weapon slot sync refreshes an unchanged unreliable update without flooding", async (t) => {
  const { session, wire } = await spawnedSession();
  const update = { targetPlayer: NO_TARGET, targetActor: NO_TARGET, slots: [{ slot: 2, id: 22, ammo: 200 }] };
  const now = Date.now();
  let clock = now;
  t.mock.method(Date, "now", () => clock);
  const sent = (): Uint8Array[] => wire.sentPackets.filter(([id]) => id === 204).map(([, body]) => body);
  try {
    session.setWeaponSlots(update);
    assert.equal(sent().length, 1);
    clock += 4999;
    session.setWeaponSlots(update);
    assert.equal(sent().length, 1, "unchanged frame updates do not flood");
    clock += 1;
    session.setWeaponSlots(update);
    assert.equal(sent().length, 2, "lost or temporarily ignored update can recover");
    assert.deepEqual(sent()[1], sent()[0]);
  } finally {
    session.stop();
  }
});

test("a forced new life resends identical slots and discards pending old-life ammo", async () => {
  const { session, wire } = await spawnedSession();
  const update = { targetPlayer: NO_TARGET, targetActor: NO_TARGET, slots: [{ slot: 2, id: 22, ammo: 200 }] };
  const sent = (): Uint8Array[] => wire.sentPackets.filter(([id]) => id === 204).map(([, body]) => body);
  try {
    session.setWeaponSlots(update);
    session.setWeaponSlots({ ...update, slots: [{ slot: 2, id: 22, ammo: 199 }] });
    assert.equal(sent().length, 1, "old-life ammo change is pending");
    wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 2 }).toBytes());
    session.setWeaponSlots(update);
    assert.equal(sent().length, 2, "same inventory is acknowledged immediately on the new life");
    assert.deepEqual(PlayerWeaponsUpdateCodec.decode!(new BitStream(sent()[1]!))?.WeaponData, update.slots);
    await tick(1100);
    assert.equal(sent().length, 2, "the old-life pending packet was cancelled");
  } finally {
    session.stop();
  }
});

test("M5-10: a denied spawn (RPC 129 Allow 0) retries in auto mode and re-arms the panel in manual mode", async () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42, spawnRetryMs: 40 });
  session.start();
  wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
  wire.incomingRpc(128, classResponse(7));
  assert.equal(session.state, "spawnRequested");
  wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 0 }).toBytes());
  assert.equal(session.state, "classSelection", "back to the class screen like vanilla");
  const classRequests = wire.sentRpcs.filter(([id]) => id === 128).length;
  await tick(60);
  assert.equal(wire.sentRpcs.filter(([id]) => id === 128).length, classRequests + 1, "auto retry re-requests the class");
  wire.incomingRpc(128, classResponse(7));
  assert.equal(session.state, "spawnRequested", "…and spawns again on the response");
  wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
  assert.equal(session.state, "spawned");
  session.stop();

  const manualWire = new MockWire();
  const manual = new SampSession(manualWire, { name: "webclient", token: 42, classSelection: true, spawnRetryMs: 40 });
  const infos: ClassInfo[] = [];
  manual.onClassInfo((info) => infos.push(info));
  manual.start();
  manualWire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
  manualWire.incomingRpc(128, classResponse(7));
  manual.requestSpawn();
  manualWire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 0 }).toBytes());
  assert.equal(manual.state, "classSelection");
  assert.equal(manual.isSelectingClass(), true);
  assert.equal(infos.length, 2, "the current class is re-emitted so the panel refreshes");
  const before = manualWire.sentRpcs.length;
  await tick(60);
  assert.equal(manualWire.sentRpcs.length, before, "manual mode never retries by itself");
  manual.requestSpawn();
  assert.equal(manual.state, "spawnRequested", "the panel's ENTER retries");
  manual.stop();
});

test("M5-10: per-frame setUnoccupiedVehicleState / setAimState pushes do not starve their loops", async () => {
  const { session, wire } = await spawnedSession();
  const unoccupied: LocalUnoccupiedVehicleState = {
    vehicleId: 9, position: { x: 1, y: 2, z: 3 }, velocity: { x: 1, y: 0, z: 0 },
  };
  session.setAimState({ camMode: 4, camFront: { x: 0, y: 1, z: 0 }, camPos: { x: 0, y: 0, z: 2 }, aimZ: 1, zoomWeaponState: 0x41, aspectRatio: 178 });
  for (let i = 0; i < 100; i++) {
    unoccupied.position.x += 0.1;
    session.setUnoccupiedVehicleState({ ...unoccupied, position: { ...unoccupied.position } });
    session.setAimState({ camMode: 4, camFront: { x: 0, y: 1, z: 0 }, camPos: { x: i, y: 0, z: 2 }, aimZ: 1, zoomWeaponState: 0x41, aspectRatio: 178 });
    await tick(1);
  }
  const relays = wire.sentPackets.filter(([id]) => id === 209);
  assert.ok(relays.length >= 2, `209s at the rate despite per-frame pushes (got ${relays.length})`);
  assert.ok(wire.sentPackets.filter(([id]) => id === 203).length >= 2, "203s at WeaponRate despite per-frame pushes");
  assert.ok(UnoccupiedRelayCodec.decode !== undefined);
  session.stop();
});

test("M5-10: the session log is ring-buffered and the death-drop list is capped", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  for (let i = 0; i < 700; i++) session.log.push(`line ${i}`);
  assert.equal(session.log.length, 500);
  assert.equal(session.log[0], "line 200");

  session.start();
  wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit(100)).toBytes());
  for (let id = 10; id < 50; id++) {
    joinPlayer(wire, id, `p${id}`);
    wire.incomingPacket(207, PlayerFootSyncCodec.encode!({
      PlayerID: id, LeftRight: 0, UpDown: 0, Keys: 0, WeaponAdditionalKey: 0, SpecialAction: 0,
      Position: { x: id, y: 0, z: 0 }, Rotation: { x: 0, y: 0, z: 0, w: 1 }, HealthArmour: { x: 100, y: 0 },
      Velocity: { x: 0, y: 0, z: 0 }, AnimationID: 0, AnimationFlags: 0,
      SurfingData: { type: 0, id: 0, offset: { x: 0, y: 0, z: 0 } },
    }).toBytes().subarray(1));
    wire.incomingRpc(166, PlayerDeathCodec.encode!({ PlayerID: id }).toBytes());
  }
  assert.equal(session.deathDropsOf().size, 32, "oldest drops are evicted past the cap");
  session.stop();
});

// ---------------------------------------------------------------------------
// Quaternion boundary rule: the session API speaks STANDARD (renderer)
// quaternions both ways; the wire carries the GTA form (conjugate). The
// conversion lives at the emit/send points only (toWireQuat / fromWireQuat /
// fromWireBasis); the mp-sync parsers stay verbatim.
// ---------------------------------------------------------------------------
import { fromWireBasis, fromWireQuat } from "./samp-session.js";

type Q = { x: number; y: number; z: number; w: number };
type V3 = { x: number; y: number; z: number };

/** Max component error between two quaternions (same-sign representatives). */
function quatError(a: Q, b: Q): number {
  const sign = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w < 0 ? -1 : 1;
  return Math.max(Math.abs(a.x - sign * b.x), Math.abs(a.y - sign * b.y), Math.abs(a.z - sign * b.z), Math.abs(a.w - sign * b.w));
}

/** A general (yaw + a little roll) unit quaternion with w > 0. */
function generalQuat(): Q {
  const yaw = quatFromZAngle(50);
  const raw = { x: 0.12, y: -0.08, z: yaw.z, w: yaw.w };
  const len = Math.hypot(raw.x, raw.y, raw.z, raw.w);
  return { x: raw.x / len, y: raw.y / len, z: raw.z / len, w: raw.w / len };
}

const cross = (a: V3, b: V3): V3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

/**
 * The renderer's reconstruction of a relayed 209 basis: `quat(transpose(
 * mat3(roll, rotation, roll x rotation)))` = the quaternion of the matrix whose
 * ROWS are roll / rotation / cross (glm's mat3 ctor takes columns; the transpose
 * makes them rows). Trace-positive branch is enough for the w > 0 fixtures.
 */
function rendererReconstruct(roll: V3, rotation: V3): Q {
  const r2 = cross(roll, rotation);
  const trace = roll.x + rotation.y + r2.z;
  assert.ok(trace > 0, "fixture keeps w > 0");
  const s = Math.sqrt(trace + 1) * 2;
  return { w: s / 4, x: (r2.y - rotation.z) / s, y: (roll.z - r2.x) / s, z: (rotation.x - roll.y) / s };
}

test("quaternion rule: toWireQuat / fromWireQuat are the conjugate and invert each other", () => {
  const q = generalQuat();
  assert.deepEqual(toWireQuat(q), { x: -q.x, y: -q.y, z: -q.z, w: q.w });
  assert.deepEqual(fromWireQuat(toWireQuat(q)), q);
  assert.deepEqual(toWireQuat(fromWireQuat(q)), q);
  assert.deepEqual(toWireQuat({ x: 0, y: 0, z: 0, w: 1 }), { x: -0, y: -0, z: -0, w: 1 });
});

test("quaternion rule: fromWireBasis makes the renderer's unchanged 209 reconstruction yield the STANDARD quaternion", () => {
  const q = generalQuat();
  const body = new BitStream(encodeUnoccupiedSync({ vehicleId: 9, position: { x: 1, y: 2, z: 3 }, velocity: { x: 0, y: 0, z: 0 }, rotation: q }));
  body.readU16();
  body.readU8();
  const wireRoll = body.readVec3()!;
  const wireRotation = body.readVec3()!;
  // What the server (and a renderer applying the rows verbatim) reconstructs: the GTA form.
  assert.ok(quatError(rendererReconstruct(wireRoll, wireRotation), toWireQuat(q)) < 1e-5, "the wire rows carry the conjugate");
  // Through fromWireBasis the same reconstruction gives the standard form back.
  const basis = fromWireBasis(wireRoll, wireRotation);
  assert.ok(quatError(rendererReconstruct(basis.roll, basis.rotation), q) < 1e-5, "fromWireBasis -> standard quaternion");
  // The converted rows are still an orthonormal pair (the renderer's cross stays valid).
  const dot = basis.roll.x * basis.rotation.x + basis.roll.y * basis.rotation.y + basis.roll.z * basis.rotation.z;
  assert.ok(Math.abs(dot) < 1e-6 && Math.abs(Math.hypot(basis.roll.x, basis.roll.y, basis.roll.z) - 1) < 1e-6);
});

test("quaternion rule: A's pushed standard quaternion decodes as the wire conjugate and comes back standard on B (207/200/210/209)", async () => {
  const q = generalQuat();
  const { session: a, wire: aWire } = await spawnedSession();
  const bWire = new MockWire();
  const b = new SampSession(bWire, { name: "b", token: 1 });
  const bUpdates: RemoteUpdate[] = [];
  b.onRemoteUpdate((update) => bUpdates.push(update));
  const relayOf = (encoded: Uint8Array): Uint8Array => encoded.subarray(1);

  // 207: A -> wire (frozen decode = raw GTA quat) -> relay form -> B (compressed normquat on the relay: 1/65535 steps).
  a.setLocalState({ position: { x: 1, y: 2, z: 3 }, rotation: q, health: 100 });
  await tick();
  const foot = PlayerFootSyncCodec.decode!(new BitStream(aWire.sentPackets.filter(([id]) => id === 207).at(-1)![1]))!;
  assert.ok(quatError(foot.Rotation, toWireQuat(q)) < 1e-6, "207 carries toWireQuat(q)");
  bWire.incomingPacket(207, relayOf(PlayerFootSyncCodec.encode!({
    PlayerID: 9, LeftRight: 0, UpDown: 0, Keys: 0, WeaponAdditionalKey: 0, SpecialAction: 0,
    Position: { x: 1, y: 2, z: 3 }, Rotation: foot.Rotation, HealthArmour: { x: 100, y: 0 },
    Velocity: { x: 0, y: 0, z: 0 }, AnimationID: 0, AnimationFlags: 0,
    SurfingData: { type: 0, id: 0, offset: { x: 0, y: 0, z: 0 } },
  }).toBytes()));
  const bFoot = bUpdates.at(-1);
  assert.ok(bFoot?.type === "foot" && quatError(bFoot.data.Rotation, q) < 1e-4, "B's foot update carries A's standard quaternion");

  // 200: the driven vehicle sync.
  a.setVehicleState({ vehicleId: 5, position: { x: 1, y: 2, z: 3 }, rotation: q });
  await tick();
  const car = PlayerVehicleSyncCodec.decode!(new BitStream(aWire.sentPackets.filter(([id]) => id === 200).at(-1)![1]))!;
  assert.ok(quatError(car.Rotation, toWireQuat(q)) < 1e-6, "200 carries toWireQuat(q)");
  bWire.incomingPacket(200, relayOf(PlayerVehicleSyncCodec.encode!({
    PlayerID: 9, VehicleID: 5, LeftRight: 0, UpDown: 0, Keys: 0, Rotation: car.Rotation,
    Position: { x: 1, y: 2, z: 3 }, Velocity: { x: 0, y: 0, z: 0 }, Health: 1000,
    PlayerHealthArmour: { x: 100, y: 0 }, AdditionalKeyWeapon: 0, Siren: 0, LandingGear: 0,
    TrailerID: 0, HasTrailer: false, HydraThrustAngle: 0,
  }).toBytes()));
  const bCar = bUpdates.at(-1);
  assert.ok(bCar?.type === "vehicle" && quatError(bCar.data.Rotation, q) < 1e-4, "B's vehicle update carries A's standard quaternion");

  // 210: the trailer stream rides with the 200 (raw quat on both legs).
  a.setTrailerState({ vehicleId: 6, position: { x: 4, y: 5, z: 6 }, rotation: q });
  await tick();
  const trailerBody = new BitStream(aWire.sentPackets.filter(([id]) => id === 210).at(-1)![1]);
  trailerBody.readU16();
  trailerBody.readVec3();
  const trailerQuat = trailerBody.readGTAQuat()!;
  assert.ok(quatError(trailerQuat, toWireQuat(q)) < 1e-6, "210 carries toWireQuat(q)");
  bWire.incomingPacket(210, relayOf(PlayerTrailerSyncCodec.encode!({
    PlayerID: 9, VehicleID: 6, Position: { x: 4, y: 5, z: 6 }, Quat: trailerQuat,
    Velocity: { x: 0, y: 0, z: 0 }, TurnVelocity: { x: 0, y: 0, z: 0 },
  } as never).toBytes()));
  const bTrailer = bUpdates.at(-1);
  assert.ok(bTrailer?.type === "trailer" && quatError(bTrailer.data.Quat, q) < 1e-6, "B's trailer update carries A's standard quaternion");

  // 209: the unoccupied basis rows come back as the standard-form rows.
  a.setVehicleState(null);
  a.setTrailerState(null);
  a.setUnoccupiedVehicleState({ vehicleId: 7, position: { x: 1, y: 2, z: 3 }, velocity: { x: 1, y: 0, z: 0 }, rotation: q });
  await tick();
  const unoccupiedBody = new BitStream(aWire.sentPackets.filter(([id]) => id === 209).at(-1)![1]);
  unoccupiedBody.readU16();
  unoccupiedBody.readU8();
  const wireRoll = unoccupiedBody.readVec3()!;
  const wireRotation = unoccupiedBody.readVec3()!;
  bWire.incomingPacket(209, relayOf(PlayerUnoccupiedSyncCodec.encode!({
    PlayerID: 9, VehicleID: 7, SeatID: 0, Roll: wireRoll, Rotation: wireRotation,
    Position: { x: 1, y: 2, z: 3 }, Velocity: { x: 1, y: 0, z: 0 }, AngularVelocity: { x: 0, y: 0, z: 0 }, Health: 1000,
  } as never).toBytes()));
  const bUnoccupied = bUpdates.at(-1);
  assert.ok(bUnoccupied?.type === "unoccupied");
  if (bUnoccupied?.type === "unoccupied") {
    assert.ok(quatError(rendererReconstruct(bUnoccupied.data.Roll, bUnoccupied.data.Rotation), q) < 1e-5, "B's 209 rows reconstruct A's standard quaternion");
  }
  a.stop();
  b.stop();
});

// ---------------------------------------------------------------------------
// M5-10 (session half B): outgoing passenger sync 211, onVehicleEvent + pool
// patching, onActor, world additions (79/43/84/75/113), enter/exit broadcasts,
// vehicle-id reconciliation (165/71), RPC 130 denial reason, RPC 136 report.
// ---------------------------------------------------------------------------
import {
  ApplyActorAnimationForPlayerCodec,
  AttachObjectToPlayerCodec,
  ClearActorAnimationsForPlayerCodec,
  CreateExplosionCodec,
  EnterVehicleCodec,
  ExitVehicleCodec,
  HideActorForPlayerCodec,
  LinkVehicleToInteriorCodec,
  ObjectMaterialType,
  PlayerQuitCodec,
  RemoveBuildingForPlayerCodec,
  RemoveVehicleComponentCodec,
  SetActorFacingAngleForPlayerCodec,
  SetActorHealthForPlayerCodec,
  SetActorPosForPlayerCodec,
  SetPlayerAttachedObjectCodec,
  SetPlayerObjectMaterialCodec,
  SetVehicleDamageStatusCodec,
  SetVehicleHealthCodec,
  SetVehicleParamsCodec,
  SetVehiclePlateCodec,
  SetVehiclePositionCodec,
  SetVehicleVelocityCodec,
  SetVehicleZAngleCodec,
  ShowActorForPlayerCodec,
  type VehicleParams,
} from "../netcode/index.js";
import { passengerDriveBy, passengerSeatId } from "../mp-sync/incoming-passenger.js";
import {
  type ActorEvent,
  denialReasonName,
  encodePassengerSync,
  type LocalPassengerState,
  packPassengerUnion,
  type VehicleEvent,
  type WorldEvent,
} from "./samp-session.js";

const count = (wire: MockWire, id: number): number => wire.sentPackets.filter(([packetId]) => packetId === id).length;

function vehicleParams(overrides: Partial<VehicleParams> = {}): VehicleParams {
  return {
    engine: -1, lights: -1, alarm: -1, doors: -1, bonnet: -1, boot: -1, objective: -1, siren: -1,
    doorDriver: -1, doorPassenger: -1, doorBackLeft: -1, doorBackRight: -1,
    windowDriver: -1, windowPassenger: -1, windowBackLeft: -1, windowBackRight: -1,
    ...overrides,
  };
}

test("M5-10b: encodePassengerSync writes the client->server 211 form (frozen server-side decode) with the packed seat union", () => {
  const state: LocalPassengerState = {
    vehicleId: 495, seat: 2, driveBy: true, cuffed: false, weapon: 24, additionalKey: 3,
    health: 87.9, armour: 12.2, leftRight: 0x0080, upDown: 0xff80, keys: 4, position: { x: 1.5, y: -2.5, z: 3.25 },
  };
  const body = encodePassengerSync(state);
  assert.equal(body.length, 2 + 2 + 2 + 6 + 12, "u16 id, u16 union, u8+u8 vitals, 3 x u16, vec3");
  const decoded = PlayerPassengerSyncCodec.decode!(new BitStream(body))!;
  assert.ok(decoded);
  assert.equal(decoded.VehicleID, 495);
  assert.deepEqual(decoded.HealthArmour, { x: 87, y: 12 }, "two RAW bytes (truncated), not the nibble pair");
  assert.equal(decoded.LeftRight, 0x0080);
  assert.equal(decoded.UpDown, 0xff80);
  assert.equal(decoded.Keys, 4);
  assert.deepEqual(decoded.Position, { x: 1.5, y: -2.5, z: 3.25 });
  // The union: bits 0-5 seat, 6 driveBy, 7 cuffed, 8-13 weapon, 14-15 additional key —
  // the exact inverse of the M4.3 relay parser's accessors.
  const union = decoded.DriveBySeatAdditionalKeyWeapon;
  assert.equal(union, packPassengerUnion(state));
  assert.equal(passengerSeatId({ DriveBySeatAdditionalKeyWeapon: union }), 2);
  assert.equal(passengerDriveBy({ DriveBySeatAdditionalKeyWeapon: union }), true);
  assert.equal((union >> 8) & 0x3f, 24, "weapon bits 8-13");
  assert.equal(union >> 14, 3, "additional key bits 14-15");
  assert.equal(packPassengerUnion({ seat: 1 }), 1, "defaults: seat only");
  assert.equal(packPassengerUnion({ seat: 1, cuffed: true }), 0x81);
  assert.equal(packPassengerUnion({ seat: 0x7f, weapon: 0xff, additionalKey: 9 }), 0x3f | (0x3f << 8) | (1 << 14), "fields are masked to their widths");
  // Defaults: hp 100 / armour 0 / zero keys.
  const bare = PlayerPassengerSyncCodec.decode!(new BitStream(encodePassengerSync({ vehicleId: 1, seat: 1, position: { x: 0, y: 0, z: 0 } })))!;
  assert.deepEqual(bare.HealthArmour, { x: 100, y: 0 });
  assert.equal(bare.Keys, 0);
});

test("M5-10b: setPassengerState replaces foot sync with packet 211 at the in-car cadence; per-frame pushes never restart the loop; null restores 207", async () => {
  const { session, wire } = await spawnedSession();
  await tick(90);
  const footBefore = count(wire, 207);
  assert.ok(footBefore >= 2, "foot sync flowing before seating");

  const seat: LocalPassengerState = { vehicleId: 495, seat: 1, position: { x: -286, y: 2170, z: 113 }, health: 100 };
  session.setPassengerState(seat);
  assert.deepEqual(session.passengerStateOf(), seat);
  const footAtSeat = count(wire, 207);
  // 100 per-frame pushes (4 ms apart): the 40 ms InCarRate timer must keep firing.
  for (let i = 0; i < 100; i++) {
    seat.position.x += 0.01;
    session.setPassengerState({ ...seat, position: { ...seat.position } });
    await tick(1);
  }
  const relays = count(wire, 211);
  assert.ok(relays >= 2, `211s at the in-car rate despite per-frame pushes (got ${relays})`);
  assert.equal(count(wire, 207), footAtSeat, "no foot sync while a passenger (it would flip the server's state to OnFoot)");
  assert.equal(count(wire, 200), 0, "no driver sync either");
  const last = PlayerPassengerSyncCodec.decode!(new BitStream(wire.sentPackets.filter(([id]) => id === 211).at(-1)![1]))!;
  assert.equal(last.VehicleID, 495);
  assert.equal(passengerSeatId(last), 1);
  assert.ok(last.Position.x > -286, "the tick reads the LATEST pushed state");
  assert.equal(wire.sentRpcs.filter(([id]) => id === 26).length, 0, "seating announces nothing by itself (RPC 26 is sendEnterVehicle's)");

  // A driverless car we simulate while riding (the driver left) rides IN ADDITION as 209.
  session.setUnoccupiedVehicleState({ vehicleId: 495, position: { x: 0, y: 0, z: 0 }, velocity: { x: 1, y: 0, z: 0 } });
  await tick(100);
  assert.ok(count(wire, 209) >= 2, "209 rides with the 211");
  assert.ok(count(wire, 211) > relays, "211 keeps flowing");
  session.setUnoccupiedVehicleState(null);

  session.setPassengerState(null);
  assert.equal(session.passengerStateOf(), null);
  const relaysAtLeave = count(wire, 211);
  await tick(90);
  assert.equal(count(wire, 211), relaysAtLeave, "no 211 after leaving the seat");
  assert.ok(count(wire, 207) > footAtSeat, "foot sync resumed");
  session.stop();
});

test("M5-10b: driving takes over from a passenger seat, and both drop a pending server teleport (RPC 12 must not ride the next 207)", async () => {
  const { session, wire } = await spawnedSession();
  const positions: Array<{ x: number; y: number; z: number }> = [];
  session.onWorldState((state) => {
    if (state.kind === "position") positions.push(state.position);
  });
  // The derby's PutPlayerInVehicle sends RPC 12 at the car: the renderer seats us straight away.
  wire.incomingRpc(12, SetPlayerPositionCodec.encode!({ Pos: { x: 500, y: 500, z: 10 } }).toBytes());
  assert.equal(positions.length, 1);
  session.setPassengerState({ vehicleId: 7, seat: 1, position: { x: 500, y: 500, z: 10 } });
  session.setVehicleState({ vehicleId: 7, position: { x: 500, y: 500, z: 10 } });
  assert.equal(session.passengerStateOf(), null, "driving replaced the seat");
  await tick(60);
  assert.ok(count(wire, 200) >= 1 && count(wire, 211) === 0, "only the driver stream flows");
  session.setVehicleState(null);
  session.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 100 }); // the game's own spot after exiting
  await tick(60);
  const foot = PlayerFootSyncCodec.decode!(new BitStream(wire.sentPackets.filter(([id]) => id === 207).at(-1)![1]))!;
  assert.deepEqual(foot.Position, { x: 1, y: 2, z: 3 }, "the stale teleport did not ride the 207 after exiting");

  // The same for a seat taken while a teleport is pending.
  wire.incomingRpc(12, SetPlayerPositionCodec.encode!({ Pos: { x: 600, y: 600, z: 10 } }).toBytes());
  session.setPassengerState({ vehicleId: 7, seat: 2, position: { x: 600, y: 600, z: 10 } });
  session.setPassengerState(null);
  await tick(60);
  const foot2 = PlayerFootSyncCodec.decode!(new BitStream(wire.sentPackets.filter(([id]) => id === 207).at(-1)![1]))!;
  assert.deepEqual(foot2.Position, { x: 1, y: 2, z: 3 });
  session.stop();
});

test("M5-10b: a wasted / respawning / spectating player rides nothing (the seat is dropped like the driver state)", async () => {
  const { session, wire } = await spawnedSession();
  session.setLocalState({ position: { x: 0, y: 0, z: 0 }, health: 100 });
  session.setPassengerState({ vehicleId: 7, seat: 1, position: { x: 0, y: 0, z: 0 } });
  session.setLocalState({ position: { x: 0, y: 0, z: 0 }, health: 0 }); // dies -> RPC 53, wasted
  assert.equal(session.state, "wasted");
  assert.equal(session.passengerStateOf(), null, "death clears the seat");
  session.setPassengerState({ vehicleId: 7, seat: 1, position: { x: 0, y: 0, z: 0 } });
  assert.equal(session.passengerStateOf(), null, "no seat while wasted");
  const before = count(wire, 211);
  await tick(60);
  assert.equal(count(wire, 211), before, "silent while wasted");
  session.stop();
});

test("M5-10b: onVehicleEvent relays 147/159/160/91/24/123/106/136/65/57 verbatim and patches the pool entry first", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: VehicleEvent[] = [];
  const seenInCallback: Array<number | undefined> = [];
  session.onVehicleEvent((event) => {
    events.push(event);
    if (event.type === "health") seenInCallback.push(session.vehicles.get(event.data.VehicleID)?.Health);
  });
  wire.incomingRpc(164, StreamInVehicleCodec.encode!({ ...streamInFixture(5, 495), Mods: [1010, 0, 1087, ...new Array(11).fill(0)] }).toBytes());

  wire.incomingRpc(147, SetVehicleHealthCodec.encode!({ VehicleID: 5, health: 300 }).toBytes());
  wire.incomingRpc(159, SetVehiclePositionCodec.encode!({ VehicleID: 5, position: { x: 10, y: 20, z: 30 } }).toBytes());
  wire.incomingRpc(160, SetVehicleZAngleCodec.encode!({ VehicleID: 5, angle: 123.5 }).toBytes());
  wire.incomingRpc(91, SetVehicleVelocityCodec.encode!({ Type: 1, Velocity: { x: 0.5, y: 0, z: 0.25 } }).toBytes());
  const params = vehicleParams({ engine: 1, lights: 1, doors: 0 });
  wire.incomingRpc(24, SetVehicleParamsCodec.encode!({ VehicleID: 5, params }).toBytes());
  wire.incomingRpc(123, SetVehiclePlateCodec.encode!({ VehicleID: 5, plate: "SAMPWEB" }).toBytes());
  wire.incomingRpc(106, SetVehicleDamageStatusCodec.encode!({ VehicleID: 5, PanelStatus: 0x11, DoorStatus: 0x22, LightStatus: 3, TyreStatus: 4 }).toBytes());
  const deathBody = new BitStream();
  deathBody.writeU16(5);
  wire.incomingRpc(136, deathBody.toBytes());
  wire.incomingRpc(65, LinkVehicleToInteriorCodec.encode!({ VehicleID: 5, InteriorID: 7 }).toBytes());
  wire.incomingRpc(57, RemoveVehicleComponentCodec.encode!({ VehicleID: 5, Component: 1087 }).toBytes());

  assert.deepEqual(events.map((e) => e.type), ["health", "position", "zAngle", "velocity", "params", "plate", "damageStatus", "death", "interior", "removeComponent"]);
  assert.deepEqual(seenInCallback, [300], "the pool is patched BEFORE the callback runs");
  // The 0.3.7 ShowActor form is covered in the actor test; here the pool stays the stream-in's shape plus the patches.
  const vehicle = session.vehicles.get(5)!;
  assert.equal(vehicle.Health, 300);
  assert.deepEqual(vehicle.Position, { x: 10, y: 20, z: 30 });
  assert.equal(vehicle.Angle, 123.5);
  assert.deepEqual(vehicle.Params, params);
  assert.equal(vehicle.Plate, "SAMPWEB");
  assert.equal(vehicle.PanelDamage, 0x11);
  assert.equal(vehicle.DoorDamage, 0x22);
  assert.equal(vehicle.LightDamage, 3);
  assert.equal(vehicle.TyreDamage, 4);
  assert.equal(vehicle.Interior, 7);
  assert.deepEqual(vehicle.Mods.slice(0, 3), [1010, 0, 0], "the removed component's slot is zeroed, others stay");
  // Verbatim payloads.
  const velocity = events[3]!;
  assert.ok(velocity.type === "velocity" && velocity.data.Type === 1 && Math.abs(velocity.data.Velocity.z - 0.25) < 1e-6, "91 carries Type + Velocity, no vehicle id");
  const death = events[7]!;
  assert.ok(death.type === "death" && death.data.VehicleID === 5);
  // Unknown vehicle ids still relay (the renderer may know a car the pool dropped), nothing to patch.
  wire.incomingRpc(147, SetVehicleHealthCodec.encode!({ VehicleID: 99, health: 1 }).toBytes());
  assert.equal(events.length, 11);
  assert.equal(session.vehicles.has(99), false);
  assert.deepEqual(seenInCallback, [300, undefined]);
  // Malformed bodies are dropped.
  wire.incomingRpc(147, new Uint8Array([5, 0, 1]));
  wire.incomingRpc(24, new Uint8Array([5, 0, 1, 1]));
  assert.equal(events.length, 11);
});

test("M5-10b: RPC 26/154 server broadcasts become enterVehicle / exitVehicle remote updates", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const updates: RemoteUpdate[] = [];
  session.onRemoteUpdate((update) => updates.push(update));
  wire.incomingRpc(26, EnterVehicleCodec.encode!({ PlayerID: 9, VehicleID: 495, Passenger: 1 }).toBytes());
  wire.incomingRpc(26, EnterVehicleCodec.encode!({ PlayerID: 9, VehicleID: 496, Passenger: 0 }).toBytes());
  wire.incomingRpc(154, ExitVehicleCodec.encode!({ PlayerID: 9, VehicleID: 496 }).toBytes());
  assert.deepEqual(updates, [
    { type: "enterVehicle", playerId: 9, data: { vehicleId: 495, passenger: true } },
    { type: "enterVehicle", playerId: 9, data: { vehicleId: 496, passenger: false } },
    { type: "exitVehicle", playerId: 9, data: { vehicleId: 496 } },
  ]);
  wire.incomingRpc(26, new Uint8Array([9, 0, 1]));
  wire.incomingRpc(154, new Uint8Array([9]));
  assert.equal(updates.length, 3, "short bodies are dropped");
});

test("M5-10b: onActor relays 171-178 verbatim; actorsOf tracks show/hide and the patched position/angle/health/animation", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: ActorEvent[] = [];
  session.onActor((event) => events.push(event));
  const show = { ActorID: 3, SkinID: 101, CustomSkin: 0, Position: { x: 1, y: 2, z: 3 }, Angle: 90, Health: 100, Invulnerable: true, isDL: false };
  wire.incomingRpc(171, ShowActorForPlayerCodec.encode!(show).toBytes());
  assert.equal(session.actorsOf().size, 1);
  assert.deepEqual(session.actorsOf().get(3), { ...show, Animation: null });
  const anim = { delta: 4.125, loop: true, lockX: false, lockY: false, freeze: false, time: 0, lib: "DANCING", name: "DAN_Down_A" };
  wire.incomingRpc(173, ApplyActorAnimationForPlayerCodec.encode!({ ActorID: 3, Anim: anim }).toBytes());
  assert.deepEqual(session.actorsOf().get(3)!.Animation, anim);
  wire.incomingRpc(175, SetActorFacingAngleForPlayerCodec.encode!({ ActorID: 3, Angle: 180 }).toBytes());
  wire.incomingRpc(176, SetActorPosForPlayerCodec.encode!({ ActorID: 3, Pos: { x: 4, y: 5, z: 6 } }).toBytes());
  wire.incomingRpc(178, SetActorHealthForPlayerCodec.encode!({ ActorID: 3, Health: 42 }).toBytes());
  const tracked = session.actorsOf().get(3)!;
  assert.equal(tracked.Angle, 180);
  assert.deepEqual(tracked.Position, { x: 4, y: 5, z: 6 });
  assert.equal(tracked.Health, 42);
  wire.incomingRpc(174, ClearActorAnimationsForPlayerCodec.encode!({ ActorID: 3 }).toBytes());
  assert.equal(session.actorsOf().get(3)!.Animation, null);
  // A restream (skin change) re-sends 171: the record is replaced.
  wire.incomingRpc(171, ShowActorForPlayerCodec.encode!({ ...show, SkinID: 7 }).toBytes());
  assert.equal(session.actorsOf().get(3)!.SkinID, 7);
  wire.incomingRpc(172, HideActorForPlayerCodec.encode!({ ActorID: 3 }).toBytes());
  assert.equal(session.actorsOf().size, 0);
  assert.deepEqual(events.map((e) => e.type), ["show", "animation", "facingAngle", "position", "health", "clearAnimations", "show", "hide"]);
  const first = events[0]!;
  assert.ok(first.type === "show" && first.data.SkinID === 101 && first.data.Invulnerable === true, "171 verbatim");
  // Patches for unknown actors still relay (nothing to patch).
  wire.incomingRpc(176, SetActorPosForPlayerCodec.encode!({ ActorID: 8, Pos: { x: 0, y: 0, z: 0 } }).toBytes());
  assert.equal(events.length, 9);
  wire.incomingRpc(171, new Uint8Array([3, 0, 1]));
  assert.equal(events.length, 9, "a malformed 171 is dropped");
});

test("M5-10b: world additions — 79 explosion, 43 removeBuilding (+ list), 84 material (+ dropped on 47), 75 attach (+ dropped on 47), 113 attached objects (create/remove/quit)", () => {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const events: WorldEvent[] = [];
  session.onWorldEvent((event) => events.push(event));

  wire.incomingRpc(79, CreateExplosionCodec.encode!({ vec: { x: 1, y: 2, z: 3 }, type: 12, radius: 10 }).toBytes());
  wire.incomingRpc(43, RemoveBuildingForPlayerCodec.encode!({ ModelID: 615, Position: { x: 0, y: 0, z: 0 }, Radius: 250 }).toBytes());
  wire.incomingRpc(43, RemoveBuildingForPlayerCodec.encode!({ ModelID: 616, Position: { x: 1, y: 1, z: 1 }, Radius: 5 }).toBytes());
  assert.equal(session.removedBuildingsOf().length, 2);
  assert.equal(session.removedBuildingsOf()[1]!.ModelID, 616);

  const material = {
    ObjectID: 4, MaterialID: 1,
    MaterialData: {
      used: true, type: ObjectMaterialType.Default, model: 19297, materialSize: 0, fontSize: 0, alignment: 0, bold: false,
      materialColour: colour(0xff, 0, 0, 0xff), fontColour: colour(0, 0, 0, 0), backgroundColour: colour(0, 0, 0, 0),
      textOrTXD: "matlights", fontOrTexture: "invisible",
    },
  };
  wire.incomingRpc(84, SetPlayerObjectMaterialCodec.encode!(material).toBytes());
  assert.deepEqual(session.objectMaterialsOf().get("4:1"), material);
  wire.incomingRpc(75, AttachObjectToPlayerCodec.encode!({ ObjectID: 4, PlayerID: 9, Offset: { x: 0, y: 0, z: 1 }, Rotation: { x: 0, y: 0, z: 0 } }).toBytes());
  assert.equal(session.objectAttachmentsOf().get(4)!.PlayerID, 9);
  wire.incomingRpc(47, DestroyObjectCodec.encode!({ ObjectID: 4 }).toBytes());
  assert.equal(session.objectMaterialsOf().size, 0, "materials go with the object");
  assert.equal(session.objectAttachmentsOf().size, 0, "the attachment goes with the object");

  const slot = { model: 19487, bone: 2, offset: { x: 0.125, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 90 }, scale: { x: 1, y: 1, z: 1 }, colour1: colour(1, 2, 3, 4), colour2: colour(5, 6, 7, 8) };
  wire.incomingRpc(113, SetPlayerAttachedObjectCodec.encode!({ PlayerID: 9, Index: 0, Create: true, AttachmentData: slot }).toBytes());
  wire.incomingRpc(113, SetPlayerAttachedObjectCodec.encode!({ PlayerID: 9, Index: 3, Create: true, AttachmentData: slot }).toBytes());
  assert.deepEqual([...session.attachedObjectsOf().keys()], ["9:0", "9:3"]);
  assert.deepEqual(session.attachedObjectsOf().get("9:0")!.AttachmentData, slot);
  // Create=false: the wire stops right after the bit (object.hpp write) — hand-split.
  const remove = SetPlayerAttachedObjectCodec.encode!({ PlayerID: 9, Index: 0, Create: false, AttachmentData: slot }).toBytes();
  assert.equal(remove.length, 7, "u16 + u32 + 1 bit = 7 bytes: nothing after the bit");
  wire.incomingRpc(113, remove);
  assert.deepEqual([...session.attachedObjectsOf().keys()], ["9:3"]);
  const removed = events.at(-1)!;
  assert.ok(removed.type === "attachedObject" && removed.data.Create === false && removed.data.Index === 0 && removed.data.PlayerID === 9);
  wire.incomingRpc(138, PlayerQuitCodec.encode!({ PlayerID: 9, Reason: 1 }).toBytes());
  assert.equal(session.attachedObjectsOf().size, 0, "a quit drops the player's slots");

  assert.deepEqual(events.map((e) => e.type), ["explosion", "removeBuilding", "removeBuilding", "objectMaterial", "attachObjectToPlayer", "objectDestroy", "attachedObject", "attachedObject", "attachedObject"]);
  const explosion = events[0]!;
  assert.ok(explosion.type === "explosion" && explosion.data.type === 12 && explosion.data.radius === 10);
  wire.incomingRpc(113, new Uint8Array([9, 0, 1]));
  wire.incomingRpc(84, new Uint8Array([4, 0, 9, 1]));
  assert.equal(events.length, 9, "malformed bodies are dropped");
});

test("M5-10b: RPC 165 stream-out of the car we drive / ride / simulate ends that stream at once (no RPC 154), clears the seat + trailer links, and the first 207 is re-based on the car", async () => {
  const { session, wire } = await spawnedSession();
  const seatings: Array<null | { seat: number; vehicleId: number }> = [];
  session.onLocalSeating((s) => seatings.push(s && { ...s }));
  wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(5, 495)).toBytes());
  wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(6, 435)).toBytes());
  wire.incomingRpc(70, PutPlayerInVehicleCodec.encode!({ VehicleID: 5, SeatID: 0 }).toBytes());
  wire.incomingRpc(148, AttachTrailerCodec.encode!({ VehicleID: 5, TrailerID: 6 }).toBytes());
  assert.equal(session.trailerOf(5), 6);
  session.setLocalState({ position: { x: 0, y: 0, z: 0 }, health: 100 });
  session.setVehicleState({ vehicleId: 5, position: { x: 100, y: 200, z: 30 }, playerHealth: 77 });
  session.setTrailerState({ vehicleId: 6, position: { x: 92, y: 200, z: 30 } });
  await tick(60);
  assert.ok(count(wire, 200) >= 1 && count(wire, 210) >= 1);
  const exitsBefore = wire.sentRpcs.filter(([id]) => id === 154).length;

  wire.incomingRpc(165, StreamOutVehicleCodec.encode!({ VehicleID: 5 }).toBytes());
  assert.equal(session.vehicles.has(5), false);
  // The seat SURVIVES the stream-out: it is the server's RPC 70 intent (70 in / 71 out).
  // Killing it here left the spawn seat dead whenever the just-created car flapped
  // (164 -> 70 -> 165 -> 164 within ~1 s on a fresh server) — the vanilla client stays
  // seated and the car re-streams by the next streamer tick (2026-11-02, seat-desync slice).
  assert.deepEqual(session.localSeating, { seat: 0, vehicleId: 5 }, "the forced seat outlives the car's stream-out");
  assert.deepEqual(seatings.at(-1), { seat: 0, vehicleId: 5 }, "no seating event for a mere stream-out");
  assert.equal(session.trailerOf(5), null, "the trailer link went with the cab");
  assert.equal(wire.sentRpcs.filter(([id]) => id === 154).length, exitsBefore, "no RPC 154 for a car the server no longer streams to us");
  const carAtStreamOut = count(wire, 200);
  await tick(90);
  assert.equal(count(wire, 200), carAtStreamOut, "driver sync stopped");
  assert.equal(count(wire, 210), wire.sentPackets.filter(([id]) => id === 210).length, "trailer sync stopped");
  const foot = PlayerFootSyncCodec.decode!(new BitStream(wire.sentPackets.filter(([id]) => id === 207).at(-1)![1]))!;
  assert.deepEqual(foot.Position, { x: 100, y: 200, z: 30 }, "foot sync resumed FROM THE CAR's position, not the stale pre-drive push");
  assert.equal(foot.HealthArmour.x, 77, "with the driver's pushed health");
  // A later game push takes over as usual.
  session.setLocalState({ position: { x: 1, y: 2, z: 3 }, health: 100 });
  await tick(60);
  assert.deepEqual(PlayerFootSyncCodec.decode!(new BitStream(wire.sentPackets.filter(([id]) => id === 207).at(-1)![1]))!.Position, { x: 1, y: 2, z: 3 });

  // Passenger + unoccupied streams reconcile the same way; other ids are untouched.
  wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(7, 411)).toBytes());
  wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(8, 411)).toBytes());
  session.setPassengerState({ vehicleId: 7, seat: 1, position: { x: 50, y: 60, z: 70 } });
  session.setUnoccupiedVehicleState({ vehicleId: 8, position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } });
  wire.incomingRpc(165, StreamOutVehicleCodec.encode!({ VehicleID: 8 }).toBytes());
  assert.ok(session.passengerStateOf() !== null, "the seat in car 7 survives car 8's stream-out");
  await tick(60);
  const at = count(wire, 209);
  await tick(60);
  assert.equal(count(wire, 209), at, "the unoccupied stream of car 8 stopped");
  wire.incomingRpc(165, StreamOutVehicleCodec.encode!({ VehicleID: 7 }).toBytes());
  assert.equal(session.passengerStateOf(), null);
  // The surviving forced seat still ends on the server's explicit removal.
  wire.incomingRpc(71, new Uint8Array(0));
  assert.equal(session.localSeating, null, "RPC 71 still ends the seat the stream-out spared");
  assert.deepEqual(seatings.at(-1), null);
  session.stop();
});

test("spawn-seat flap survives a fresh-server stream blink: 164 -> 70 -> 165 -> 164 keeps the seating (2026-11-02 seat-desync)", async () => {
  const { session, wire } = await spawnedSession();
  const seatings: Array<null | { seat: number; vehicleId: number }> = [];
  session.onLocalSeating((s) => seatings.push(s && { ...s }));

  // The derby's OnPlayerSpawn: the car is created, we are seated, and the server's
  // streamer flaps the just-created car while our first syncs settle (measured on
  // the fresh container — samp-web/docs/HISTORY.md#seat-desync-fresh-server-2026-11-02).
  wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(1, 470)).toBytes());
  wire.incomingRpc(70, PutPlayerInVehicleCodec.encode!({ VehicleID: 1, SeatID: 0 }).toBytes());
  assert.deepEqual(session.localSeating, { seat: 0, vehicleId: 1 });

  wire.incomingRpc(165, StreamOutVehicleCodec.encode!({ VehicleID: 1 }).toBytes());
  assert.deepEqual(session.localSeating, { seat: 0, vehicleId: 1 }, "the blink must not unseat us");
  assert.equal(session.vehicles.has(1), false, "the pool still drops the car");

  // The next streamer tick re-streams the car; the mp-seating poll then spawns the
  // twin against this still-intact seating object (identity is the twin's guard).
  wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(1, 470)).toBytes());
  assert.deepEqual(session.localSeating, { seat: 0, vehicleId: 1 });
  assert.deepEqual(seatings, [{ seat: 0, vehicleId: 1 }], "exactly one seating event across the flap");
  session.stop();
});

test("RPC71 cancels a pending explicit entry and publishes removal even before the first driver state", async () => {
  const { session, wire } = await spawnedSession();
  try {
    wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(5, 411)).toBytes());
    const effects: PlayerEffect[] = [];
    session.onPlayerEffect((effect) => effects.push(effect));
    session.sendEnterVehicle(5, false);
    wire.incomingRpc(71, new Uint8Array(0));
    assert.deepEqual(effects, [{ kind: "removeFromVehicle", vehicleId: 5, streamGeneration: session.vehicles.get(5)!.StreamGeneration }]);
    session.setVehicleState({ vehicleId: 5, position: { x: 10, y: 20, z: 13 }, streamGeneration: session.vehicles.get(5)!.StreamGeneration });
    session.setVehicleState(null);
    assert.equal(wire.sentRpcs.filter(([id]) => id === 26).length, 1, "no repeated entry from pending model completion");
    assert.equal(wire.sentRpcs.filter(([id]) => id === 154).length, 0);
  } finally {
    session.stop();
  }
});

test("RPC71 rejects renderer re-publication through a whole leave task without fabricated callbacks", async () => {
  const harness = new PumpLoopHarness();
  for (const passenger of [false, true]) {
    const { session, wire } = await spawnedSession({ makeLoopChannel: harness.makeLoopChannel, loopClock: harness.loopClock });
    try {
      wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(5, 411)).toBytes());
      const state = { vehicleId: 5, position: { x: 10, y: 20, z: 13 }, streamGeneration: session.vehicles.get(5)!.StreamGeneration };
      wire.incomingRpc(70, PutPlayerInVehicleCodec.encode!({ VehicleID: 5, SeatID: passenger ? 1 : 0 }).toBytes());
      if (passenger) session.setPassengerState({ ...state, seat: 1 });
      else session.setVehicleState(state);
      harness.advance(80);
      wire.incomingRpc(71, new Uint8Array(0));
      const before = wire.sentPackets.length;
      const callbacks = wire.sentRpcs.filter(([id]) => id === 26 || id === 154).length;
      for (let frame = 0; frame < 120; frame++) {
        session.setVehicleState(state);
        session.setPassengerState({ ...state, seat: 1 });
        session.setUnoccupiedVehicleState({ ...state, velocity: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } });
        session.setTrailerState({ ...state, rotation: { x: 0, y: 0, z: 0, w: 1 } });
        harness.advance(16);
      }
      session.sendExitVehicle(5); // an already accepted renderer pulse may arrive after RPC71.
      session.setVehicleState(null);
      session.setPassengerState(null);
      assert.ok(wire.sentPackets.slice(before).every(([id]) => id !== 200 && id !== 209 && id !== 210 && id !== 211));
      assert.ok(wire.sentPackets.slice(before).some(([id]) => id === 207));
      assert.equal(wire.sentRpcs.filter(([id]) => id === 26 || id === 154).length, callbacks);
      assert.equal(session.passengerStateOf(), null);
      session.sendEnterVehicle(5, false);
      session.setVehicleState(state);
      harness.advance(80);
      assert.ok(wire.sentPackets.slice(before).some(([id]) => id === 200), "new explicit manual entry restores permission");
      wire.incomingRpc(71, new Uint8Array(0));
      wire.incomingRpc(70, PutPlayerInVehicleCodec.encode!({ VehicleID: 5, SeatID: 1 }).toBytes());
      session.setPassengerState({ ...state, seat: 1 });
      harness.advance(80);
      assert.ok(session.passengerStateOf(), "new authoritative seating restores permission");
    } finally {
      session.stop();
    }
  }
});

test("M5-10b: RPC 71 ends the driving/passenger stream of the seat it revokes, silently (no RPC 154), and the seating bus fires null once", async () => {
  const { session, wire } = await spawnedSession();
  const seatings: Array<null | { seat: number; vehicleId: number }> = [];
  session.onLocalSeating((s) => seatings.push(s && { ...s }));
  wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(5, 495)).toBytes());
  wire.incomingRpc(70, PutPlayerInVehicleCodec.encode!({ VehicleID: 5, SeatID: 1 }).toBytes());
  session.setPassengerState({ vehicleId: 5, seat: 1, position: { x: 1, y: 1, z: 1 } });
  await tick(60);
  assert.ok(count(wire, 211) >= 1);
  wire.incomingRpc(71, new Uint8Array(0));
  assert.equal(session.passengerStateOf(), null);
  assert.equal(session.localSeating, null);
  assert.deepEqual(seatings, [{ seat: 1, vehicleId: 5 }, null]);
  assert.equal(wire.sentRpcs.filter(([id]) => id === 154).length, 0, "a scripted removal reports no OnPlayerExitVehicle");
  const relays = count(wire, 211);
  await tick(60);
  assert.equal(count(wire, 211), relays, "211 stopped");
  assert.ok(count(wire, 207) >= 1, "foot sync again");
  // The renderer's own later exit finds nothing to announce (no double 154 / no phantom exit).
  session.setVehicleState(null);
  assert.equal(wire.sentRpcs.filter(([id]) => id === 154).length, 0);
  // Without any stream the RPC 71 handling is unchanged (the pre-M5-10 flows).
  wire.incomingRpc(71, new Uint8Array(0));
  assert.deepEqual(seatings, [{ seat: 1, vehicleId: 5 }, null, null]);
  session.stop();
});

test("M5-10b: RPC 130 denial reasons resolve to names; reportVehicleDeath sends the u16 RPC 136 body (spawned only)", async () => {
  for (const [code, name] of [[1, "version mismatch"], [2, "bad name or name in use"], [3, "bad mod"], [4, "no player slot"], [9, "reason 9"]] as const) {
    const wire = new MockWire();
    const session = new SampSession(wire, { name: "webclient", token: 42 });
    session.start();
    assert.equal(session.deniedReasonName(), null);
    const bs = new BitStream();
    bs.writeU8(code);
    wire.incomingRpc(130, bs.toBytes());
    assert.equal(session.state, "denied");
    assert.equal(session.lastDeniedReason, code);
    assert.equal(session.deniedReasonName(), name);
    assert.equal(denialReasonName(code), name);
  }
  const idle = new SampSession(new MockWire(), { name: "webclient", token: 42 });
  idle.reportVehicleDeath(5);
  const { session, wire } = await spawnedSession();
  session.reportVehicleDeath(495);
  const body = wire.lastRpc(136);
  assert.equal(body.length, 2);
  assert.equal(new BitStream(body).readU16(), 495);
  session.stop();
});

// ---------------------------------------------------------------------------
// 2026-10-17 findings: the debug-teleport seam (clearServerPlacement).
// ---------------------------------------------------------------------------

test("clearServerPlacement drops a pending RPC 12 override so the wire follows the game", async () => {
  const { session, wire } = await spawnedSession();
  wire.incomingRpc(12, SetPlayerPositionCodec.encode!({ Pos: { x: 5, y: 5, z: 5 } }).toBytes());

  // While the override rides, the outgoing 207 carries the SERVER spot.
  session.setLocalState({ health: 100, position: { x: 100, y: 200, z: 300 } });
  await new Promise((resolve) => setTimeout(resolve, 90));
  const overridden = PlayerFootSyncCodec.decode!(new BitStream(wire.sentPackets.filter(([id]) => id === 207).at(-1)![1]));
  assert.equal(overridden!.Position.x, 5);

  // The debug relocation clears it (client-authoritative move).
  session.clearServerPlacement();
  session.setLocalState({ health: 100, position: { x: 100, y: 200, z: 300 } });
  await new Promise((resolve) => setTimeout(resolve, 90));
  const followed = PlayerFootSyncCodec.decode!(new BitStream(wire.sentPackets.filter(([id]) => id === 207).at(-1)![1]));
  assert.equal(followed!.Position.x, 100, "the wire now follows the game's own push");
  session.stop();
});


describe("RPC34 weapon skills", () => {
  describe("negative cases", () => {
    test("does not emit effects for malformed data or out-of-range weapon skill types", () => {
      const wire = new MockWire();
      const session = new SampSession(wire, { name: "skills", token: 42 });
      const effects: unknown[] = [];
      session.onPlayerEffect((effect) => effects.push(effect));
      session.start();
      wire.incomingRpc(34, new Uint8Array([1, 0, 0]));
      for (const SkillType of [11, 0xffffffff]) {
        wire.incomingRpc(34, SetPlayerSkillLevelCodec.encode!({ PlayerID: 7, SkillType, SkillLevel: 500 }).toBytes());
      }
      assert.deepEqual(effects, []);
      assert.equal(session.log.filter((line) => line.startsWith("skill ")).length, 2, "existing decoded diagnostics survive validation");
      session.stop();
    });
  });

  describe("positive cases", () => {
    test("emits typed effects for local and remote players throughout the native u16 level range", () => {
      const wire = new MockWire();
      const session = new SampSession(wire, { name: "skills", token: 42 });
      const effects: unknown[] = [];
      session.onPlayerEffect((effect) => effects.push(effect));
      session.start();
      wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
      for (const data of [{ PlayerID: 7, SkillType: 0, SkillLevel: 0 }, { PlayerID: 3, SkillType: 10, SkillLevel: 65535 }, { PlayerID: 7, SkillType: 2, SkillLevel: 500 }]) {
        wire.incomingRpc(34, SetPlayerSkillLevelCodec.encode!(data).toBytes());
      }
      assert.deepEqual(effects, [
        { kind: "skillLevel", playerId: 7, skillType: 0, level: 0 },
        { kind: "skillLevel", playerId: 3, skillType: 10, level: 65535 },
        { kind: "skillLevel", playerId: 7, skillType: 2, level: 500 },
      ]);
      assert.ok(session.log.includes("skill 2 of 7 = 500"));
      session.stop();
    });
    test("uses the existing unsubscribe contract while preserving skill diagnostics", () => {
      const wire = new MockWire();
      const session = new SampSession(wire, { name: "skills", token: 42 });
      let calls = 0;
      const off = session.onPlayerEffect(() => calls++);
      session.start();
      const bytes = SetPlayerSkillLevelCodec.encode!({ PlayerID: 7, SkillType: 1, SkillLevel: 999 }).toBytes();
      wire.incomingRpc(34, bytes); off(); wire.incomingRpc(34, bytes);
      assert.equal(calls, 1);
      assert.equal(session.log.filter((line) => line === "skill 1 of 7 = 999").length, 2);
      session.stop();
    });
  });
});


test("neutral local death clears stale hit without inventing damage, while later bullet deaths retain attribution", async () => {
  const { session, wire } = await spawnedSession({ acceptedHitAttribution: true, wastedRespawnMs: 60_000 });
  try {
    const position = { x: 100, y: 200, z: 30 };
    session.setLocalState({ position, health: 100 });
    session.reportDamage({ taking: true, playerId: 9, damage: 8, weaponId: 22, bodypart: 3 });
    const start = wire.sentTraffic.length;
    session.clearDeathAttribution();
    session.setLocalState({ position, health: 0 });
    session.setLocalState({ position, health: 0 });
    const newRpcs = wire.sentTraffic.slice(start).filter((item) => item.kind === 'rpc');
    assert.deepEqual(newRpcs, [{ kind: 'rpc', id: 53 }], 'exactly one death RPC and no synthetic RPC 115');
    const death = new BitStream(wire.lastRpc(53));
    assert.equal(death.readU8(), 255);
    assert.equal(death.readU16(), 65535);
    wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 2 }).toBytes());
    session.setLocalState({ position, health: 100 });
    session.reportDamage({ taking: true, playerId: 7, damage: 100, weaponId: 24, bodypart: 3 });
    session.setLocalState({ position, health: 0 });
    const bullet = new BitStream(wire.lastRpc(53));
    assert.equal(bullet.readU8(), 24);
    assert.equal(bullet.readU16(), 7);
  } finally { session.stop(); }
});

test("burnout flushes ordinary 200 before driver death and overrides stale gun attribution", async () => {
  const { session, wire } = await spawnedSession({ acceptedHitAttribution: true, wastedRespawnMs: 60_000 });
  try {
    const position = { x: 100, y: 200, z: 30 };
    session.setLocalState({ position, health: 100, armour: 77 });
    const driving = { vehicleId: 5, position, health: 225, playerHealth: 100, playerArmour: 77 };
    session.setVehicleState(driving);
    session.reportDamage({ taking: true, playerId: 9, damage: 8, weaponId: 22, bodypart: 3 });
    const before = wire.sentTraffic.length;
    session.setVehicleState({ ...driving, health: 0 });
    session.reportVehicleDeath(5);
    session.reportDamage({ taking: true, playerId: 65535, damage: 100, weaponId: 51, bodypart: 3 });
    session.setLocalState({ position, health: 0, armour: 77 });
    assert.deepEqual(wire.sentTraffic.slice(before), [
      { kind: "packet", id: 200 }, { kind: "rpc", id: 136 },
      { kind: "rpc", id: 115 }, { kind: "rpc", id: 53 },
    ], "zero-health driver state serializes before death makes primary sync silent");
    const final = PlayerVehicleSyncCodec.decode!(new BitStream(wire.sentPackets.filter(([id]) => id === 200).at(-1)![1]))!;
    assert.equal(final.Health, 0);
    assert.deepEqual(final.PlayerHealthArmour, { x: 100, y: 77 }, "car destruction precedes ped death; armour stays intact");
    const death = new BitStream(wire.lastRpc(53));
    assert.equal(death.readU8(), 51);
    assert.equal(death.readU16(), 65535, "an earlier gun hit does not own the later environment death");
    assert.equal(session.state, "wasted");
    const silent = wire.sentTraffic.length;
    session.setVehicleState({ ...driving, health: 0 });
    session.setLocalState({ position, health: 0, armour: 77 });
    await tick(60);
    assert.equal(wire.sentTraffic.length, silent, "no repeated death or primary sync while wasted");
    assert.equal(wire.sentRpcs.filter(([id]) => id === 154).length, 0, "death does not invent exit");
    wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 2 }).toBytes());
    session.setLocalState({ position, health: 100 });
    session.setLocalState({ position, health: 0 });
    const nextDeath = new BitStream(wire.lastRpc(53));
    assert.equal(nextDeath.readU8(), 255, "fresh life clears the explosion attribution");
    assert.equal(nextDeath.readU16(), 65535);
  } finally {
    session.stop();
  }
});

test("passenger environment death reports reason51 and stops 211 without claiming car authority", async () => {
  const { session, wire } = await spawnedSession({ acceptedHitAttribution: true, wastedRespawnMs: 60_000 });
  try {
    const position = { x: 100, y: 200, z: 30 };
    session.setLocalState({ position, health: 90, armour: 50 });
    const passenger = { vehicleId: 5, seat: 1, position, health: 90, armour: 50 };
    session.setPassengerState(passenger);
    await tick(60);
    assert.ok(count(wire, 211) > 0);
    session.reportDamage({ taking: true, playerId: 9, damage: 8, weaponId: 24, bodypart: 3 });
    session.reportDamage({ taking: true, playerId: 65535, damage: 90, weaponId: 51, bodypart: 3 });
    session.setLocalState({ position, health: 0, armour: 50 });
    const death = new BitStream(wire.lastRpc(53));
    assert.equal(death.readU8(), 51);
    assert.equal(death.readU16(), 65535);
    assert.equal(session.passengerStateOf(), null);
    const silent = wire.sentTraffic.length;
    session.setPassengerState(passenger);
    session.setLocalState({ position, health: 0, armour: 50 });
    await tick(60);
    assert.equal(wire.sentTraffic.length, silent);
    assert.equal(count(wire, 200), 0, "passenger never owns vehicle-health sync");
    assert.equal(wire.sentRpcs.filter(([id]) => id === 136 || id === 154).length, 0, "ped death needs no vehicle death or exit report");
  } finally {
    session.stop();
  }
});

test("zero-health flush is bounded to a spawned driver transition and rearms after repair", async () => {
  const { session, wire } = await spawnedSession();
  try {
    const driving = { vehicleId: 5, position: { x: 1, y: 2, z: 3 }, health: 225 };
    session.setVehicleState({ ...driving, health: 0 });
    assert.equal(count(wire, 200), 0, "first zero state is not a destruction transition");
    session.setVehicleState(driving);
    session.setVehicleState({ ...driving, health: 0 });
    assert.equal(count(wire, 200), 1);
    session.setVehicleState({ ...driving, health: 0 });
    assert.equal(count(wire, 200), 1, "repeated zero pushes do not burst packets");
    session.setVehicleState({ ...driving, health: 1000 });
    session.setVehicleState({ ...driving, health: 0 });
    assert.equal(count(wire, 200), 2, "repair rearms the next destruction transition");
    session.setVehicleState({ ...driving, vehicleId: 6, health: 0 });
    assert.equal(count(wire, 200), 2, "another car does not inherit the old health transition");
  } finally {
    session.stop();
  }
  const idleWire = new MockWire();
  const idle = new SampSession(idleWire, { name: "idle", token: 42 });
  idle.setVehicleState({ vehicleId: 5, position: { x: 1, y: 2, z: 3 }, health: 1000 });
  idle.setVehicleState({ vehicleId: 5, position: { x: 1, y: 2, z: 3 }, health: 0 });
  assert.equal(count(idleWire, 200), 0);
  idle.stop();
});


describe("fighting style retained state", () => {
  describe("negative cases", () => {
    test("does not create state or callbacks for truncated RPC89", () => {
      const wire = new MockWire();
      const session = new SampSession(wire, { name: "styles", token: 42 });
      const effects: PlayerEffect[] = [];
      session.onPlayerEffect((effect) => effects.push(effect));
      for (const body of [new Uint8Array(), new Uint8Array([3]), new Uint8Array([3, 0])])
        wire.incomingRpc(89, body);
      assert.equal(session.fightingStyleOf(3), null);
      assert.deepEqual(effects, []);
      assert.deepEqual(wire.sentPackets, [], "a style receipt cannot fabricate206/damage");
      session.stop();
    });

    test("retires remote stream/quit records before callbacks and never leaks reused ids", () => {
      const wire = new MockWire();
      const session = new SampSession(wire, { name: "styles", token: 42 });
      const styles: Array<number | null> = [];
      session.onPlayerEffect((effect) => {
        if (effect.kind === "fightingStyle") {
          assert.equal(session.fightingStyleOf(effect.playerId), effect.style);
          styles.push(effect.style);
        }
      });
      wire.incomingRpc(89, SetPlayerFightingStyleCodec.encode!({ PlayerID: 3, Style: 6 }).toBytes());
      wire.incomingRpc(163, PlayerStreamOutCodec.encode!({ PlayerID: 3 }).toBytes());
      assert.equal(session.fightingStyleOf(3), null);
      wire.incomingRpc(32, PlayerStreamInCodec.encode!({
        PlayerID: 3, Team: 2, Skin: 101, Pos: { x: 10, y: 20, z: 30 }, Angle: 270,
        Col: colour(255, 0, 0), FightingStyle: 4, SkillLevel: new Array(11).fill(999), isDL: false,
      }).toBytes());
      assert.equal(session.fightingStyleOf(3), 4);
      wire.incomingRpc(138, PlayerQuitCodec.encode!({ PlayerID: 3, Reason: 1 }).toBytes());
      assert.equal(session.fightingStyleOf(3), null);
      joinPlayer(wire, 3, "replacement");
      assert.equal(session.fightingStyleOf(3), null, "join alone cannot revive a previous style");
      assert.deepEqual(styles, [6, null, null]);
      session.stop();
    });

    test("stop clears local and remote records before a fresh connection default", () => {
      const wire = new MockWire();
      const session = new SampSession(wire, { name: "styles", token: 42 });
      wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
      for (const PlayerID of [3, 7])
        wire.incomingRpc(89, SetPlayerFightingStyleCodec.encode!({ PlayerID, Style: 15 }).toBytes());
      session.stop();
      assert.equal(session.fightingStyleOf(7), null);
      assert.equal(session.fightingStyleOf(3), null);
      session.start();
      wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
      assert.equal(session.fightingStyleOf(7), 4);
      assert.equal(session.fightingStyleOf(3), null);
      session.stop();
    });
  });

  describe("positive cases", () => {
    test("retains raw unknown u8 styles and self/remote isolation before notification", () => {
      const wire = new MockWire();
      const session = new SampSession(wire, { name: "styles", token: 42 });
      wire.incomingRpc(139, PlayerInitCodec.encode!(buildInit()).toBytes());
      assert.equal(session.fightingStyleOf(7), 4);
      assert.equal(session.fightingStyleOf(3), null);
      const seen: number[] = [];
      const off = session.onPlayerEffect((effect) => {
        if (effect.kind === "fightingStyle" && effect.style !== null) {
          assert.equal(session.fightingStyleOf(effect.playerId), effect.style);
          seen.push(effect.style);
        }
      });
      for (const Style of [0, 255, 6, 6])
        wire.incomingRpc(89, SetPlayerFightingStyleCodec.encode!({ PlayerID: 3, Style }).toBytes());
      assert.deepEqual(seen, [0, 255, 6, 6], "same style is still an actual server receipt");
      assert.equal(session.fightingStyleOf(7), 4);
      off();
      wire.incomingRpc(89, SetPlayerFightingStyleCodec.encode!({ PlayerID: 7, Style: 5 }).toBytes());
      assert.equal(session.fightingStyleOf(7), 5);
      assert.deepEqual(seen, [0, 255, 6, 6]);
      session.stop();
    });

    test("RPC32 authoritatively replaces style before stream callbacks, death does not reset it", () => {
      const wire = new MockWire();
      const session = new SampSession(wire, { name: "styles", token: 42 });
      wire.incomingRpc(89, SetPlayerFightingStyleCodec.encode!({ PlayerID: 3, Style: 255 }).toBytes());
      session.onRemoteUpdate((update) => {
        if (update.type === "streamIn") assert.equal(session.fightingStyleOf(3), update.data.FightingStyle);
      });
      for (const FightingStyle of [5, 4]) {
        wire.incomingRpc(32, PlayerStreamInCodec.encode!({
          PlayerID: 3, Team: 2, Skin: 101, Pos: { x: 10, y: 20, z: 30 }, Angle: 270,
          Col: colour(255, 0, 0), FightingStyle, SkillLevel: new Array(11).fill(999), isDL: false,
        }).toBytes());
        assert.equal(session.fightingStyleOf(3), FightingStyle);
      }
      wire.incomingRpc(166, PlayerDeathCodec.encode!({ PlayerID: 3 }).toBytes());
      assert.equal(session.fightingStyleOf(3), 4);
      session.stop();
    });

    test("a fresh accepted life and skin updates retain the server's self style", async () => {
      const { wire, session } = await spawnedSession();
      try {
        wire.incomingRpc(89, SetPlayerFightingStyleCodec.encode!({ PlayerID: 7, Style: 16 }).toBytes());
        wire.incomingRpc(153, SetPlayerSkinCodec.encode!({ PlayerID: 7, Skin: 50, CustomSkin: 0, isDL: false }).toBytes());
        wire.incomingRpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 2 }).toBytes());
        assert.equal(session.fightingStyleOf(7), 16);
        assert.equal(session.state, "spawned");
        assert.ok(wire.sentPackets.every(([id]) => id !== 206));
      } finally { session.stop(); }
    });
  });
});


test("local vehicle collision merges only its field into the newest worker status", async () => {
  const { session, wire } = await spawnedSession();
  try {
    wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(5, 411)).toBytes());
    const generation = session.vehicles.get(5)!.StreamGeneration!;
    session.setVehicleState({ vehicleId: 5, position: { x: 10, y: 20, z: 13 }, streamGeneration: generation });
    const incoming = { VehicleID: 5, PanelStatus: 0xa8000008, DoorStatus: 0xdeadbeef, LightStatus: 0xa5, TyreStatus: 0xb6 };
    wire.incomingRpc(106, SetVehicleDamageStatusCodec.encode!(incoming).toBytes());
    const events: VehicleEvent[] = [];
    session.onVehicleEvent(event => events.push(event));
    session.reportVehiclePartDamage(5, generation, "bump_rear", 2, 1);
    assert.deepEqual(SetVehicleDamageStatusCodec.decode!(new BitStream(wire.lastRpc(106))), { ...incoming, PanelStatus: 0xaa000008 });
    assert.equal(wire.rpcReliability.at(-1), "reliable");
    const ack = events.at(-1);
    assert.equal(ack?.type, "damageStatus");
    assert.deepEqual(ack?.type === "damageStatus" && ack.localDamageAck, { revision: 1, streamGeneration: generation });
    // A later server status arrives before the next local transition reaches the worker.
    wire.incomingRpc(106, SetVehicleDamageStatusCodec.encode!({ ...incoming, DoorStatus: 0x12345678 }).toBytes());
    session.reportVehiclePartDamage(5, generation, "boot", 3, 2);
    assert.deepEqual(SetVehicleDamageStatusCodec.decode!(new BitStream(wire.lastRpc(106))),
      { ...incoming, DoorStatus: 0x12345378 });
    const count = wire.sentRpcs.filter(([id]) => id === 106).length;
    session.reportVehiclePartDamage(5, generation + 1, "boot", 4, 3);
    session.reportVehiclePartDamage(5, generation, "unknown", 4, 4);
    assert.equal(wire.sentRpcs.filter(([id]) => id === 106).length, count);
  } finally { session.stop(); }
});


test("collision before first driver publication waits for the matching vehicle state", async () => {
  const { session, wire } = await spawnedSession();
  try {
    wire.incomingRpc(164, StreamInVehicleCodec.encode!(streamInFixture(5, 411)).toBytes());
    const generation = session.vehicles.get(5)!.StreamGeneration!;
    session.sendEnterVehicle(5, false);
    session.reportVehiclePartDamage(5, generation, "boot", 2, 1);
    assert.equal(wire.sentRpcs.filter(([id]) => id === 106).length, 0);
    session.setVehicleState({ vehicleId: 5, position: { x: 10, y: 20, z: 13 }, streamGeneration: generation });
    assert.equal(SetVehicleDamageStatusCodec.decode!(new BitStream(wire.lastRpc(106)))?.DoorStatus, 0x200);
  } finally { session.stop(); }
});


test("pending collision cannot outlive server removal or a vehicle restream", async () => {
  for (const boundary of ["remove", "restream"] as const) {
    const { session, wire } = await spawnedSession();
    try {
      const stream = StreamInVehicleCodec.encode!(streamInFixture(5, 411)).toBytes();
      wire.incomingRpc(164, stream);
      const generation = session.vehicles.get(5)!.StreamGeneration!;
      session.sendEnterVehicle(5, false);
      session.reportVehiclePartDamage(5, generation, "boot", 2, 1);
      if (boundary === "remove") wire.incomingRpc(71, new Uint8Array());
      else wire.incomingRpc(164, stream);
      wire.incomingRpc(70, PutPlayerInVehicleCodec.encode!({ VehicleID: 5, SeatID: 0 }).toBytes());
      const currentGeneration = session.vehicles.get(5)!.StreamGeneration!;
      session.setVehicleState({ vehicleId: 5, position: { x: 10, y: 20, z: 13 }, streamGeneration: currentGeneration });
      assert.equal(wire.sentRpcs.filter(([id]) => id === 106).length, 0, boundary);
    } finally { session.stop(); }
  }
});
