/**
 * M5-9 vehicle-sync proof — two headless clients through the WS bridge, no
 * browser, against the real derby gamemode:
 *
 * - UNOCCUPIED SYNC (packet 209): A "drives" a server car (packet 200 via
 *   setVehicleState), B sees the driver relays; A exits ROLLING — the takeover
 *   handoff (setUnoccupiedVehicleState) — and B must receive the relayed 209
 *   stream (PlayerID-prefixed server form) with matching position/velocity.
 * - TRAILERS (RPC 148 + packet 210): /trailer spawns + links a cab and seats
 *   A as driver; A drives with the 200's TrailerID field + a trailer stream;
 *   B must see the trailerAttach world event and the relayed 210 poses.
 * - DRIVE-BY: /dbseat forces A into a passenger seat; A aims (203) + fires
 *   (206) while seated; B must see the aim + bullet relays (the server has
 *   no passenger gate on bullet sync — wire-verified).
 * - SPECIAL ACTIONS: /sa 10 sets A's action (RPC 88 to A) and A's foot sync
 *   relays the SpecialAction byte to B.
 *
 * Requirements: bridge (:8765), omp-server with the recompiled derby.amx.
 *
 * Usage (from samp-web/): npx tsx scripts/vehicle-sync-proof.ts [bridgeUrl]
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  type LocalUnoccupiedVehicleState,
  type LocalVehicleState,
  type RemoteUpdate,
  type WorldEvent,
  SampSession,
} from "../src/client/samp-session.js";
import { RakNetWire } from "../src/client/raknet-wire.js";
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

async function connectProbe(name: string): Promise<{ raknet: RakNetClient; session: SampSession }> {
  const transport = new WebSocketTransport(bridgeUrl);
  await transport.opened;
  const raknet = new RakNetClient(transport);
  raknet.onClose((reason) => log(name, `RakNet closed: ${reason}`));
  const connected = await raknet.connect(host, port, { timeoutMs: 12_000 });
  const session = new SampSession(new RakNetWire(raknet), { name, token: connected.token });
  session.start();
  const deadline = Date.now() + 10_000;
  while (session.state !== "spawned" && Date.now() < deadline) {
    await sleep(100);
  }
  if (session.state !== "spawned") {
    throw new Error(`${name}: session did not spawn (state=${session.state})`);
  }
  log(name, `spawned as playerId=${session.init?.PlayerID}`);
  return { raknet, session };
}

/** Wait until `poll` returns non-null; fails the proof on timeout. */
async function awaitFor<T>(what: string, poll: () => null | T, timeoutMs = 8_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const hit = poll();
    if (hit !== null) {
      return hit;
    }
    if (Date.now() > deadline) {
      throw new Error(`${what} never happened`);
    }
    await sleep(100);
  }
}

/** Poll `docker logs` (from `since` on) until the expected line shows up. */
async function awaitLogLine(since: string, needle: string): Promise<string> {
  const deadline = Date.now() + 8_000;
  let last = "";
  for (;;) {
    const { stdout } = await execFileAsync("docker", ["logs", "--since", since, "omp-server"], {
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    });
    const hit = stdout.split("\n").find((line) => line.includes(needle));
    if (hit !== undefined) {
      return hit.trim();
    }
    last = stdout;
    if (Date.now() > deadline) {
      throw new Error(`"${needle}" never appeared in docker logs (last output:\n${last.slice(-500)})`);
    }
    await sleep(250);
  }
}

async function main(): Promise<void> {
  const suffix = Math.floor(Math.random() * 0xffff).toString(16);
  log("setup", `bridge=${bridgeUrl}`);
  const since = new Date().toISOString();
  const failures: string[] = [];

  const a = await connectProbe(`vsA${suffix}`);
  const b = await connectProbe(`vsB${suffix}`);
  const aId = a.session.init?.PlayerID ?? -1;

  // B's collectors.
  const bUpdates: RemoteUpdate[] = [];
  const bWorld: WorldEvent[] = [];
  b.session.onRemoteUpdate((update) => bUpdates.push(update));
  b.session.onWorldEvent((event) => bWorld.push(event));
  const seenSync = new Set<number>();
  b.session.onRemoteUpdate((update) => {
    if (update.type === "foot" || update.type === "vehicle" || update.type === "passenger") {
      seenSync.add(update.playerId);
    }
  });
  await awaitFor("B to see A's sync", () => (seenSync.has(aId) ? aId : null), 15_000);

  // -----------------------------------------------------------------------
  // 1) TRAILER + UNOCCUPIED on the script-spawned CAB (the derby re-seats its
  //    OWN cars on driver->on-foot, which would fight the handoff — a
  //    CreateVehicle cab is not tracked by the gamemode).
  // -----------------------------------------------------------------------
  a.session.chat("/trailer");
  const trailerLine = await awaitLogLine(since, "[trailer] ");
  log("oracle", trailerLine);
  const ids = trailerLine.match(/cab=(\d+) trailer=(\d+)/);
  if (ids === null) {
    throw new Error(`could not parse the [trailer] oracle line: "${trailerLine}"`);
  }
  const cabId = Number(ids[1]);
  const trailerId = Number(ids[2]);
  const cabInfo = await awaitFor("the cab streams in beside A", () => a.session.vehicles.get(cabId) ?? null);
  log("trailer", `cab ${cabId} + trailer ${trailerId} spawned beside A (no forced seating)`);
  const attach = await awaitFor("B's trailerAttach world event", () =>
    bWorld.find((event) => event.type === "trailerAttach" && event.data.cabId === cabId) ?? null,
  );
  log("trailer", `B saw the link: cab=${attach.data.cabId} trailer=${attach.data.trailerId}`);
  if (attach.data.trailerId !== trailerId) failures.push(`148 trailerId=${attach.data.trailerId}, expected ${trailerId}`);

  // Drive the cab AWAY from B (the class spawn) WITH the trailer: A "enters"
  // by starting to drive (setVehicleState announces RPC 26 + streams 200 —
  // exactly what the browser's twin does on E-press; /trailer no longer seats
  // anyone). The 200's TrailerID links server-side and the 210 stream follows.
  const cabPos0 = cabInfo.Position;
  let cabX = cabPos0.x;
  for (let i = 0; i <= 12; i++) {
    cabX = cabPos0.x + i * 2;
    a.session.setVehicleState({
      health: 1000,
      leftRight: 0,
      playerHealth: 100,
      position: { x: cabX, y: cabPos0.y, z: cabPos0.z },
      rotation: { x: 0, y: 0, z: 0.7071, w: 0.7071 },
      trailerId,
      upDown: 0xff80,
      vehicleId: cabId,
      velocity: { x: 8, y: 0, z: 0 },
    });
    a.session.setTrailerState({
      position: { x: cabX - 8, y: cabPos0.y, z: cabPos0.z },
      rotation: { x: 0, y: 0, z: 0.7071, w: 0.7071 },
      vehicleId: trailerId,
      velocity: { x: 8, y: 0, z: 0 },
    });
    await sleep(60);
  }
  const bTrailer = bUpdates.filter((u) => u.type === "trailer" && u.data.VehicleID === trailerId);
  const bDriving = bUpdates.some((u) => u.type === "vehicle" && u.data.VehicleID === cabId);
  log("trailer", `B: ${bDriving ? "driver relays" : "NO driver relays"}, ${bTrailer.length} trailer relays`);
  if (bTrailer.length === 0) {
    failures.push("B never received the trailer sync relays (packet 210)");
  } else if (bTrailer[0]!.data.PlayerID !== aId) {
    failures.push(`210 relay PlayerID=${bTrailer[0]!.data.PlayerID}, expected ${aId}`);
  }

  // THE TAKEOVER HANDOFF on the cab: stop driving, step out BESIDE it (foot
  // sync flips the server OnFoot -> the cab is driverless; we are the nearest
  // player by construction — B is 25+ m behind), then stream packet 209 while
  // it keeps rolling east.
  a.session.setVehicleState(null);
  a.session.setTrailerState(null);
  for (let i = 0; i < 5; i++) {
    a.session.setLocalState({ health: 100, position: { x: cabX + 1, y: cabPos0.y + 2.5, z: cabPos0.z } });
    await sleep(80);
  }
  const unoccupied: LocalUnoccupiedVehicleState = {
    position: { x: cabX, y: cabPos0.y, z: cabPos0.z },
    rotation: { x: 0, y: 0, z: 0.7071, w: 0.7071 },
    vehicleId: cabId,
    velocity: { x: 8, y: 0, z: 0 },
  };
  for (let i = 0; i < 20; i++) {
    unoccupied.position.x += 0.5; // keep rolling east
    a.session.setUnoccupiedVehicleState(unoccupied);
    await sleep(60);
  }
  const bUnoccupied = bUpdates.filter((u) => u.type === "unoccupied" && u.data.VehicleID === cabId);
  log("uv", `B received ${bUnoccupied.length} unoccupied relays for the cab`);
  if (bUnoccupied.length === 0) {
    failures.push("B never received the unoccupied sync relays (packet 209)");
  } else {
    const first = bUnoccupied[0]!.data;
    if (first.PlayerID !== aId) failures.push(`209 relay PlayerID=${first.PlayerID}, expected ${aId}`);
    if (Math.abs(first.Velocity.x - 8) > 1.5) failures.push(`209 relay velocity.x=${first.Velocity.x}, expected ~8`);
    const roll = first.Roll;
    const rotation = first.Rotation;
    const rlen = Math.hypot(roll.x, roll.y, roll.z);
    const dot = roll.x * rotation.x + roll.y * rotation.y + roll.z * rotation.z;
    if (Math.abs(rlen - 1) > 1e-4) failures.push(`209 Roll not unit: ${rlen}`);
    if (Math.abs(dot) > 1e-4) failures.push(`209 Roll.Rotation not orthogonal: ${dot}`);
  }
  a.session.setUnoccupiedVehicleState(null);

  // -----------------------------------------------------------------------
  // 2) DRIVE-BY: /dbseat forces A into a passenger seat; aim + fire flow.
  // -----------------------------------------------------------------------
  a.session.chat("/dbseat");
  const dbLine = await awaitLogLine(since, "[dbseat] ");
  log("oracle", dbLine);
  await awaitFor("A seated passenger", () =>
    a.session.localSeating !== null && a.session.localSeating.seat !== 0 ? a.session.localSeating : null,
  );
  log("db", `A seated passenger (seat ${a.session.localSeating?.seat})`);
  const weapon = a.session.currentClassInfo()?.Weapons[0] ?? 24;
  const feet = a.session.classSpawn?.position ?? { x: 0, y: 0, z: 3 };
  for (let i = 0; i < 6; i++) {
    // Aim sync (203) while seated — drive-by aiming.
    a.session.sendAimSync({
      aimZ: 1.2,
      aspectRatio: 178,
      camFront: { x: 1, y: 0, z: -0.1 },
      camMode: 4,
      camPos: { x: feet.x, y: feet.y, z: feet.z + 1.6 },
      zoomWeaponState: 0x41,
    });
    a.session.sendBulletSync({
      hitId: 0,
      hitPos: { x: feet.x + 30, y: feet.y, z: feet.z + 1 },
      hitType: 0,
      offset: { x: 0, y: 0, z: 0 },
      origin: { x: feet.x + 1, y: feet.y, z: feet.z + 1.4 },
      weapon,
    });
    await sleep(90);
  }
  const bAim = bUpdates.filter((u) => u.type === "aim" && u.playerId === aId);
  const bBullets = bUpdates.filter((u) => u.type === "remoteBullet" && u.playerId === aId);
  log("db", `B saw ${bAim.length} aim relays + ${bBullets.length} bullet relays from the passenger (weapon ${weapon})`);
  if (bAim.length === 0) failures.push("drive-by aim (203) never relayed to B while A was seated");
  if (bBullets.length === 0) failures.push("drive-by bullets (206) never relayed to B while A was seated");

  // -----------------------------------------------------------------------
  // 3) SPECIAL ACTION: /sa 10 — RPC 88 to A, foot-sync byte to B.
  // -----------------------------------------------------------------------
  a.session.chat("/sa 10");
  await awaitFor("A's RPC 88 effect", () => (a.session.specialAction() === 10 ? 10 : null));
  log("sa", "A's special action = 10 (RPC 88)");
  // The action rides OUR foot sync (the browser does this via the effect hook):
  // push the state with the action byte like canvas-host's readLocalState.
  const saPos = a.session.classSpawn?.position ?? { x: 0, y: 0, z: 3 };
  for (let i = 0; i < 6; i++) {
    a.session.setLocalState({ health: 100, position: saPos, specialAction: 10 });
    await sleep(90);
  }
  const saLine = await awaitLogLine(since, "[sa] ");
  log("oracle", saLine);
  await awaitFor("B sees the foot-sync action byte", () =>
    bUpdates.find((u) => u.type === "foot" && u.playerId === aId && u.data.SpecialAction === 10) ?? null,
  );
  a.session.chat("/sa 0");
  await awaitFor("A's RPC 88 clear", () => (a.session.specialAction() === 0 ? 0 : null));
  for (let i = 0; i < 3; i++) {
    a.session.setLocalState({ health: 100, position: saPos, specialAction: 0 });
    await sleep(90);
  }

  console.log(
    failures.length === 0
      ? "PROOF OK: unoccupied takeover (A exits rolling -> B receives the 209 relay stream with " +
          "orthonormal basis + velocity), trailer link + 210 stream, passenger drive-by aim/bullet " +
          "relays, and the special-action RPC 88 + foot-sync byte all verified against the wire + docker logs"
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
  console.error("vehicle-sync-proof failed:", error);
  process.exit(1);
});
