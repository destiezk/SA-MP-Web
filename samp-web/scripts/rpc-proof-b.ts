/**
 * M5-10 (session half B) RPC-coverage proof — two headless clients through
 * the WS bridge, no browser, against the real derby gamemode:
 *
 * - OUTGOING PASSENGER SYNC (packet 211): after /dbseat (RPC 70 seat 1) A
 *   streams 211 for 3 s; the derby's `/state` oracle (GetPlayerState) must
 *   read PLAYER_STATE_PASSENGER (3) throughout, no `[pstate] … passenger -> 1`
 *   flip may appear, B must receive A's 211 relays; then A stops the 211 and
 *   the first 207 must flip the server to ONFOOT within ~1 s (`[pstate]` =
 *   the negative control — open.mp's foot handler sets OnFoot unconditionally).
 * - VEHICLE RPCs on A's derby car while A drives it (packet 200 stream like
 *   proof:vehicles2): /vhp /vvel /vparams /vplate /vdmg /vint /vmod /vang
 *   /vpos → the decoded `onVehicleEvent` on A (and on B for the broadcasts —
 *   91 SetVehicleVelocity goes to the DRIVER only) + the patched `vehicles`
 *   pool entry (`Health === 300` after /vhp 300, …) + the `[rpc]` oracles.
 * - RPC 26/154 broadcasts: A's real sendEnterVehicle / sendExitVehicle land on
 *   B as `enterVehicle` / `exitVehicle` remote updates.
 * - /vkill: SetVehicleHealth 0 → A reports RPC 136 VehicleDeath → `[vdeath]`
 *   (OnVehicleDeath) once A leaves the car.
 * - ACTORS (/actor /actorpos /actorhp /actoranim /actorh) on both clients +
 *   the tracked `actorsOf()` record.
 * - WORLD: /boom (RPC 79 on both), /rmbuilding (43 + removedBuildingsOf),
 *   /attach (113 create + remove, attachedObjectsOf), /objmat (84 on a player
 *   object + objectMaterialsOf).
 * - RPC 130: a third client with A's nick is denied with reason 2 ("bad name
 *   or name in use") — the reason name the facade's auto-retry must stop on.
 *
 * Requirements: bridge (:8765), omp-server with the recompiled derby.amx,
 * local docker CLI for the oracle.
 *
 * Usage (from samp-web/): npx tsx scripts/rpc-proof-b.ts [bridgeUrl]
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  type ActorEvent,
  type LocalPlayerState,
  type RemoteUpdate,
  SampSession,
  type SampWire,
  type VehicleEvent,
  type WorldEvent,
} from "../src/client/samp-session.js";
import { RakNetWire } from "../src/client/raknet-wire.js";
import { passengerSeatId } from "../src/mp-sync/incoming-passenger.js";
import { RakNetClient } from "../src/raknet/client.js";
import { WebSocketTransport } from "../src/raknet/websocket-transport.js";

const execFileAsync = promisify(execFile);

const bridgeUrl = process.argv[2] ?? "ws://127.0.0.1:8765/?target=127.0.0.1:7777";
const url = new URL(bridgeUrl);
const target = url.searchParams.get("target")?.match(/^([^:]+):(\d+)$/);
if (!target) {
  throw new Error(`bridge URL must carry ?target=host:port (got "${bridgeUrl}")`);
}
const [, host, portText] = target;
const port = Number(portText);

function log(tag: string, ...args: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 23)}] [${tag}]`, ...args);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Wire proxy counting outgoing packets by id (211 while seated, 207 otherwise). */
class CountingWire implements SampWire {
  readonly packets = new Map<number, number>();

  constructor(private readonly inner: SampWire) {}

  sendRpc(rpcId: number, body: Uint8Array): void {
    this.inner.sendRpc(rpcId, body);
  }

  sendPacket(packetId: number, body: Uint8Array): void {
    this.packets.set(packetId, (this.packets.get(packetId) ?? 0) + 1);
    this.inner.sendPacket(packetId, body);
  }

  onRpc(cb: (rpcId: number, body: Uint8Array) => void): void {
    this.inner.onRpc(cb);
  }

  onPacket(cb: (packetId: number, body: Uint8Array) => void): void {
    this.inner.onPacket(cb);
  }

  count(packetId: number): number {
    return this.packets.get(packetId) ?? 0;
  }
}

interface Probe {
  raknet: RakNetClient;
  session: SampSession;
  wire: CountingWire;
}

async function connectProbe(name: string, expect: "spawned" | "denied" = "spawned"): Promise<Probe> {
  const transport = new WebSocketTransport(bridgeUrl);
  await transport.opened;
  const raknet = new RakNetClient(transport);
  raknet.onClose((reason) => log(name, `RakNet closed: ${reason}`));
  const connected = await raknet.connect(host, port, { timeoutMs: 12_000 });
  const wire = new CountingWire(new RakNetWire(raknet));
  const session = new SampSession(wire, { name, token: connected.token, wastedRespawnMs: 800 });
  session.start();
  const deadline = Date.now() + 10_000;
  while (session.state !== "spawned" && session.state !== "denied" && Date.now() < deadline) {
    await sleep(100);
  }
  if (session.state !== expect) {
    throw new Error(`${name}: expected ${expect}, got state=${session.state} (denied reason: ${session.deniedReasonName()})`);
  }
  log(name, expect === "spawned" ? `spawned as playerId=${session.init?.PlayerID}` : `denied: ${session.deniedReasonName()}`);
  return { raknet, session, wire };
}

/** Wait until `poll` returns non-null; fails the proof on timeout. */
async function awaitFor<T>(what: string, poll: () => null | T | undefined, timeoutMs = 8_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const hit = poll();
    if (hit !== null && hit !== undefined) {
      return hit;
    }
    if (Date.now() > deadline) {
      throw new Error(`${what} never happened`);
    }
    await sleep(100);
  }
}

/** `docker logs` is read from the proof's start; each needle remembers how many matches it already consumed. */
const PROOF_SINCE = new Date(Date.now() - 1000).toISOString();
const consumedLines = new Map<string, number>();

async function dockerLogs(): Promise<string> {
  const { stdout } = await execFileAsync("docker", ["logs", "--since", PROOF_SINCE, "omp-server"], {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
}

/** Every log line (since the proof started) containing `needle`. */
async function logLines(needle: string): Promise<string[]> {
  return (await dockerLogs()).split("\n").filter((line) => line.includes(needle)).map((line) => line.trim());
}

/**
 * Poll `docker logs` until a NEW line with `needle` shows up — the N-th
 * occurrence after the ones earlier steps consumed (repeated commands such as
 * /state print identical oracle lines).
 */
async function awaitLogLine(needle: string, timeoutMs = 8_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  const skip = consumedLines.get(needle) ?? 0;
  let last = "";
  for (;;) {
    const stdout = await dockerLogs();
    const hits = stdout.split("\n").filter((line) => line.includes(needle));
    if (hits.length > skip) {
      consumedLines.set(needle, skip + 1);
      return hits[skip]!.trim();
    }
    last = stdout;
    if (Date.now() > deadline) {
      throw new Error(`"${needle}" (occurrence ${skip + 1}) never appeared in docker logs (last output:\n${last.slice(-600)})`);
    }
    await sleep(250);
  }
}

const num = (line: string, key: string): number => {
  const match = line.match(new RegExp(`${key}=(-?[\\d.]+)`));
  if (match === null) throw new Error(`no ${key} in "${line}"`);
  return Number(match[1]);
};

async function main(): Promise<void> {
  const suffix = Math.floor(Math.random() * 0xffff).toString(16);
  log("setup", `bridge=${bridgeUrl}`);
  const failures: string[] = [];
  const check = (ok: boolean, what: string): void => {
    if (!ok) failures.push(what);
  };

  const aName = `rbA${suffix}`;
  const a = await connectProbe(aName);
  const b = await connectProbe(`rbB${suffix}`);
  const aId = a.session.init?.PlayerID ?? -1;
  const bId = b.session.init?.PlayerID ?? -1;

  // --- collectors ---------------------------------------------------------
  const aVehicle: VehicleEvent[] = [];
  const bVehicle: VehicleEvent[] = [];
  const aActors: ActorEvent[] = [];
  const bActors: ActorEvent[] = [];
  const aWorld: WorldEvent[] = [];
  const bWorld: WorldEvent[] = [];
  const bUpdates: RemoteUpdate[] = [];
  a.session.onVehicleEvent((event) => aVehicle.push(event));
  b.session.onVehicleEvent((event) => bVehicle.push(event));
  a.session.onActor((event) => aActors.push(event));
  b.session.onActor((event) => bActors.push(event));
  a.session.onWorldEvent((event) => aWorld.push(event));
  b.session.onWorldEvent((event) => bWorld.push(event));
  b.session.onRemoteUpdate((update) => bUpdates.push(update));
  const lastOf = <K extends VehicleEvent["type"]>(events: VehicleEvent[], type: K): Extract<VehicleEvent, { type: K }> | null =>
    (events.filter((event) => event.type === type).at(-1) as Extract<VehicleEvent, { type: K }> | undefined) ?? null;

  // A's heartbeat (foot state); the derby's re-seat teleports (RPC 12) are applied like the renderer does.
  const home = a.session.classSpawn?.position ?? { x: -279.9, y: 2167.0, z: 106.7 };
  const aState: LocalPlayerState = { position: { ...home }, health: 100 };
  const beat = setInterval(() => a.session.setLocalState({ ...aState, position: { ...aState.position } }), 100);
  a.session.onWorldState((state) => {
    if (state.kind === "position") aState.position = { ...state.position };
  });
  const bBeat = setInterval(() => b.session.setLocalState({ position: b.session.classSpawn?.position ?? home, health: 100 }), 100);

  const seen = new Set<number>();
  b.session.onRemoteUpdate((update) => {
    if (update.type === "foot" || update.type === "vehicle" || update.type === "passenger") seen.add(update.playerId);
  });
  await awaitFor("B to see A's sync", () => (seen.has(aId) ? aId : null), 15_000);
  await awaitFor("A to see B in the pool", () => (a.session.players.has(bId) ? bId : null));

  // A's derby car: the spawn-time RPC 70 (seat 0) names it; both clients must stream it.
  const seat0 = await awaitFor("A's derby seat (RPC 70)", () => a.session.localSeating ?? null);
  const carId = seat0.vehicleId;
  const car = await awaitFor("A streams its derby car", () => a.session.vehicles.get(carId) ?? null);
  await awaitFor("B streams A's derby car", () => b.session.vehicles.get(carId) ?? null, 12_000);
  const carPos = { ...car.Position };
  log("car", `A's derby car ${carId} model ${car.ModelID} at ${carPos.x.toFixed(1)} ${carPos.y.toFixed(1)} ${carPos.z.toFixed(1)}`);

  const step = async (command: string, oracle: string): Promise<string> => {
    a.session.chat(command);
    const line = await awaitLogLine(oracle);
    log("oracle", line);
    return line;
  };

  // --- 1) RPC 26 broadcast + driving (packet 200) + the vehicle RPCs -------
  a.session.sendEnterVehicle(carId, false);
  log("oracle", await awaitLogLine(`[enter] ${aId} vehicle=${carId}`));
  const enter = await awaitFor("B's enterVehicle for A", () => bUpdates.find((u) => u.type === "enterVehicle" && u.playerId === aId) ?? null);
  check(enter.type === "enterVehicle" && enter.data.vehicleId === carId && enter.data.passenger === false, `B enterVehicle ${JSON.stringify(enter)}`);
  a.session.setVehicleState({ vehicleId: carId, position: { ...carPos }, health: 1000, playerHealth: 100 });
  await awaitFor("B's driver relays for A", () => bUpdates.find((u) => u.type === "vehicle" && u.playerId === aId && u.data.VehicleID === carId) ?? null);

  await step("/vhp 300", "[rpc] vhp ");
  await awaitFor("A health event", () => lastOf(aVehicle, "health"));
  check(lastOf(aVehicle, "health")?.data.health === 300 && lastOf(aVehicle, "health")?.data.VehicleID === carId, `147 decoded ${JSON.stringify(lastOf(aVehicle, "health"))}`);
  check(a.session.vehicles.get(carId)?.Health === 300, `A's pool Health patched: ${a.session.vehicles.get(carId)?.Health}`);
  await awaitFor("B health event", () => lastOf(bVehicle, "health"));
  check(b.session.vehicles.get(carId)?.Health === 300, `B's pool Health patched: ${b.session.vehicles.get(carId)?.Health}`);

  const vvel = await step("/vvel", "[rpc] vvel ");
  check(vvel.includes("driver=1"), `the server sees A as the driver (${vvel})`);
  await awaitFor("A velocity event", () => lastOf(aVehicle, "velocity"));
  const velocity = lastOf(aVehicle, "velocity")!;
  check(velocity.data.Type === 0 && Math.abs(velocity.data.Velocity.z - 0.3) < 1e-5, `91 decoded ${JSON.stringify(velocity.data)}`);
  check(lastOf(bVehicle, "velocity") === null, "91 goes to the driver only (B got none)");

  await step("/vparams", "[rpc] vparams ");
  const echoed = await awaitLogLine("[vparams] ");
  log("oracle", echoed);
  await awaitFor("A params event", () => lastOf(aVehicle, "params"));
  const params = lastOf(aVehicle, "params")!.data.params;
  check(params.engine === 1 && params.lights === 1 && params.alarm === 0 && params.doors === 1 && params.bonnet === 0 && params.boot === 1 && params.objective === 0, `24 decoded ${JSON.stringify(params)}`);
  check(num(echoed, "engine") === 1 && num(echoed, "boot") === 1, "GetVehicleParamsEx echoes the set params");
  check(a.session.vehicles.get(carId)?.Params?.engine === 1, "A's pool Params patched");

  await step("/vplate RPCB", "[rpc] vplate ");
  await awaitFor("A plate event", () => lastOf(aVehicle, "plate"));
  check(lastOf(aVehicle, "plate")?.data.plate === "RPCB", `123 decoded "${lastOf(aVehicle, "plate")?.data.plate}"`);
  check(a.session.vehicles.get(carId)?.Plate === "RPCB", "A's pool Plate patched");

  await step("/vdmg", "[rpc] vdmg ");
  await awaitFor("A damage event", () => lastOf(aVehicle, "damageStatus"));
  const damage = lastOf(aVehicle, "damageStatus")!.data;
  check(damage.PanelStatus === 0x11 && damage.DoorStatus === 0x22 && damage.LightStatus === 3 && damage.TyreStatus === 4, `106 decoded ${JSON.stringify(damage)}`);
  check(a.session.vehicles.get(carId)?.TyreDamage === 4 && a.session.vehicles.get(carId)?.PanelDamage === 0x11, "A's pool damage patched");

  await step("/vint 3", "[rpc] vint ");
  await awaitFor("A interior event", () => lastOf(aVehicle, "interior"));
  check(lastOf(aVehicle, "interior")?.data.InteriorID === 3 && a.session.vehicles.get(carId)?.Interior === 3, "65 decoded + pool Interior patched");

  await step("/vmod", "[rpc] vmod ");
  await awaitFor("A removeComponent event", () => lastOf(aVehicle, "removeComponent"));
  check(lastOf(aVehicle, "removeComponent")?.data.Component === 1010, `57 decoded ${JSON.stringify(lastOf(aVehicle, "removeComponent")?.data)}`);

  await step("/vang 45", "[rpc] vang ");
  await awaitFor("A zAngle event", () => lastOf(aVehicle, "zAngle"));
  check(Math.abs((lastOf(aVehicle, "zAngle")?.data.angle ?? 0) - 45) < 1e-4 && a.session.vehicles.get(carId)?.Angle === 45, "160 decoded (degrees) + pool Angle patched");

  const vpos = await step("/vpos", "[rpc] vpos ");
  await awaitFor("A position event", () => lastOf(aVehicle, "position"));
  const target = vpos.match(/to (-?[\d.]+) (-?[\d.]+) (-?[\d.]+)/);
  const position = lastOf(aVehicle, "position")!.data.position;
  check(target !== null && Math.abs(position.x - Number(target[1])) < 0.1 && Math.abs(position.x - (carPos.x + 5)) < 0.2, `159 decoded ${JSON.stringify(position)} (oracle ${vpos})`);
  check(a.session.vehicles.get(carId)?.Position.x === position.x, "A's pool Position patched");

  // The broadcasts reached B (the car is streamed for B); 91 did not.
  for (const type of ["params", "plate", "damageStatus", "interior", "removeComponent", "zAngle", "position"] as const) {
    check(lastOf(bVehicle, type) !== null, `B received the ${type} broadcast`);
  }
  check(bVehicle.every((event) => event.type === "velocity" || event.data.VehicleID === carId), "every B vehicle event names A's car");

  // RPC 154 broadcast: A's real exit announcement lands on B; then A leaves the car.
  a.session.sendExitVehicle(carId);
  log("oracle", await awaitLogLine(`[exit] ${aId} vehicle=${carId}`));
  const exit = await awaitFor("B's exitVehicle for A", () => bUpdates.find((u) => u.type === "exitVehicle" && u.playerId === aId) ?? null);
  check(exit.type === "exitVehicle" && exit.data.vehicleId === carId, `B exitVehicle ${JSON.stringify(exit)}`);
  a.session.setVehicleState(null);
  await sleep(400); // foot sync again (the derby re-seats on driver->on-foot; RPC 12 is applied above)

  // --- 2) OUTGOING PASSENGER SYNC (packet 211) ------------------------------
  // The seat is pushed the moment RPC 70 (seat > 0) lands — the renderer's
  // reaction — so no 207 leaks between the seating and the first 211.
  a.session.onLocalSeating((seating) => {
    if (seating !== null && seating.seat !== 0) {
      a.session.setPassengerState({ vehicleId: seating.vehicleId, seat: seating.seat, position: { ...carPos }, health: 100 });
    }
  });
  const flipsBefore = (await logLines(`[pstate] ${aId} passenger -> `)).length;
  await step("/dbseat", "[dbseat] ");
  const seated = await awaitFor("A's passenger seat (RPC 70 seat 1)", () => (a.session.localSeating !== null && a.session.localSeating.seat !== 0 ? a.session.localSeating : null));
  check(seated.vehicleId === carId, `seated in the derby car (${seated.vehicleId})`);
  check(a.session.passengerStateOf()?.seat === seated.seat, "the session streams the seat");
  const footAtSeat = a.wire.count(207);
  const relayAtSeat = a.wire.count(211);
  const states: number[] = [];
  for (let i = 0; i < 3; i++) {
    await sleep(1000);
    const line = await step("/state", `[state] ${aName} `);
    states.push(num(line, "state"));
    check(num(line, "vehicle") === carId && num(line, "seat") === seated.seat, `server seat record ${line}`);
  }
  check(states.every((state) => state === 3), `GetPlayerState held PLAYER_STATE_PASSENGER (3) for 3 s: ${states.join(",")}`);
  check(a.wire.count(207) === footAtSeat, `no 207 leaked while seated (${a.wire.count(207) - footAtSeat})`);
  check(a.wire.count(211) - relayAtSeat >= 50, `211s flowed at the in-car rate (${a.wire.count(211) - relayAtSeat} in 3 s)`);
  const flipsDuring = (await logLines(`[pstate] ${aId} passenger -> `)).length;
  check(flipsDuring === flipsBefore, `no PASSENGER -> * flip while 211 flowed (${flipsDuring - flipsBefore} flips)`);
  const relayed = bUpdates.filter((u) => u.type === "passenger" && u.playerId === aId);
  check(relayed.length > 0, `B received A's 211 relays (${relayed.length})`);
  const lastRelay = relayed.at(-1);
  if (lastRelay !== undefined && lastRelay.type === "passenger") {
    check(lastRelay.data.VehicleID === carId && passengerSeatId(lastRelay.data) === seated.seat, `relay carries vehicle ${lastRelay.data.VehicleID} seat ${passengerSeatId(lastRelay.data)}`);
  }
  // Negative control: stop the 211 — the next 207 un-seats us server-side.
  a.session.setPassengerState(null);
  const flip = await awaitLogLine(`[pstate] ${aId} passenger -> `, 3_000);
  log("oracle", flip);
  check(flip.endsWith("-> 1"), `the foot sync flipped the state to ONFOOT (1): ${flip}`);
  const after = await step("/state", `[state] ${aName} `);
  check(num(after, "state") === 1, `state after the 211 stopped = ${num(after, "state")} (expected 1 ONFOOT)`);

  // --- 3) /vkill: RPC 147 hp 0 -> client-reported RPC 136 -> [vdeath] ------
  a.session.setVehicleState({ vehicleId: carId, position: { ...carPos }, health: 1000, playerHealth: 100 });
  await sleep(400); // Driver again (the 136 handler needs us as the driver)
  const healthEventsBefore = aVehicle.filter((e) => e.type === "health").length;
  await step("/vkill", "[rpc] vkill ");
  await awaitFor("A health 0 event", () => (aVehicle.filter((e) => e.type === "health").length > healthEventsBefore ? true : null));
  check(lastOf(aVehicle, "health")?.data.health === 0 && a.session.vehicles.get(carId)?.Health === 0, "147 hp 0 + pool");
  a.session.reportVehicleDeath(carId); // what the renderer does when the twin's health hits 0
  await sleep(150);
  a.session.setVehicleState(null); // the death fires once the car is unoccupied
  const vdeath = await awaitLogLine(`[vdeath] vehicle=${carId}`, 10_000);
  log("oracle", vdeath);
  check(num(vdeath, "killer") === aId, `OnVehicleDeath killer=${num(vdeath, "killer")} (expected ${aId})`);

  // --- 4) actors (both clients) ------------------------------------------
  const actorLine = await step("/actor", "[rpc] actor ");
  const actorId = num(actorLine, "actor");
  const shownA = await awaitFor("A actor show", () => aActors.find((e) => e.type === "show" && e.data.ActorID === actorId) ?? null);
  const shownB = await awaitFor("B actor show", () => bActors.find((e) => e.type === "show" && e.data.ActorID === actorId) ?? null);
  if (shownA.type === "show" && shownB.type === "show") {
    check(shownA.data.SkinID === 101 && Math.abs(shownA.data.Angle - 90) < 1e-4 && shownA.data.Health === 100 && shownA.data.Invulnerable === true, `171 decoded (0.3.7 form) ${JSON.stringify(shownA.data)}`);
    check(shownB.data.SkinID === 101, "B's 171 decoded");
  }
  check(a.session.actorsOf().get(actorId)?.SkinID === 101, "A tracks the actor");
  const actorPos = await step("/actorpos", "[rpc] actorpos ");
  await awaitFor("A actor position + angle", () => (aActors.some((e) => e.type === "position" && e.data.ActorID === actorId) && aActors.some((e) => e.type === "facingAngle" && e.data.ActorID === actorId) ? true : null));
  const tracked = a.session.actorsOf().get(actorId)!;
  const toY = Number(actorPos.match(/to (-?[\d.]+) (-?[\d.]+)/)![2]);
  check(Math.abs(tracked.Position.y - toY) < 0.1 && tracked.Angle === 180, `tracked position/angle patched ${JSON.stringify({ pos: tracked.Position, angle: tracked.Angle })}`);
  await step("/actorhp", "[rpc] actorhp ");
  await awaitFor("A actor health", () => (a.session.actorsOf().get(actorId)?.Health === 42 ? true : null));
  await step("/actoranim", "[rpc] actoranim ");
  await awaitFor("A actor animation + clear", () => (aActors.some((e) => e.type === "animation" && e.data.ActorID === actorId) && aActors.some((e) => e.type === "clearAnimations" && e.data.ActorID === actorId) ? true : null));
  const anim = aActors.find((e) => e.type === "animation" && e.data.ActorID === actorId);
  check(anim?.type === "animation" && anim.data.Anim.lib === "DANCING" && anim.data.Anim.name === "DAN_Down_A" && anim.data.Anim.loop === true, `173 decoded ${JSON.stringify(anim)}`);
  check(a.session.actorsOf().get(actorId)?.Animation === null, "174 cleared the tracked animation");
  await step("/actorh", "[rpc] actorh ");
  await awaitFor("A actor hidden", () => (a.session.actorsOf().has(actorId) ? null : true));
  await awaitFor("B actor hidden", () => (b.session.actorsOf().has(actorId) ? null : true));

  // --- 5) world: explosion / building removal / attached object / material --
  const boom = await step("/boom", "[rpc] boom ");
  const boomA = await awaitFor("A explosion", () => aWorld.find((e) => e.type === "explosion") ?? null);
  await awaitFor("B explosion", () => bWorld.find((e) => e.type === "explosion") ?? null);
  if (boomA.type === "explosion") {
    check(boomA.data.type === 12 && boomA.data.radius === 10 && Math.abs(boomA.data.vec.x - num(boom.replace("at ", "at x="), "x")) < 0.1, `79 decoded ${JSON.stringify(boomA.data)}`);
  }
  await step("/rmbuilding", "[rpc] rmbuilding ");
  const removed = await awaitFor("A removeBuilding", () => aWorld.find((e) => e.type === "removeBuilding") ?? null);
  check(removed.type === "removeBuilding" && removed.data.ModelID === 615 && removed.data.Radius === 250, `43 decoded ${JSON.stringify(removed)}`);
  check(a.session.removedBuildingsOf().length === 1 && a.session.removedBuildingsOf()[0]?.ModelID === 615, "removedBuildingsOf lists it");

  await step("/attach", "[rpc] attach ");
  log("oracle", await awaitLogLine("index=0 removed"));
  const attachedB = await awaitFor("B attached object create+remove", () => {
    const events = bWorld.filter((e) => e.type === "attachedObject" && e.data.PlayerID === aId);
    return events.length >= 2 ? events : null;
  });
  const first = attachedB[0]!;
  const second = attachedB[1]!;
  check(first.type === "attachedObject" && first.data.Create === true && first.data.Index === 0 && first.data.AttachmentData.model === 19487 && first.data.AttachmentData.bone === 2, `113 create decoded ${JSON.stringify(first)}`);
  check(second.type === "attachedObject" && second.data.Create === false && second.data.Index === 0, `113 remove decoded ${JSON.stringify(second)}`);
  check(b.session.attachedObjectsOf().size === 0, "B's attachedObjectsOf is empty after the remove");
  const attachedA = aWorld.filter((e) => e.type === "attachedObject" && e.data.PlayerID === aId);
  log("attach", `the wearer itself received ${attachedA.length} RPC 113 (open.mp broadcastToStreamed without skipFrom)`);
  check(a.session.attachedObjectsOf().size === 0, "A's attachedObjectsOf is empty too");

  const objmat = await step("/objmat", "[rpc] objmat ");
  const objectId = num(objmat, "object");
  const material = await awaitFor("A object material", () => aWorld.find((e) => e.type === "objectMaterial" && e.data.ObjectID === objectId) ?? null);
  if (material.type === "objectMaterial") {
    const data = material.data.MaterialData;
    check(material.data.MaterialID === 0 && data.model === 19297 && data.textOrTXD === "matlights" && data.fontOrTexture === "invisible", `84 decoded ${JSON.stringify(material.data)}`);
    check(data.materialColour.r === 0xff && data.materialColour.g === 0 && data.materialColour.b === 0 && data.materialColour.a === 0xff, `84 colour ${JSON.stringify(data.materialColour)}`);
  }
  check(aWorld.some((e) => e.type === "objectCreate" && e.data.ObjectID === objectId && e.data.ModelID === 19353), "the player object itself arrived (RPC 44)");
  check(a.session.objectMaterialsOf().has(`${objectId}:0`), "objectMaterialsOf tracks it");

  // --- 6) RPC 130: a duplicate nick is denied with a NAMED reason -----------
  const dup = await connectProbe(aName, "denied");
  check(dup.session.lastDeniedReason === 2 && dup.session.deniedReasonName() === "bad name or name in use", `denial reason ${dup.session.lastDeniedReason} = "${dup.session.deniedReasonName()}"`);
  dup.session.stop();
  dup.raknet.close("done");

  clearInterval(beat);
  clearInterval(bBeat);
  console.log(
    failures.length === 0
      ? "PROOF OK: passenger sync 211 (PLAYER_STATE_PASSENGER held 3 s, no 207 leak, B relays, ONFOOT flip as the negative control), " +
          "vehicle RPCs 147/91/24/123/106/65/57/160/159 decoded on A (+ B broadcasts, 91 driver-only) with the pool patched, " +
          "RPC 26/154 broadcasts on B, /vkill -> RPC 136 -> [vdeath], actors 171-178 on both + tracked record, explosion (both), " +
          "building removal, attached object create/remove, player-object material, RPC 130 reason 2 named — all against the wire + docker logs"
      : `PROOF FAILED: ${failures.join("; ")}`,
  );

  for (const probe of [a, b]) {
    probe.session.stop();
    probe.raknet.close("done");
  }
  await sleep(300);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("rpc-proof-b failed:", error);
  process.exit(1);
});
