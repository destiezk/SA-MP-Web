import assert from "node:assert/strict";
import { describe, test, type TestContext } from "node:test";
import { BitStream } from "../netcode/bitstream.js";
import {
  PlayerFootSyncCodec, PlayerVehicleSyncCodec, PlayerPassengerSyncCodec, PlayerAimSyncCodec,
  PlayerInitCodec, PlayerRequestClassResponseCodec, PlayerRequestSpawnResponseCodec,
  SetPlayerHealthCodec, SetPlayerArmourCodec, StreamInVehicleCodec, PutPlayerInVehicleCodec,
} from "../netcode/index.js";
import { RakNetClient, type UserMessageHandler } from "../raknet/client.js";
import { ID_RPC, encodeRpcPayload, parseRpcPayload } from "../raknet/protocol.js";
import type { Transport } from "../raknet/transport.js";
import { PumpLoopHarness } from "../client/port-rate-loop.js";
import { createWorkerHost } from "./samp-worker.js";
import { SampWorkerClient, type WorkerLike } from "./samp-client.js";
import { isMainToWorkerMessage, type MainToWorkerMessage } from "./protocol.js";

const POSITION = { x: 2453, y: -1655, z: 13.9 };
const AIM = { camMode: 53, camFront: { x: 0, y: 1, z: 0 }, camPos: { x: 2450, y: -1657, z: 14 }, aimZ: 14, zoomWeaponState: 213, aspectRatio: 178 };
type Mode = "foot" | "driver" | "passenger";
type Packet = { id: number; bytes: Uint8Array };
async function hostFixture(context: TestContext, initiallyHidden = false) {
  context.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const harness = new PumpLoopHarness();
  const packets: Packet[] = [], rpcs: Packet[] = [];
  let incoming: UserMessageHandler = () => assert.fail("real session did not subscribe");
  context.mock.method(RakNetClient.prototype, "connect", async () => ({ playerIndex: 7, token: 42, externalIp: 0, externalPort: 7777 }));
  context.mock.method(RakNetClient.prototype, "onUserMessage", (cb: UserMessageHandler) => { incoming = cb; });
  context.mock.method(RakNetClient.prototype, "sendUserMessage", (id: number, bytes: Uint8Array) => {
    if (id === ID_RPC) { const parsed = parseRpcPayload(bytes); assert.ok(parsed); rpcs.push({ id: parsed.rpcId, bytes: Uint8Array.from(parsed.body) }); }
    else packets.push({ id, bytes: Uint8Array.from(bytes) });
  });
  const transport: Transport & { opened: Promise<void> } = { mtu: 1500, opened: Promise.resolve(), send: () => {}, close: () => {}, onReceive: () => {} };
  const host = createWorkerHost(() => {}, { createTransport: () => transport, loopSeams: { makeLoopChannel: harness.makeLoopChannel, loopClock: harness.loopClock } });
  context.after(() => host.dispose());
  if (initiallyHidden) host.handle({ type: "inputAvailability", available: false, inputRevision: 3 });
  host.handle({ type: "connect", url: "ws://127.0.0.1:8765", host: "127.0.0.1", port: 7777, name: "availability-test" });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const rpc = (id: number, bytes: Uint8Array) => incoming(ID_RPC, encodeRpcPayload(id, bytes).subarray(1), 2);
  rpc(139, PlayerInitCodec.encode!({
    EnableZoneNames: false, UsePlayerPedAnims: false, AllowInteriorWeapons: false,
    UseLimitGlobalChatRadius: false, LimitGlobalChatRadius: 200, EnableStuntBonus: false,
    SetNameTagDrawDistance: 70, DisableInteriorEnterExits: false, DisableNameTagLOS: false,
    ManualVehicleEngineAndLights: false, SetSpawnInfoCount: 5, PlayerID: 7,
    ShowNameTags: true, ShowPlayerMarkers: 1, SetWorldTime: 12, SetWeather: 1,
    SetGravity: .008, LanMode: false, SetDeathDropAmount: 0, Instagib: false,
    OnFootRate: 40, InCarRate: 40, WeaponRate: 30, Multiplier: 10,
    LagCompensation: 1, ServerName: "no-socket-worker", VehicleModels: new Uint8Array(212), EnableVehicleFriendlyFire: 0,
  }).toBytes());
  rpc(128, PlayerRequestClassResponseCodec.encode!({ Selectable: 1, TeamID: 255, ModelID: 7, CustomModelID: 0, Unknown1: 0, Spawn: POSITION, ZAngle: 0, Weapons: [22, 0, 0], Ammos: [50, 0, 0], IsDL: false }).toBytes());
  rpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
  const primary = () => {
    const packet = packets.findLast((p) => [207, 200, 211].includes(p.id)); assert.ok(packet);
    const state = packet.id === 207 ? PlayerFootSyncCodec.decode!(new BitStream(packet.bytes)) : packet.id === 200 ? PlayerVehicleSyncCodec.decode!(new BitStream(packet.bytes)) : PlayerPassengerSyncCodec.decode!(new BitStream(packet.bytes));
    assert.ok(state); return { id: packet.id, state, vitals: "PlayerHealthArmour" in state ? state.PlayerHealthArmour : state.HealthArmour };
  };
  const arm = (mode: Mode, inputRevision?: number, x = POSITION.x, keys = 0xffff) => {
    const common = { position: { ...POSITION, x }, keys, leftRight: 128, upDown: 0xff80, weapon: 22, velocity: { x: .1, y: .2, z: -.1 } };
    if (mode === "foot") host.handle({ type: "localState", inputRevision, state: { ...common, health: 100, armour: 50 } });
    else if (mode === "driver") host.handle({ type: "vehicleState", inputRevision, state: { ...common, vehicleId: 5, streamGeneration: 1, health: 1000, playerHealth: 100, playerArmour: 50 } });
    else host.handle({ type: "passengerState", inputRevision, state: { ...common, vehicleId: 5, streamGeneration: 1, seat: 1, driveBy: true, additionalKey: 3, health: 100, armour: 50 } });
  };
  const seating = (mode: Mode) => {
    host.handle({ type: "localState", ...(initiallyHidden ? { inputRevision: 3 } : {}), state: { position: POSITION, health: 100, armour: 50 } });
    if (mode === "foot") return;
    rpc(164, StreamInVehicleCodec.encode!({ VehicleID: 5, ModelID: 560, Position: POSITION, Angle: 0, Colour1: 1, Colour2: 2, Interior: 0, Paintjob: 0, Health: 1000, DoorDamage: 0, PanelDamage: 0, LightDamage: 0, TyreDamage: 0, Siren: 0, Mods: new Array<number>(14).fill(0), BodyColour1: 0, BodyColour2: 0 }).toBytes());
    rpc(70, PutPlayerInVehicleCodec.encode!({ VehicleID: 5, SeatID: mode === "driver" ? 0 : 1 }).toBytes());
  };
  return { host, packets, rpcs, rpc, primary, arm, seating, tick: () => { harness.advance(80); context.mock.timers.tick(80); } };
}

describe("real worker input availability and late publication ordering", () => {
  describe("negative cases", () => {
    for (const mode of ["foot", "driver", "passenger"] as const) test(`${mode}: unavailable late intent neutralized and old epochs cannot overwrite resumed cache`, async (context) => {
      const f = await hostFixture(context); f.seating(mode); f.arm(mode); f.tick();
      f.host.handle({ type: "inputAvailability", available: false, inputRevision: 1 }); f.tick();
      assert.equal(f.primary().state.Keys, 0);
      f.arm(mode, 1, 2454); f.tick(); assert.equal(f.primary().state.Keys, 0); assert.equal(f.primary().state.Position.x, 2454);
      f.host.handle({ type: "inputAvailability", available: true, inputRevision: 2 });
      f.arm(mode, 1, 9999); f.arm(mode, undefined, 9998); f.tick();
      assert.equal(f.primary().state.Keys, 0); assert.equal(f.primary().state.Position.x, 2454, "old/unstamped epoch cannot replace accepted physical cache");
      f.arm(mode, 2, 2455, 8); f.tick(); assert.equal(f.primary().state.Keys, 8); assert.equal(f.primary().state.Position.x, 2455);
    });
    test("RPC14/66 overrides hidden driver cache, RPC71 remains authoritative and zero does not invent death", async (context) => {
      const f = await hostFixture(context); f.seating("driver"); f.arm("driver");
      f.host.handle({ type: "inputAvailability", available: false, inputRevision: 1 });
      f.rpc(14, SetPlayerHealthCodec.encode!({ Health: 66.75 }).toBytes()); f.rpc(66, SetPlayerArmourCodec.encode!({ Armour: 12.5 }).toBytes());
      f.arm("driver", 1); f.tick(); assert.deepEqual(f.primary().vitals, { x: 66, y: 12 }); assert.equal(f.primary().state.Keys, 0);
      f.rpc(71, new Uint8Array()); f.arm("driver", 1); f.tick(); assert.equal(f.primary().id, 207); assert.deepEqual(f.primary().vitals, { x: 66, y: 12 });
      assert.equal(f.rpcs.filter((r) => r.id === 154).length, 0);
      f.rpc(14, SetPlayerHealthCodec.encode!({ Health: 0 }).toBytes()); f.tick(); assert.equal(f.primary().vitals.x, 0); assert.equal(f.rpcs.filter((r) => r.id === 53).length, 0);
    });
    test("late aim/bullet/enter/exit epochs cannot resurrect intent; committed damage remains allowed", async (context) => {
      const f = await hostFixture(context); f.arm("foot"); f.host.handle({ type: "aimSync", state: AIM });
      f.host.handle({ type: "inputAvailability", available: false, inputRevision: 1 });
      const release = f.packets.filter((p) => p.id === 203).at(-1)!;
      assert.equal(PlayerAimSyncCodec.decode!(new BitStream(release.bytes))!.CamMode, 4);
      const before = f.packets.length, rpcsBefore = f.rpcs.length;
      f.host.handle({ type: "bulletSync", inputRevision: 1, shot: { hitType: 0, hitId: 0, origin: POSITION, hitPos: { ...POSITION, y: -1600 }, offset: { x: 0, y: 1, z: 0 }, weapon: 22 } });
      f.host.handle({ type: "enterVehicle", inputRevision: 1, vehicleId: 5, passenger: false });
      f.host.handle({ type: "exitVehicle", inputRevision: 1, vehicleId: 5 });
      f.host.handle({ type: "reportDamage", report: { taking: true, playerId: 9, damage: 8.25, weaponId: 22, bodypart: 3 } });
      assert.equal(f.packets.slice(before).filter((p) => p.id === 206).length, 0); assert.deepEqual(f.rpcs.slice(rpcsBefore).map((r) => r.id), [115]);
      f.host.handle({ type: "inputAvailability", available: true, inputRevision: 2 }); f.host.handle({ type: "aimSync", inputRevision: 1, state: AIM }); f.tick();
      assert.equal(f.packets.filter((p) => p.id === 203).length, 2, "no cached/replayed aim after resume");
    });
  });
  describe("positive cases", () => {
    test("hidden availability arriving before asynchronous connect is applied to the new session", async (context) => {
      const f = await hostFixture(context, true); f.arm("foot", 3); f.tick(); assert.equal(f.primary().state.Keys, 0);
      f.host.handle({ type: "inputAvailability", available: true, inputRevision: 4 }); f.tick(); assert.equal(f.primary().state.Keys, 0);
      f.arm("foot", 4, 2454, 8); f.tick(); assert.equal(f.primary().state.Keys, 8);
    });
    test("facade persists hidden availability across reconnect and advances the publication epoch", () => {
      const posted: MainToWorkerMessage[] = [];
      const worker: WorkerLike = { postMessage: (message) => { assert.ok(isMainToWorkerMessage(message)); posted.push(message); }, addEventListener: () => {}, terminate: () => {} };
      const client = new SampWorkerClient({ createWorker: () => worker });
      try {
        client.setInputAvailable(false);
        const connect = { url: "ws://127.0.0.1:8765", host: "127.0.0.1", port: 7777, name: "availability" };
        client.connect(connect); const first = posted.findLast((m) => m.type === "inputAvailability")!;
        assert.equal(first.available, false); client.disconnect(); client.connect(connect);
        const second = posted.findLast((m) => m.type === "inputAvailability")!; assert.equal(second.available, false); assert.ok(second.inputRevision > first.inputRevision);
        client.setLocalState({ position: POSITION, keys: 8 }); const last = posted.at(-1)!; assert.equal(last.type, "localState"); assert.ok("inputRevision" in last); assert.equal(last.inputRevision, second.inputRevision);
      } finally { client.dispose(); }
    });
  });
});
