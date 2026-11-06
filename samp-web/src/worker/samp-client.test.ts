/**
 * SampWorkerClient (main-thread facade) tests, run against the REAL worker
 * host (createWorkerHost) through a paired fake worker: facade postMessage ->
 * isMainToWorkerMessage -> host.handle, host post -> facade message listener,
 * synchronously (message order is what matters; a real worker only adds a
 * macrotask hop).  Only the datagram transport is faked — Node has no Worker.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import type { ChatMessage, ClassInfo, RemoteUpdate, TextdrawEvent, WorldStateEvent } from "../client/samp-session.js";
import type { Transport } from "../raknet/transport.js";
import { classSpawnSignature, createWorkerHost, playersSignature, type WorkerHost, type WorkerHostDeps } from "./samp-worker.js";
import { isMainToWorkerMessage, type WorkerToMainMessage } from "./protocol.js";
import { SampWorkerClient, type WorkerLike } from "./samp-client.js";
import { RakNetClient, type UserMessageHandler } from "../raknet/client.js";
import { encodeRpcPayload, ID_RPC } from "../raknet/protocol.js";
import {
  PlayerInitCodec,
  PlayerRequestClassResponseCodec,
  PlayerRequestSpawnResponseCodec,
  SetPlayerArmourCodec,
  SetPlayerHealthCodec,
  SetSpawnInfoCodec,
  SetPlayerFightingStyleCodec,
  PlayerQuitCodec,
  PlayerStreamInCodec,
  PlayerStreamOutCodec,
} from "../netcode/index.js";

/**
 * Fake worker wired to the real host both ways. Records everything the main
 * thread posts and everything the host posts back; messages failing the
 * protocol guard land in `dropped` instead of reaching the host.
 */
class PairedWorker implements WorkerLike {
  readonly posted: unknown[] = [];
  readonly fromHost: WorkerToMainMessage[] = [];
  readonly dropped: unknown[] = [];
  private listeners: Array<(event: { data: unknown }) => void> = [];
  private host: WorkerHost;

  constructor(deps: WorkerHostDeps = {}) {
    this.host = createWorkerHost((message) => {
      this.fromHost.push(message);
      for (const listener of [...this.listeners]) listener({ data: message });
    }, deps);
  }

  addEventListener(_type: "message", listener: (event: { data: unknown }) => void): void {
    this.listeners.push(listener);
  }

  postMessage(message: unknown): void {
    this.posted.push(message);
    if (isMainToWorkerMessage(message)) this.host.handle(message);
    else this.dropped.push(message);
  }

  terminate(): void {
    this.listeners = [];
    this.host.dispose();
  }
}

/** Transport whose bridge-open future the test controls; no RakNet traffic ever flows. */
class ControlledTransport implements Transport {
  readonly mtu = 1500;
  closeCount = 0;
  private receiveCb: ((bytes: Uint8Array, addr: string) => void) | null = null;
  private pending: { resolve: () => void; reject: (error: Error) => void } | null = null;
  readonly opened = new Promise<void>((resolve, reject) => {
    this.pending = { resolve, reject };
  });

  /** Unblock the host's `await opened` with success. */
  open(): void {
    this.pending?.resolve();
  }

  /** Unblock the host's `await opened` with a failure. */
  fail(error: Error): void {
    this.pending?.reject(error);
  }

  close(): void {
    this.closeCount++;
  }

  onReceive(cb: (bytes: Uint8Array, addr: string) => void): void {
    this.receiveCb = cb;
  }

  send(_bytes: Uint8Array): void {
    /* unused: the handshake never starts in these tests */
  }
}

/** Client + paired real host; each connect gets a fresh controlled transport. */
function paired(): { client: SampWorkerClient; worker: PairedWorker; transports: ControlledTransport[] } {
  const transports: ControlledTransport[] = [];
  const worker = new PairedWorker({
    createTransport: () => {
      const transport = new ControlledTransport();
      transports.push(transport);
      return transport;
    },
  });
  return { client: new SampWorkerClient({ createWorker: () => worker }), worker, transports };
}

const CONNECT = {
  url: "ws://127.0.0.1:8765/?target=127.0.0.1:7777",
  host: "127.0.0.1",
  port: 7777,
  name: "tester",
};

/** Let pending microtasks (the host's async connect continuations) run. */
function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

test("facade posts exactly the protocol messages; the host guard accepts them all", () => {
  const { client, worker } = paired();
  client.connect({ ...CONNECT });
  client.setLocalState({ position: { x: 1, y: 2, z: 3 } });
  client.setVehicleState({ vehicleId: 5, position: { x: 1, y: 2, z: 3 } });
  client.sendAimSync({
    camMode: 4,
    camFront: { x: 0, y: 1, z: 0 },
    camPos: { x: 0, y: 0, z: 2 },
    aimZ: 1.5,
    zoomWeaponState: 0x41,
    aspectRatio: 178,
  });
  client.sendBulletSync({
    hitType: 0,
    hitId: 0,
    origin: { x: 0, y: 0, z: 1 },
    hitPos: { x: 0, y: 5, z: 1 },
    offset: { x: 0, y: 1, z: 0 },
    weapon: 24,
  });
  client.chat("hello");
  client.respondDialog(1, 1, "Bravo");
  client.sendPickUp(9);
  client.reportDamage({ taking: true, playerId: 3, damage: 8.25, weaponId: 24, bodypart: 3 });
  client.clearDeathAttribution();
  client.sendEnterVehicle(12, false);
  client.sendExitVehicle(12);
  client.disconnect();
  client.dispose();

  assert.deepEqual(
    worker.posted.map((message) => (message as { type: string }).type),
    [
      "connect",
      "inputAvailability",
      "localState",
      "vehicleState",
      "aimSync",
      "bulletSync",
      "chat",
      "dialogResponse",
      "pickUp",
      "reportDamage",
      "clearDeathAttribution",
      "enterVehicle",
      "exitVehicle",
      "disconnect",
    ],
  );
  assert.deepEqual(
    worker.posted.find((message) => (message as { type: string }).type === "reportDamage"),
    { type: "reportDamage", report: { taking: true, playerId: 3, damage: 8.25, weaponId: 24, bodypart: 3 } },
  );
  assert.deepEqual(
    worker.posted.find((message) => (message as { type: string }).type === "pickUp"),
    { type: "pickUp", pickupId: 9 },
  );
  assert.deepEqual(worker.dropped, []); // every facade message passed isMainToWorkerMessage
});

test("lifecycle: connect -> connecting, bridge failure -> closed + done, disconnect stays clean", async () => {
  const { client, worker, transports } = paired();

  client.connect({ ...CONNECT });
  assert.equal(client.status().connection, "connecting");
  assert.equal(client.status().detail, "");

  transports[0].fail(new Error("ECONNREFUSED"));
  await flush(); // the host's `await opened` rejection lands
  assert.equal(transports[0].closeCount, 1); // fail-fast closes the bridge socket
  assert.equal(client.status().connection, "closed");
  assert.match(client.status().detail, /bridge unreachable \(ECONNREFUSED\)/);
  assert.ok(worker.fromHost.some((message) => message.type === "done"), "teardown posts done");

  client.disconnect();
  assert.equal(client.status().connection, "closed");
  assert.equal(client.status().detail, "disconnected");
  client.dispose();
});

test("stale generation: a late-opened bridge after disconnect must not resurrect the connection", async () => {
  const { client, worker, transports } = paired();

  client.connect({ ...CONNECT }); // generation 1, bridge still opening
  assert.equal(client.status().connection, "connecting");
  client.disconnect(); // generation 2 supersedes it; no raknet yet -> done immediately
  assert.equal(client.status().detail, "disconnected");
  const doneCountAfterDisconnect = worker.fromHost.filter((message) => message.type === "done").length;
  assert.equal(doneCountAfterDisconnect, 1);

  transports[0].open(); // the superseded connect continuation now runs
  await flush();
  // Gen check bails out: transport closed, no session, no status flip, no new done.
  assert.equal(transports[0].closeCount, 1);
  assert.equal(client.status().connection, "closed");
  assert.equal(client.status().detail, "disconnected");
  assert.equal(worker.fromHost.filter((message) => message.type === "done").length, 1);
  client.dispose();
});

test("stale generation: a late-failing bridge after disconnect must not overwrite the status", async () => {
  const { client, worker, transports } = paired();

  client.connect({ ...CONNECT });
  client.disconnect(); // supersede before the bridge answers
  transports[0].fail(new Error("late failure"));
  await flush(); // the catch path checks the generation first and returns

  assert.equal(client.status().connection, "closed");
  assert.equal(client.status().detail, "disconnected"); // NOT "bridge unreachable (late failure)"
  assert.equal(transports[0].closeCount, 1, "disconnect closes a pending bridge immediately"); // cancellation already closed the pending bridge
  assert.equal(worker.fromHost.filter((message) => message.type === "done").length, 1);
  client.dispose();
});

test("worker->main events drive status, chat, remote updates and the pool snapshots", () => {
  const chat: ChatMessage[] = [];
  const updates: RemoteUpdate[] = [];
  /** Scripted worker: no host; the test pushes worker->main messages directly. */
  let push: (message: unknown) => void = () => {};
  const scripted: WorkerLike = {
    postMessage: () => {},
    terminate: () => {},
    addEventListener: (_type, listener) => {
      push = (message: unknown) => listener({ data: message });
    },
  };
  const client = new SampWorkerClient({ createWorker: () => scripted });
  const offChat = client.onChat((message) => chat.push(message));
  client.onRemoteUpdate((update) => updates.push(update));

  client.connect({ ...CONNECT }); // lazily wires the listener
  push({ type: "state", state: { connection: "online", detail: "", session: "spawned", players: 1 } });
  assert.equal(client.status().connection, "online");
  assert.equal(client.status().players, 1);

  push({ type: "event", name: "chat", payload: { color: 0xffffffff, text: "hi" } });
  push({ type: "event", name: "remoteUpdate", payload: { type: "foot", playerId: 3, data: {} } });
  assert.deepEqual(chat, [{ color: 0xffffffff, text: "hi" }]);
  assert.equal(updates.length, 1);
  const incoming: RemoteUpdate = {
    type: "incomingBullet", playerId: 3, receivedAtMs: 1700000000123,
    data: {
      PlayerID: 3, HitType: 1, HitID: 7, WeaponID: 22,
      Origin: { x: 1, y: 2, z: 3 }, HitPos: { x: 4, y: 5, z: 6 }, Offset: { x: 0, y: 0, z: 0 },
    },
  };
  push({ type: "event", name: "remoteUpdate", payload: incoming });
  assert.deepEqual(updates[1], incoming, "network receipt timestamp must survive worker-to-main forwarding unchanged");
  const vehicleIncoming: RemoteUpdate = {
    type: "incomingVehicleBullet", playerId: 3, vehicleId: 5, receivedAtMs: 1700000000124,
    data: { ...incoming.data, HitType: 2, HitID: 5 },
  };
  push({ type: "event", name: "remoteUpdate", payload: vehicleIncoming });
  assert.deepEqual(updates[2], vehicleIncoming, "driver candidate identity and network timestamp survive worker forwarding");
  offChat();
  push({ type: "event", name: "chat", payload: { color: 0, text: "unsubscribed" } });
  assert.equal(chat.length, 1);

  push({ type: "event", name: "players", payload: [{ id: 3, name: "bob", isNpc: false }] });
  push({ type: "event", name: "vehicles", payload: [{ VehicleID: 7, ModelID: 411, Health: 1000, Colour1: 0, Colour2: 0 }] });
  push({ type: "event", name: "localSeating", payload: { seat: 0, vehicleId: 7 } });
  push({ type: "event", name: "init", payload: { UserName: "srv" } });
  push({ type: "event", name: "classSpawn", payload: { model: 0, position: { x: 0, y: 0, z: 0 }, zAngle: 0 } });
  push({ type: "done" });
  assert.equal(client.players().length, 1);
  assert.equal(client.players()[0]?.name, "bob");
  assert.ok(client.vehiclesOf().has(7));
  assert.deepEqual(client.localSeatingOf(), { seat: 0, vehicleId: 7 });
  assert.ok(client.init() !== null);
  assert.ok(client.classSpawn() !== null);

  // A close from the server side resets the session-derived snapshots.
  push({ type: "state", state: { connection: "closed", detail: "kicked", session: "", players: 0 } });
  assert.equal(client.status().detail, "kicked");
  assert.equal(client.vehiclesOf().size, 0);
  assert.equal(client.localSeatingOf(), null);
  assert.equal(client.init(), null);
  assert.equal(client.classSpawn(), null);
});

test("accepted-hit attribution option is forwarded unchanged and guarded as an optional boolean", () => {
  const { client, worker } = paired();
  client.connect({ ...CONNECT, acceptedHitAttribution: true });
  const connect = worker.posted.find((message) => (message as { type: string }).type === "connect");
  assert.deepEqual(connect, { type: "connect", ...CONNECT, acceptedHitAttribution: true });
  assert.equal(isMainToWorkerMessage({ type: "connect", ...CONNECT, acceptedHitAttribution: "true" }), false);
  assert.equal(isMainToWorkerMessage({ type: "connect", ...CONNECT, acceptedHitAttribution: false }), true);
  assert.equal(isMainToWorkerMessage({ type: "connect", ...CONNECT }), true);
  client.dispose();
});

test("onPlayers fires per players event with the score/ping enrichment and unsubscribes", () => {
  let push: (message: unknown) => void = () => {};
  const scripted: WorkerLike = {
    postMessage: () => {},
    terminate: () => {},
    addEventListener: (_type, listener) => {
      push = (message: unknown) => listener({ data: message });
    },
  };
  const client = new SampWorkerClient({ createWorker: () => scripted });
  const snapshots: Array<Array<{ id: number; score?: number; ping?: number }>> = [];
  const off = client.onPlayers((players) => snapshots.push(players.map(({ id, score, ping }) => ({ id, score, ping }))));

  client.connect({ ...CONNECT });
  push({
    type: "event",
    name: "players",
    payload: [
      { id: 3, name: "bob", isNpc: false },
      { id: 7, name: "me", isNpc: false },
    ],
  });
  push({
    type: "event",
    name: "players",
    payload: [
      { id: 3, name: "bob", isNpc: false, score: 5, ping: 42 },
      { id: 7, name: "me", isNpc: false, score: 0, ping: 13 },
    ],
  });
  assert.deepEqual(snapshots, [
    [
      { id: 3, score: undefined, ping: undefined },
      { id: 7, score: undefined, ping: undefined },
    ],
    [
      { id: 3, score: 5, ping: 42 },
      { id: 7, score: 0, ping: 13 },
    ],
  ]);
  // The mirrored snapshot carries the enrichment too.
  assert.equal(client.players()[0]?.score, 5);
  assert.equal(client.players()[0]?.ping, 42);

  off();
  push({ type: "event", name: "players", payload: [{ id: 3, name: "bob", isNpc: false, score: 6, ping: 50 }] });
  assert.equal(snapshots.length, 2);
  client.dispose();
});

test("dialog events drive onDialog + currentDialog(); a close resets the snapshot", () => {
  let push: (message: unknown) => void = () => {};
  const scripted: WorkerLike = {
    postMessage: () => {},
    terminate: () => {},
    addEventListener: (_type, listener) => {
      push = (message: unknown) => listener({ data: message });
    },
  };
  const client = new SampWorkerClient({ createWorker: () => scripted });
  const seen: Array<number | null> = []; // dialog IDs (null = closed)
  const off = client.onDialog((dialog) => seen.push(dialog === null ? null : dialog.ID));
  assert.equal(client.currentDialog(), null); // none open before any event

  client.connect({ ...CONNECT });
  const list = {
    ID: 5,
    Style: 2,
    Title: "Pick a car",
    FirstButton: "Pick",
    SecondButton: "Close",
    Body: "Alpha\nBravo\nCharlie",
  };
  push({ type: "event", name: "dialog", payload: list });
  assert.deepEqual(seen, [5]);
  assert.deepEqual(client.currentDialog(), list); // snapshot mirrors the event

  push({ type: "event", name: "dialog", payload: null }); // answered or ID -1
  assert.deepEqual(seen, [5, null]);
  assert.equal(client.currentDialog(), null);

  push({ type: "event", name: "dialog", payload: list });
  off();
  push({ type: "event", name: "dialog", payload: null });
  assert.deepEqual(seen, [5, null, 5]); // unsubscribed: the close never fired

  // A dropped dialog (server close) resets the mirrored snapshot too.
  push({ type: "event", name: "dialog", payload: list });
  push({ type: "state", state: { connection: "closed", detail: "kicked", session: "", players: 0 } });
  assert.equal(client.currentDialog(), null);
  client.dispose();
});

test("money events drive onMoney + moneyOf(); deathDrop rides init; a close resets", () => {
  let push: (message: unknown) => void = () => {};
  const scripted: WorkerLike = {
    postMessage: () => {},
    terminate: () => {},
    addEventListener: (_type, listener) => {
      push = (message: unknown) => listener({ data: message });
    },
  };
  const client = new SampWorkerClient({ createWorker: () => scripted });
  assert.equal(client.moneyOf(), 0); // offline default
  assert.equal(client.deathDropAmount(), 0);
  const seen: number[] = [];
  const off = client.onMoney((total) => seen.push(total));

  client.connect({ ...CONNECT });
  push({ type: "event", name: "init", payload: { SetDeathDropAmount: 12345 } });
  assert.equal(client.deathDropAmount(), 12345);

  push({ type: "event", name: "money", payload: 0 }); // the post-PlayerInit seed
  push({ type: "event", name: "money", payload: 1000 }); // RPC 18 GivePlayerMoney
  push({ type: "event", name: "money", payload: 750 }); // negative delta
  assert.deepEqual(seen, [0, 1000, 750]);
  assert.equal(client.moneyOf(), 750); // snapshot mirrors the last event

  off();
  push({ type: "event", name: "money", payload: 0 }); // RPC 20 reset, unheard
  assert.deepEqual(seen, [0, 1000, 750]);
  assert.equal(client.moneyOf(), 0); // the snapshot still tracks

  // A server close resets the money snapshot (and the init-derived death drop).
  push({ type: "state", state: { connection: "closed", detail: "kicked", session: "", players: 0 } });
  assert.equal(client.moneyOf(), 0);
  assert.equal(client.deathDropAmount(), 0);
  client.dispose();
});

test("playerEffect preserves spawn then script-vitals order and unsubscribes cleanly", () => {
  let push: (message: unknown) => void = () => {};
  const scripted: WorkerLike = {
    postMessage: () => {},
    terminate: () => {},
    addEventListener: (_type, listener) => {
      push = (message: unknown) => listener({ data: message });
    },
  };
  const client = new SampWorkerClient({ createWorker: () => scripted });
  const seen: Array<Record<string, unknown>> = [];
  const off = client.onPlayerEffect((effect) => seen.push({ ...effect }));

  client.connect({ ...CONNECT });
  push({ type: "event", name: "playerEffect", payload: { kind: "spawn", life: 1 } });
  push({ type: "event", name: "playerEffect", payload: { kind: "health", health: 42.75 } });
  push({ type: "event", name: "playerEffect", payload: { kind: "armour", armour: 77.5 } });
  push({ type: "event", name: "playerEffect", payload: { kind: "weapon", weapon: 24, ammo: 123 } });
  assert.deepEqual(seen, [
    { kind: "spawn", life: 1 },
    { kind: "health", health: 42.75 },
    { kind: "armour", armour: 77.5 },
    { kind: "weapon", weapon: 24, ammo: 123 },
  ]);
  push({ type: "event", name: "playerEffect", payload: { kind: "spawn", life: 2 } });
  push({ type: "event", name: "playerEffect", payload: { kind: "health", health: 50 } });
  push({ type: "event", name: "playerEffect", payload: { kind: "armour", armour: 25 } });
  assert.deepEqual(seen.slice(-3), [
    { kind: "spawn", life: 2 }, { kind: "health", health: 50 }, { kind: "armour", armour: 25 },
  ]);

  off();
  push({ type: "event", name: "playerEffect", payload: { kind: "health", health: 1 } });
  assert.equal(seen.length, 7);
  client.dispose();
});

test("real worker host seeds spawn placement and status before ordered script vitals without polling", async (context) => {
  // Only the transport handshake is replaced. RPC envelopes, session handlers,
  // worker publication and the main-thread facade run their production paths.
  context.mock.method(RakNetClient.prototype, "connect", async () => ({
    playerIndex: 7, token: 42, externalIp: 0, externalPort: 7777,
  }));
  let incoming: UserMessageHandler = () => assert.fail("session did not subscribe");
  context.mock.method(RakNetClient.prototype, "onUserMessage", (cb: UserMessageHandler) => { incoming = cb; });
  const { client, worker, transports } = paired();
  context.after(() => client.dispose());
  client.connect({ ...CONNECT });
  transports[0].open();
  await flush();
  function rpc(id: number, body: Uint8Array): void {
    incoming(ID_RPC, encodeRpcPayload(id, body).subarray(1), 2);
  }
  const effects: Array<Record<string, unknown>> = [];
  client.onPlayerEffect((effect) => {
    if (effect.kind === "spawn") {
      assert.equal(client.init()?.PlayerID, 7, "own player id is already published");
      assert.equal(client.status().session, "spawned");
      assert.equal(client.classSpawn()?.position.x, effect.life === 1 ? 10 : 40);
    }
    effects.push({ ...effect });
  });
  rpc(139, PlayerInitCodec.encode!({
    EnableZoneNames: false, UsePlayerPedAnims: false, AllowInteriorWeapons: false,
    UseLimitGlobalChatRadius: false, LimitGlobalChatRadius: 200, EnableStuntBonus: false,
    SetNameTagDrawDistance: 70, DisableInteriorEnterExits: false, DisableNameTagLOS: false,
    ManualVehicleEngineAndLights: false, SetSpawnInfoCount: 5, PlayerID: 7,
    ShowNameTags: true, ShowPlayerMarkers: 1, SetWorldTime: 12, SetWeather: 1,
    SetGravity: 0.008, LanMode: false, SetDeathDropAmount: 0, Instagib: false,
    OnFootRate: 40, InCarRate: 40, WeaponRate: 30, Multiplier: 10,
    LagCompensation: 1, ServerName: "dev", VehicleModels: new Uint8Array(212),
    EnableVehicleFriendlyFire: 0,
  }).toBytes());
  rpc(128, PlayerRequestClassResponseCodec.encode!({
    Selectable: 1, TeamID: 255, ModelID: 7, CustomModelID: 0, Unknown1: 0,
    Spawn: { x: 10, y: 20, z: 30 }, ZAngle: 90,
    Weapons: [24, 0, 0], Ammos: [50, 0, 0], IsDL: false,
  }).toBytes());
  rpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes());
  rpc(14, SetPlayerHealthCodec.encode!({ Health: 50 }).toBytes());
  rpc(66, SetPlayerArmourCodec.encode!({ Armour: 25 }).toBytes());
  assert.deepEqual(effects, [
    { kind: "spawn", life: 1 }, { kind: "health", health: 50 }, { kind: "armour", armour: 25 },
  ]);

  // A scripted spawn can replace its class between polls, too.
  rpc(68, SetSpawnInfoCodec.encode!({
    TeamID: 255, ModelID: 46, CustomModelID: 0, Unknown1: 0,
    Spawn: { x: 40, y: 50, z: 60 }, ZAngle: 0,
    Weapons: [24, 0, 0], Ammos: [50, 0, 0], isDL: false,
  }).toBytes());
  rpc(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 2 }).toBytes());
  rpc(14, SetPlayerHealthCodec.encode!({ Health: 50 }).toBytes());
  rpc(66, SetPlayerArmourCodec.encode!({ Armour: 25 }).toBytes());
  assert.deepEqual(effects.slice(-3), [
    { kind: "spawn", life: 2 }, { kind: "health", health: 50 }, { kind: "armour", armour: 25 },
  ]);
  const lastSpawn = worker.fromHost.findLastIndex((message) =>
    message.type === "event" && message.name === "playerEffect" && message.payload.kind === "spawn");
  const placement = worker.fromHost.findLastIndex((message) => message.type === "event" && message.name === "classSpawn");
  assert.ok(placement < lastSpawn, "fresh placement precedes the life callback");
});

test("textdraw events (RPC 134/135/105) drive onTextdraw and unsubscribe cleanly", () => {
  let push: (message: unknown) => void = () => {};
  const scripted: WorkerLike = {
    postMessage: () => {},
    terminate: () => {},
    addEventListener: (_type, listener) => {
      push = (message: unknown) => listener({ data: message });
    },
  };
  const client = new SampWorkerClient({ createWorker: () => scripted });
  const seen: TextdrawEvent[] = [];
  const off = client.onTextdraw((event) => seen.push(event));

  client.connect({ ...CONNECT });
  const show: TextdrawEvent = {
    type: "show",
    data: {
      PlayerTextDraw: false,
      TextDrawID: 12,
      UseBox: false,
      Alignment: 2,
      Proportional: true,
      LetterSize: { x: 0.5, y: 1 },
      LetterColour: { a: 255, b: 52, g: 22, r: 156 },
      TextSize: { x: 200, y: 20 },
      BoxColour: { a: 128, b: 0, g: 0, r: 0 },
      Shadow: 1,
      Outline: 2,
      BackgroundColour: { a: 255, b: 0, g: 0, r: 0 },
      Style: 2,
      Selectable: false,
      Position: { x: 500, y: 150 },
      Model: 0,
      Rotation: { x: 0, y: 0, z: 0 },
      Zoom: 1,
      Color1: -1,
      Color2: -1,
      Text: "DERBY PROOF",
    },
  };
  push({ type: "event", name: "textdraw", payload: show });
  push({ type: "event", name: "textdraw", payload: { type: "setString", data: { PlayerTextDraw: false, TextDrawID: 12, Text: "CHANGED 7" } } });
  push({ type: "event", name: "textdraw", payload: { type: "hide", data: { PlayerTextDraw: false, TextDrawID: 12 } } });
  assert.deepEqual(seen, [
    show,
    { type: "setString", data: { PlayerTextDraw: false, TextDrawID: 12, Text: "CHANGED 7" } },
    { type: "hide", data: { PlayerTextDraw: false, TextDrawID: 12 } },
  ]);

  off();
  push({ type: "event", name: "textdraw", payload: { type: "hide", data: { PlayerTextDraw: true, TextDrawID: 3 } } });
  assert.equal(seen.length, 3);
  client.dispose();
});

test("worldState events drive onWorldState + the value accessors; a close resets them", () => {
  let push: (message: unknown) => void = () => {};
  const scripted: WorkerLike = {
    postMessage: () => {},
    terminate: () => {},
    addEventListener: (_type, listener) => {
      push = (message: unknown) => listener({ data: message });
    },
  };
  const client = new SampWorkerClient({ createWorker: () => scripted });
  const seen: WorldStateEvent[] = [];
  const off = client.onWorldState((state) => seen.push(state));

  client.connect({ ...CONNECT });
  // The PlayerInit seed + the live RPCs, as the worker host posts them.
  push({ type: "event", name: "worldState", payload: { kind: "weather", weather: 18 } });
  push({ type: "event", name: "worldState", payload: { kind: "worldTime", minutes: 1200 } });
  push({ type: "event", name: "worldState", payload: { kind: "gravity", gravity: 0.008 } });
  push({ type: "event", name: "worldState", payload: { kind: "weather", weather: 8 } });
  push({ type: "event", name: "worldState", payload: { kind: "interior", interior: 7 } });
  push({ type: "event", name: "worldState", payload: { kind: "position", position: { x: 1, y: 2, z: 3 } } });
  assert.deepEqual(seen.map((state) => state.kind), [
    "weather",
    "worldTime",
    "gravity",
    "weather",
    "interior",
    "position",
  ]);
  assert.equal(client.weatherOf(), 8);
  assert.equal(client.worldTimeOf(), 1200);
  assert.equal(client.interiorOf(), 7);
  assert.equal(client.gravityOf(), 0.008);

  off();
  push({ type: "event", name: "worldState", payload: { kind: "weather", weather: 2 } });
  assert.equal(seen.length, 6, "unsubscribed");
  assert.equal(client.weatherOf(), 2, "the snapshot mirrors regardless of subscribers");

  push({ type: "state", state: { connection: "closed", detail: "kicked", session: "", players: 0 } });
  assert.equal(client.weatherOf(), 0);
  assert.equal(client.worldTimeOf(), 0);
  assert.equal(client.interiorOf(), 0);
  assert.equal(client.gravityOf(), 0.008, "SA default");
  client.dispose();
});

test("requestClass/requestSpawn post the commands; the host guard accepts them", () => {
  const { client, worker } = paired();
  client.connect({ ...CONNECT, classSelection: true });
  client.requestClass(4);
  client.requestSpawn();

  assert.deepEqual(
    worker.posted.filter((message) => ["requestClass", "requestSpawn"].includes((message as { type: string }).type)),
    [{ type: "requestClass", id: 4 }, { type: "requestSpawn" }],
  );
  assert.deepEqual(worker.dropped, []); // both commands passed isMainToWorkerMessage
  client.dispose();
});

test("classInfo events drive onClassInfo + classInfoOf; a close resets the snapshot", () => {
  let push: (message: unknown) => void = () => {};
  const scripted: WorkerLike = {
    postMessage: () => {},
    terminate: () => {},
    addEventListener: (_type, listener) => {
      push = (message: unknown) => listener({ data: message });
    },
  };
  const client = new SampWorkerClient({ createWorker: () => scripted });
  const infos: ClassInfo[] = [];
  const off = client.onClassInfo((info) => infos.push(info));

  // AUTO mode connect (default): status may pass through classSelection, but the
  // facade must not report "selecting" — the mode flag gates it.
  client.connect({ ...CONNECT });
  push({ type: "state", state: { connection: "online", detail: "", session: "classSelection", players: 0 } });
  assert.equal(client.isSelectingClass(), false);

  push({
    type: "event",
    name: "classInfo",
    payload: {
      classId: 0,
      Selectable: 1,
      TeamID: 255,
      ModelID: 7,
      CustomModelID: 0,
      Unknown1: 0,
      Spawn: { x: 2495, y: -1675, z: 13.4 },
      ZAngle: 1.57,
      Weapons: [24, 0, 0],
      Ammos: [123, 0, 0],
      IsDL: false,
    },
  });
  assert.equal(infos.length, 1);
  assert.equal(infos[0]!.classId, 0);
  assert.equal(infos[0]!.ModelID, 7);
  assert.equal(client.classInfoOf()?.classId, 0);

  off();
  push({ type: "event", name: "classInfo", payload: { ...infos[0]!, classId: 1, ModelID: 46 } });
  assert.equal(infos.length, 1, "unsubscribed");
  assert.equal(client.classInfoOf()?.ModelID, 46, "the snapshot mirrors regardless of subscribers");

  push({ type: "state", state: { connection: "closed", detail: "kicked", session: "", players: 0 } });
  assert.equal(client.classInfoOf(), null);
  client.dispose();
});

test("manual mode + classSelection status drives isSelectingClass through the spawn", () => {
  let push: (message: unknown) => void = () => {};
  const scripted: WorkerLike = {
    postMessage: () => {},
    terminate: () => {},
    addEventListener: (_type, listener) => {
      push = (message: unknown) => listener({ data: message });
    },
  };
  const client = new SampWorkerClient({ createWorker: () => scripted });
  client.connect({ ...CONNECT, classSelection: true });
  push({ type: "state", state: { connection: "online", detail: "", session: "init", players: 0 } });
  assert.equal(client.isSelectingClass(), false);
  push({ type: "state", state: { connection: "online", detail: "", session: "classSelection", players: 0 } });
  assert.equal(client.isSelectingClass(), true);
  push({ type: "state", state: { connection: "online", detail: "", session: "spawnRequested", players: 0 } });
  assert.equal(client.isSelectingClass(), false);
  push({ type: "state", state: { connection: "online", detail: "", session: "spawned", players: 0 } });
  assert.equal(client.isSelectingClass(), false, "a server-forced spawn hides the panel");
  client.dispose();
});

test("marker events drive the buses + snapshots (labels/zones/checkpoints/icons/drops); a close resets", () => {
  let push: (message: unknown) => void = () => {};
  const scripted: WorkerLike = {
    postMessage: () => {},
    terminate: () => {},
    addEventListener: (_type, listener) => {
      push = (message: unknown) => listener({ data: message });
    },
  };
  const client = new SampWorkerClient({ createWorker: () => scripted });
  const labels: string[] = [];
  const zones: string[] = [];
  const checkpoints: string[] = [];
  const icons: string[] = [];
  client.onTextLabel((event) => labels.push(event.type));
  client.onGangZone((event) => zones.push(event.type));
  client.onCheckpoint((event) => checkpoints.push(event.type));
  client.onMapIcon((event) => icons.push(event.type));
  client.connect({ ...CONNECT });

  const label = {
    PlayerTextLabel: false,
    TextLabelID: 3,
    Col: { r: 0, g: 255, b: 0, a: 0xaa },
    Position: { x: 1, y: 2, z: 3 },
    DrawDistance: 200,
    LOS: true,
    PlayerAttachID: 0xffff,
    VehicleAttachID: 0xffff,
    Text: "hi",
  };
  push({ type: "event", name: "textLabel", payload: { type: "show", data: label } });
  push({ type: "event", name: "textLabel", payload: { type: "hide", data: { PlayerTextLabel: false, TextLabelID: 3 } } });
  assert.deepEqual(labels, ["show", "hide"]);

  const zoneShow = { ID: 9, Min: { x: 0, y: 0 }, Max: { x: 40, y: 40 }, Col: { r: 255, g: 0, b: 0, a: 0x80 } };
  push({ type: "event", name: "gangZone", payload: { type: "show", data: zoneShow } });
  push({ type: "event", name: "gangZone", payload: { type: "flash", data: { ID: 9, Col: { r: 0, g: 0, b: 255, a: 0x80 } } } });
  assert.equal(client.gangZonesOf().get(9)?.FlashColor?.b, 255, "flash tracked in the snapshot");
  push({ type: "event", name: "gangZone", payload: { type: "stopFlash", data: { ID: 9 } } });
  assert.equal(client.gangZonesOf().get(9)?.FlashColor, null);
  push({ type: "event", name: "gangZone", payload: { type: "hide", data: { ID: 9 } } });
  assert.deepEqual(zones, ["show", "flash", "stopFlash", "hide"]);
  assert.equal(client.gangZonesOf().size, 0);

  push({ type: "event", name: "checkpoint", payload: { type: "set", data: { position: { x: 1, y: 2, z: 3 }, size: 5 } } });
  push({ type: "event", name: "checkpoint", payload: { type: "setRace", data: { type: 0, position: { x: 1, y: 2, z: 3 }, nextPosition: { x: 2, y: 2, z: 3 }, size: 6 } } });
  assert.equal(client.checkpoint()?.size, 5);
  assert.equal(client.raceCheckpoint()?.size, 6);
  push({ type: "event", name: "checkpoint", payload: { type: "disable" } });
  push({ type: "event", name: "checkpoint", payload: { type: "disableRace" } });
  assert.deepEqual(checkpoints, ["set", "setRace", "disable", "disableRace"]);
  assert.equal(client.checkpoint(), null);
  assert.equal(client.raceCheckpoint(), null);

  push({ type: "event", name: "mapIcon", payload: { type: "set", data: { IconID: 1, Pos: { x: 9, y: 9, z: 3 }, Type: 12, Col: { r: 255, g: 0, b: 0, a: 255 }, Style: 0 } } });
  assert.equal(client.mapIconsOf().get(1)?.Type, 12);
  push({ type: "event", name: "mapIcon", payload: { type: "remove", data: { IconID: 1 } } });
  assert.deepEqual(icons, ["set", "remove"]);
  assert.equal(client.mapIconsOf().size, 0);

  push({ type: "event", name: "deathDrops", payload: [{ id: 1, playerId: 5, position: { x: 1, y: 2, z: 3 }, amount: 5000 }] });
  assert.equal(client.deathDropsOf().get(1)?.amount, 5000);

  push({ type: "state", state: { connection: "closed", detail: "kicked", session: "", players: 0 } });
  assert.equal(client.textLabelsOf().size, 0);
  assert.equal(client.deathDropsOf().size, 0);
  client.dispose();
});

test("unoccupiedState/trailerState post the commands; the host guard accepts them", () => {
  const { client, worker } = paired();
  client.connect({ ...CONNECT });
  client.setUnoccupiedVehicleState({ position: { x: 1, y: 2, z: 3 }, vehicleId: 9, velocity: { x: 4, y: 0, z: 0 } });
  client.setTrailerState({ position: { x: 1, y: 2, z: 3 }, vehicleId: 10 });
  client.setUnoccupiedVehicleState(null);
  client.setTrailerState(null);

  assert.deepEqual(
    worker.posted
      .filter((message) => ["unoccupiedState", "trailerState"].includes((message as { type: string }).type))
      .map((message) => (message as { type: string }).type),
    ["unoccupiedState", "trailerState", "unoccupiedState", "trailerState"],
  );
  const first = worker.posted.find((message) => (message as { type: string }).type === "unoccupiedState") as {
    state: { vehicleId: number };
  };
  assert.equal(first.state.vehicleId, 9);
  const stop = worker.posted.filter((message) => (message as { type: string; state: null | unknown }).type === "unoccupiedState").at(-1) as {
    state: null | unknown;
  };
  assert.equal(stop.state, null);
  assert.deepEqual(worker.dropped, []); // both commands passed isMainToWorkerMessage
  client.dispose();
});

// ---------------------------------------------------------------------------
// M5-10 session half A: the new buses ride the worker verbatim, the tracked
// camera/spectate/environment mirrors follow, the setWeaponSlots command
// passes the guard, classSpawn re-posts on change, and a second connect is
// ignored while one is live (facade/worker status desync fix).
// ---------------------------------------------------------------------------
import type { CameraEvent, SpectateEvent } from "../client/samp-session.js";

test("M5-10: setWeaponSlots posts the command; the host guard accepts it and rejects a malformed one", () => {
  const { client, worker } = paired();
  client.connect({ ...CONNECT });
  client.setWeaponSlots({ targetPlayer: 0xffff, targetActor: 0xffff, slots: [{ slot: 2, id: 24, ammo: 50 }] });
  const posted = worker.posted.find((message) => (message as { type: string }).type === "setWeaponSlots");
  assert.deepEqual(posted, {
    type: "setWeaponSlots",
    update: { targetPlayer: 0xffff, targetActor: 0xffff, slots: [{ slot: 2, id: 24, ammo: 50 }] },
  });
  assert.deepEqual(worker.dropped, []);
  assert.equal(isMainToWorkerMessage({ type: "setWeaponSlots", update: { targetPlayer: 1 } }), false, "slots array required");
  client.dispose();
});

test("M5-10: gameText/sound/deathMessage/chatBubble/animation/audioStream events drive their buses and unsubscribe", () => {
  let push: (message: unknown) => void = () => {};
  const scripted: WorkerLike = {
    postMessage: () => {},
    terminate: () => {},
    addEventListener: (_type, listener) => {
      push = (message: unknown) => listener({ data: message });
    },
  };
  const client = new SampWorkerClient({ createWorker: () => scripted });
  const seen: string[] = [];
  const offs = [
    client.onGameText((event) => seen.push(`gt:${event.Style}:${event.Text}`)),
    client.onSound((event) => seen.push(`snd:${event.SoundID}`)),
    client.onDeathMessage((event) => seen.push(`dm:${event.PlayerID}:${event.reason}`)),
    client.onChatBubble((event) => seen.push(`bub:${event.PlayerID}:${event.Text}`)),
    client.onAnimation((event) => seen.push(event.type === "apply" ? `anim:${event.data.Anim.name}` : `animclear:${event.playerId}`)),
    client.onAudioStream((event) => seen.push(event.type === "play" ? `stream:${event.data.URL}` : "streamoff")),
  ];
  client.connect({ ...CONNECT });
  push({ type: "event", name: "gameText", payload: { Style: 3, Time: 3000, Text: "~r~X" } });
  push({ type: "event", name: "sound", payload: { SoundID: 1057, Position: { x: 0, y: 0, z: 0 } } });
  push({ type: "event", name: "deathMessage", payload: { HasKiller: true, KillerID: 1, PlayerID: 2, reason: 24 } });
  push({ type: "event", name: "chatBubble", payload: { PlayerID: 2, Col: { r: 1, g: 2, b: 3, a: 4 }, DrawDistance: 50, ExpireTime: 5000, Text: "yo" } });
  push({ type: "event", name: "animation", payload: { type: "apply", data: { PlayerID: 2, Anim: { lib: "DANCING", name: "DAN_Down_A", delta: 4.1, loop: true, lockX: false, lockY: false, freeze: false, time: 0 } } } });
  push({ type: "event", name: "animation", payload: { type: "clear", playerId: 2 } });
  push({ type: "event", name: "audioStream", payload: { type: "play", data: { URL: "http://x", Position: { x: 0, y: 0, z: 0 }, Distance: 50, Usepos: false } } });
  push({ type: "event", name: "audioStream", payload: { type: "stop" } });
  assert.deepEqual(seen, ["gt:3:~r~X", "snd:1057", "dm:2:24", "bub:2:yo", "anim:DAN_Down_A", "animclear:2", "stream:http://x", "streamoff"]);
  for (const off of offs) off();
  push({ type: "event", name: "sound", payload: { SoundID: 1, Position: { x: 0, y: 0, z: 0 } } });
  assert.equal(seen.length, 8);
  client.dispose();
});

test("M5-10: camera/spectate/environment events drive the buses + tracked mirrors; a close resets them", () => {
  let push: (message: unknown) => void = () => {};
  const scripted: WorkerLike = {
    postMessage: () => {},
    terminate: () => {},
    addEventListener: (_type, listener) => {
      push = (message: unknown) => listener({ data: message });
    },
  };
  const client = new SampWorkerClient({ createWorker: () => scripted });
  const cameras: CameraEvent[] = [];
  const spectates: SpectateEvent[] = [];
  client.onCamera((event) => cameras.push(event));
  client.onSpectate((event) => spectates.push(event));
  client.connect({ ...CONNECT });

  push({ type: "event", name: "camera", payload: { type: "position", data: { Pos: { x: 1, y: 2, z: 3 } } } });
  push({ type: "event", name: "camera", payload: { type: "lookAt", data: { Pos: { x: 4, y: 5, z: 6 }, CutType: 2 } } });
  push({ type: "event", name: "camera", payload: { type: "interpolate", data: { PosSet: false, From: { x: 0, y: 0, z: 0 }, To: { x: 9, y: 9, z: 9 }, Time: 1000, Cut: 1 } } });
  push({ type: "event", name: "camera", payload: { type: "attachToObject", data: { ObjectID: 12 } } });
  assert.deepEqual(client.cameraOf().position, { Pos: { x: 1, y: 2, z: 3 } });
  assert.equal(client.cameraOf().lookAt?.CutType, 2);
  assert.equal(client.cameraOf().interpolateLookAt?.To.x, 9);
  assert.equal(client.cameraOf().interpolatePosition, null);
  assert.equal(client.cameraOf().attachedObject, 12);
  push({ type: "event", name: "camera", payload: { type: "behindPlayer" } });
  assert.deepEqual(client.cameraOf(), { position: null, lookAt: null, interpolatePosition: null, interpolateLookAt: null, attachedObject: null });
  assert.equal(cameras.length, 5);

  push({ type: "event", name: "spectate", payload: { type: "toggle", enabled: true } });
  push({ type: "event", name: "spectate", payload: { type: "player", data: { PlayerID: 3, SpecCamMode: 1 } } });
  assert.deepEqual(client.spectatingOf(), { enabled: true, target: { kind: "player", playerId: 3, mode: 1 } });
  push({ type: "event", name: "spectate", payload: { type: "vehicle", data: { VehicleID: 9, SpecCamMode: 3 } } });
  assert.deepEqual(client.spectatingOf().target, { kind: "vehicle", vehicleId: 9, mode: 3 });
  push({ type: "event", name: "spectate", payload: { type: "toggle", enabled: false } });
  assert.deepEqual(client.spectatingOf(), { enabled: false, target: null });
  assert.equal(spectates.length, 4);

  push({ type: "event", name: "worldState", payload: { kind: "virtualWorld", worldId: 5 } });
  push({ type: "event", name: "worldState", payload: { kind: "worldBounds", bounds: { x: 500, y: -500, z: 600, w: -600 } } });
  push({ type: "event", name: "worldState", payload: { kind: "clock", shown: true } });
  push({ type: "event", name: "worldState", payload: { kind: "widescreen", enabled: true } });
  assert.equal(client.virtualWorldOf(), 5);
  assert.deepEqual(client.worldBoundsOf(), { x: 500, y: -500, z: 600, w: -600 });
  assert.equal(client.clockShownOf(), true);
  assert.equal(client.widescreenOf(), true);

  push({ type: "event", name: "camera", payload: { type: "position", data: { Pos: { x: 1, y: 2, z: 3 } } } });
  push({ type: "event", name: "spectate", payload: { type: "toggle", enabled: true } });
  push({ type: "state", state: { connection: "closed", detail: "bye", session: "", players: 0 } });
  assert.equal(client.cameraOf().position, null, "close resets the camera");
  assert.equal(client.spectatingOf().enabled, false, "close resets spectate");
  assert.equal(client.virtualWorldOf(), 0);
  assert.deepEqual(client.worldBoundsOf(), { x: 20000, y: -20000, z: 20000, w: -20000 });
  assert.equal(client.clockShownOf(), false);
  client.dispose();
});

test("M5-10: a second connect while connecting/online is ignored (no phantom status, no mirror wipe)", () => {
  const { client, worker } = paired();
  client.connect({ ...CONNECT });
  assert.equal(client.status().connection, "connecting");
  client.connect({ ...CONNECT, name: "second" });
  assert.equal(worker.posted.filter((message) => (message as { type: string }).type === "connect").length, 1, "the worker saw one connect");
  client.disconnect();
  assert.equal(client.status().connection, "closed");
  client.connect({ ...CONNECT, name: "third" });
  assert.equal(worker.posted.filter((message) => (message as { type: string }).type === "connect").length, 2, "connect works again after disconnect");
  client.dispose();
});

test("M5-10: the host's change signatures — classSpawn re-posts on every change; players tracks team/name/nametag", () => {
  const spawn = { model: 7, position: { x: 1, y: 2, z: 3 }, zAngle: 90 };
  assert.equal(classSpawnSignature(null), "", "nothing to post before the class response");
  assert.notEqual(classSpawnSignature(spawn), classSpawnSignature({ ...spawn, model: 101 }), "RPC 68/153 model change re-posts");
  assert.notEqual(classSpawnSignature(spawn), classSpawnSignature({ ...spawn, position: { x: 9, y: 2, z: 3 } }), "RPC 68 position change re-posts");
  assert.equal(classSpawnSignature(spawn), classSpawnSignature({ ...spawn }), "an identical spawn does not re-post");

  const row = { id: 3, name: "bob", isNpc: false, color: 1, skin: 7, score: 0, ping: 10 };
  const base = playersSignature([row]);
  assert.notEqual(playersSignature([{ ...row, team: 2 }]), base, "RPC 69 team");
  assert.notEqual(playersSignature([{ ...row, name: "robert" }]), base, "RPC 11 name");
  assert.notEqual(playersSignature([{ ...row, nametagHidden: true }]), base, "RPC 80 nametag");
  assert.equal(playersSignature([{ ...row }]), base);
});

// ---------------------------------------------------------------------------
// M5-10 (session half B): passengerState / vehicleDeath commands, the
// vehicleEvent + actor buses, the actors / removedBuildings / attachedObjects
// mirrors, the patched vehicle snapshot signature, the denial reason.
// ---------------------------------------------------------------------------
import { vehiclesSignatureOf } from "./samp-worker.js";
import type { RemoteVehicle } from "../client/samp-session.js";

test("M5-10b: setPassengerState / reportVehicleDeath post the commands; the host guard accepts them and rejects malformed ones", () => {
  const { client, worker } = paired();
  client.connect({ ...CONNECT });
  const seat = { vehicleId: 5, seat: 1, position: { x: 1, y: 2, z: 3 }, driveBy: true, weapon: 24 };
  client.setPassengerState(seat);
  client.setPassengerState(null);
  client.reportVehicleDeath(5);
  const posted = worker.posted.filter((message) => ["passengerState", "vehicleDeath"].includes((message as { type: string }).type));
  assert.deepEqual(posted, [
    { type: "passengerState", state: seat, inputRevision: 1 },
    { type: "passengerState", state: null, inputRevision: 1 },
    { type: "vehicleDeath", vehicleId: 5 },
  ]);
  assert.deepEqual(worker.dropped, []);
  assert.equal(isMainToWorkerMessage({ type: "passengerState", state: { vehicleId: 5, position: { x: 0, y: 0, z: 0 } } }), false, "seat required");
  assert.equal(isMainToWorkerMessage({ type: "passengerState", state: { vehicleId: 5, seat: 1 } }), false, "position required");
  assert.equal(isMainToWorkerMessage({ type: "vehicleDeath" }), false, "vehicleId required");
  client.dispose();
});

test("M5-10b: vehicleEvent / actor events drive the buses + the actor mirror; worldEvent feeds removedBuildings / attachedObjects; a close resets them", () => {
  let push: (message: unknown) => void = () => {};
  const scripted: WorkerLike = {
    postMessage: () => {},
    terminate: () => {},
    addEventListener: (_type, listener) => {
      push = (message: unknown) => listener({ data: message });
    },
  };
  const client = new SampWorkerClient({ createWorker: () => scripted });
  const seen: string[] = [];
  const offVehicle = client.onVehicleEvent((event) => seen.push(`veh:${event.type}`));
  const offActor = client.onActor((event) => seen.push(`actor:${event.type}`));
  client.connect({ ...CONNECT });
  push({ type: "event", name: "vehicleEvent", payload: { type: "health", data: { VehicleID: 5, health: 300 } } });
  push({ type: "event", name: "vehicleEvent", payload: { type: "velocity", data: { Type: 0, Velocity: { x: 0, y: 0, z: 1 } } } });
  const show = { ActorID: 3, SkinID: 101, CustomSkin: 0, Position: { x: 1, y: 2, z: 3 }, Angle: 90, Health: 100, Invulnerable: true, isDL: false };
  push({ type: "event", name: "actor", payload: { type: "show", data: show } });
  push({ type: "event", name: "actor", payload: { type: "position", data: { ActorID: 3, Pos: { x: 4, y: 5, z: 6 } } } });
  push({ type: "event", name: "actor", payload: { type: "facingAngle", data: { ActorID: 3, Angle: 45 } } });
  push({ type: "event", name: "actor", payload: { type: "health", data: { ActorID: 3, Health: 50 } } });
  const anim = { delta: 4.1, loop: true, lockX: false, lockY: false, freeze: false, time: 0, lib: "DANCING", name: "DAN_Down_A" };
  push({ type: "event", name: "actor", payload: { type: "animation", data: { ActorID: 3, Anim: anim } } });
  assert.deepEqual(client.actorsOf().get(3), { ...show, Position: { x: 4, y: 5, z: 6 }, Angle: 45, Health: 50, Animation: anim });
  push({ type: "event", name: "actor", payload: { type: "clearAnimations", data: { ActorID: 3 } } });
  assert.equal(client.actorsOf().get(3)!.Animation, null);
  push({ type: "event", name: "actor", payload: { type: "hide", data: { ActorID: 3 } } });
  assert.equal(client.actorsOf().size, 0);
  assert.deepEqual(seen, ["veh:health", "veh:velocity", "actor:show", "actor:position", "actor:facingAngle", "actor:health", "actor:animation", "actor:clearAnimations", "actor:hide"]);

  push({ type: "event", name: "worldEvent", payload: { type: "removeBuilding", data: { ModelID: 615, Position: { x: 0, y: 0, z: 0 }, Radius: 250 } } });
  const slot = { model: 19487, bone: 2, offset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 }, colour1: { r: 0, g: 0, b: 0, a: 0 }, colour2: { r: 0, g: 0, b: 0, a: 0 } };
  push({ type: "event", name: "worldEvent", payload: { type: "attachedObject", data: { PlayerID: 9, Index: 0, Create: true, AttachmentData: slot } } });
  push({ type: "event", name: "worldEvent", payload: { type: "attachedObject", data: { PlayerID: 9, Index: 1, Create: true, AttachmentData: slot } } });
  push({ type: "event", name: "worldEvent", payload: { type: "attachedObject", data: { PlayerID: 9, Index: 0, Create: false, AttachmentData: slot } } });
  assert.equal(client.removedBuildingsOf().length, 1);
  assert.deepEqual([...client.attachedObjectsOf().keys()], ["9:1"]);
  push({ type: "event", name: "vehicles", payload: [{ VehicleID: 7, ModelID: 411, Health: 300, Plate: "X", Params: { engine: 1 } }] });
  assert.equal(client.vehiclesOf().get(7)?.Plate, "X");
  assert.equal(client.vehiclesOf().get(7)?.Params?.engine, 1);
  push({ type: "state", state: { connection: "closed", detail: "server denied: bad name or name in use", session: "denied", players: 0, denied: "bad name or name in use" } });
  assert.equal(client.deniedReasonOf(), "bad name or name in use");
  assert.equal(client.status().detail, "server denied: bad name or name in use");
  assert.equal(client.actorsOf().size, 0);
  assert.equal(client.removedBuildingsOf().length, 0);
  assert.equal(client.attachedObjectsOf().size, 0);
  offVehicle();
  offActor();
  push({ type: "event", name: "vehicleEvent", payload: { type: "health", data: { VehicleID: 5, health: 1 } } });
  push({ type: "event", name: "actor", payload: { type: "show", data: show } });
  assert.equal(seen.length, 9);
  client.connect({ ...CONNECT });
  assert.equal(client.deniedReasonOf(), null, "a new connect clears the denial");
  client.dispose();
});

test("M5-10b: the vehicles snapshot signature re-posts on every script patch (health/position/angle/interior/damage/mods/plate/params)", () => {
  const vehicle: RemoteVehicle = {
    VehicleID: 5, ModelID: 495, Position: { x: 1, y: 2, z: 3 }, Angle: 90, Colour1: 1, Colour2: 2, Interior: 0, Paintjob: 0, Health: 1000,
    DoorDamage: 0, PanelDamage: 0, LightDamage: 0, TyreDamage: 0, Siren: 0, Mods: new Array(14).fill(0), BodyColour1: 0, BodyColour2: 0,
  };
  const base = vehiclesSignatureOf([vehicle]);
  assert.equal(vehiclesSignatureOf([{ ...vehicle }]), base, "an identical pool does not re-post");
  assert.notEqual(vehiclesSignatureOf([{ ...vehicle, StreamGeneration: 2 }]), base, "same-id same-model replacement must re-post even at an identical pose");
  assert.notEqual(vehiclesSignatureOf([{ ...vehicle, Health: 300 }]), base, "RPC 147");
  assert.notEqual(vehiclesSignatureOf([{ ...vehicle, Position: { x: 1, y: 2, z: 9 } }]), base, "RPC 159");
  assert.notEqual(vehiclesSignatureOf([{ ...vehicle, Angle: 91 }]), base, "RPC 160");
  assert.notEqual(vehiclesSignatureOf([{ ...vehicle, Interior: 3 }]), base, "RPC 65");
  assert.notEqual(vehiclesSignatureOf([{ ...vehicle, TyreDamage: 4 }]), base, "RPC 106");
  assert.notEqual(vehiclesSignatureOf([{ ...vehicle, Mods: [1010, ...new Array(13).fill(0)] }]), base, "RPC 57");
  assert.notEqual(vehiclesSignatureOf([{ ...vehicle, Plate: "ABC" }]), base, "RPC 123");
  assert.notEqual(vehiclesSignatureOf([{ ...vehicle, Params: { engine: 1, lights: 0, alarm: -1, doors: -1, bonnet: -1, boot: -1, objective: -1, siren: -1, doorDriver: -1, doorPassenger: -1, doorBackLeft: -1, doorBackRight: -1, windowDriver: -1, windowPassenger: -1, windowBackLeft: -1, windowBackRight: -1 } }]), base, "RPC 24");
  assert.notEqual(vehiclesSignatureOf([]), base, "RPC 165");
});

test("clearServerPlacement posts the clearPlacement command; the host guard accepts it", () => {
  const { client, worker } = paired();
  client.connect({ ...CONNECT });
  client.clearServerPlacement();

  assert.deepEqual(
    worker.posted.filter((message) => (message as { type: string }).type === "clearPlacement"),
    [{ type: "clearPlacement" }],
  );
  assert.deepEqual(worker.dropped, []);
  client.dispose();
});


describe("fighting style worker retention", () => {
  describe("negative cases", () => {
    test("disconnect/closed/reconnect clear mirrors and discard a disposed worker", () => {
      let push: (data: unknown) => void = () => {};
      const client = new SampWorkerClient({ createWorker: () => ({
        postMessage: () => {}, terminate: () => {},
        addEventListener: (_type, listener) => { push = (data) => listener({ data }); },
      }) });
      client.connect({ ...CONNECT });
      const retired = push;
      push({ type: "event", name: "playerEffect", payload: { kind: "fightingStyle", playerId: 7, style: 255 } });
      assert.equal(client.fightingStyleOf(7), 255);
      client.disconnect();
      assert.equal(client.fightingStyleOf(7), null);
      client.dispose();
      client.connect({ ...CONNECT });
      retired({ type: "event", name: "playerEffect", payload: { kind: "fightingStyle", playerId: 7, style: 6 } });
      assert.equal(client.fightingStyleOf(7), null);
      push({ type: "event", name: "playerEffect", payload: { kind: "fightingStyle", playerId: 3, style: 0 } });
      push({ type: "state", state: { connection: "closed", detail: "server closed", session: "", players: 0 } });
      assert.equal(client.fightingStyleOf(3), null);
      client.dispose();
    });
  });

  describe("positive cases", () => {
    test("real worker host forwards RPC89 and stream lifetimes before facade callbacks without polling", async (context) => {
      context.mock.method(RakNetClient.prototype, "connect", async () => ({
        playerIndex: 7, token: 42, externalIp: 0, externalPort: 7777,
      }));
      let incoming: UserMessageHandler = () => assert.fail("session did not subscribe");
      context.mock.method(RakNetClient.prototype, "onUserMessage", (cb: UserMessageHandler) => { incoming = cb; });
      const { client, worker, transports } = paired();
      context.after(() => client.dispose());
      client.connect({ ...CONNECT }); transports[0].open(); await flush();
      const rpc = (id: number, body: Uint8Array): void => incoming(ID_RPC, encodeRpcPayload(id, body).subarray(1), 2);
      const seen: Array<number | null> = [];
      client.onRemoteUpdate((update) => {
        if (update.type === "streamIn") assert.equal(client.fightingStyleOf(update.playerId), update.data.FightingStyle);
      });
      const off = client.onPlayerEffect((effect) => {
        if (effect.kind === "fightingStyle") {
          assert.equal(client.fightingStyleOf(effect.playerId), effect.style);
          seen.push(effect.style);
        }
      });
      rpc(89, SetPlayerFightingStyleCodec.encode!({ PlayerID: 3, Style: 255 }).toBytes());
      rpc(163, PlayerStreamOutCodec.encode!({ PlayerID: 3 }).toBytes());
      rpc(32, PlayerStreamInCodec.encode!({
        PlayerID: 3, Team: 2, Skin: 101, Pos: { x: 10, y: 20, z: 30 }, Angle: 270,
        Col: { r: 255, g: 0, b: 0, a: 255 }, FightingStyle: 5, SkillLevel: new Array(11).fill(999), isDL: false,
      }).toBytes());
      assert.equal(client.fightingStyleOf(3), 5, "RPC32 mirror does not need the pool polling timer");
      rpc(89, SetPlayerFightingStyleCodec.encode!({ PlayerID: 3, Style: 0 }).toBytes());
      rpc(138, PlayerQuitCodec.encode!({ PlayerID: 3, Reason: 1 }).toBytes());
      assert.deepEqual(seen, [255, null, 0, null]);
      assert.equal(client.fightingStyleOf(3), null);
      assert.equal(worker.fromHost.filter((message) => message.type === "event" && message.name === "playerEffect").length, 4);
      off();
      rpc(89, SetPlayerFightingStyleCodec.encode!({ PlayerID: 7, Style: 6 }).toBytes());
      assert.equal(client.fightingStyleOf(7), 6);
      assert.deepEqual(seen, [255, null, 0, null]);
      client.disconnect();
      assert.equal(client.fightingStyleOf(7), null);
    });

    test("PlayerInit seeds normal4 while preserving an earlier explicit style", () => {
      let push: (data: unknown) => void = () => {};
      const client = new SampWorkerClient({ createWorker: () => ({
        postMessage: () => {}, terminate: () => {},
        addEventListener: (_type, listener) => { push = (data) => listener({ data }); },
      }) });
      client.connect({ ...CONNECT });
      push({ type: "event", name: "init", payload: { PlayerID: 7 } });
      assert.equal(client.fightingStyleOf(7), 4);
      push({ type: "event", name: "playerEffect", payload: { kind: "fightingStyle", playerId: 7, style: 255 } });
      push({ type: "event", name: "init", payload: { PlayerID: 7 } });
      assert.equal(client.fightingStyleOf(7), 255);
      client.dispose();
    });
  });
});
