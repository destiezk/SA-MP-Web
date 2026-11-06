/**
 * M3.1 local-driving proof — two probe clients through the WS bridge, no browser.
 *
 * Client B listens; client A "drives" a SERVER vehicle via
 * `session.setVehicleState` (packet 200 at InCarRate, the exact wire behaviour
 * the canvas-host `localVehicle()` wiring produces) and B asserts the server
 * relays packet-200 updates with changing positions — i.e. the enter is
 * detected from the vehicle sync itself (open.mp `player.setState(Driver)` per
 * PlayerVehicleSync, player_pool.hpp) and other players see the car move.
 *
 * Requirements:
 *   - bridge running (npm run bridge, :8765) and the open.mp server up (:7777);
 *   - the gamemode must stream + seat vehicles: `derby` does (OnPlayerSpawn →
 *     AddStaticVehicleEx + PutPlayerInVehicle → RPC 164 + RPC 70). simpletdm
 *     creates NO vehicles and open.mp rcon has no vehicle-creating console
 *     command (verified: cmdlist = password/say/players/kick/ban/… only), so
 *     switch config.json main_scripts to "derby 1" for this proof.
 *
 * Usage (from samp-web/): npx tsx scripts/mp-driving-proof.ts [bridgeUrl]
 */
import { RakNetWire } from "../src/client/raknet-wire.js";
import { type LocalVehicleState, SampSession, quatFromZAngle } from "../src/client/samp-session.js";
import { RakNetClient } from "../src/raknet/client.js";
import { WebSocketTransport } from "../src/raknet/websocket-transport.js";

const bridgeUrl = process.argv[2] ?? "ws://127.0.0.1:8765/?target=127.0.0.1:7777";
const url = new URL(bridgeUrl);
const target = url.searchParams.get("target")?.match(/^([^:]+):(\d+)$/);
if (!target) {
  throw new Error(`bridge URL must carry ?target=host:port (got "${bridgeUrl}")`);
}
const [, host, portText] = target;
const port = Number(portText);

const DRIVE_SECONDS = 8;
const DRIVE_SPEED = 6; // m/s simulated along +X

function log(tag: string, ...args: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 23)}] [${tag}]`, ...args);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Probe {
  raknet: RakNetClient;
  session: SampSession;
}

async function connectProbe(name: string): Promise<Probe> {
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
    throw new Error(
      `${name}: session did not spawn (state=${session.state}, deniedReason=${session.lastDeniedReason})`,
    );
  }
  log(name, `spawned as playerId=${session.init?.PlayerID}`);

  return { raknet, session };
}

/** Wait until the server seats us AND our car streams in (derby: RPC 70 + RPC 164 after spawn). */
async function awaitSeated(name: string, session: SampSession): Promise<{ seat: number; vehicleId: number }> {
  const deadline = Date.now() + 8_000;
  while (
    (session.localSeating === null || !session.vehicles.has(session.localSeating.vehicleId)) &&
    Date.now() < deadline
  ) {
    await sleep(100);
  }
  if (session.localSeating === null || !session.vehicles.has(session.localSeating.vehicleId)) {
    throw new Error(
      `${name}: no server seating/vehicle arrived (localSeating=${JSON.stringify(session.localSeating)}, ` +
        `vehicles=${[...session.vehicles.keys()].join(",") || "none"}) — is the gamemode derby? ` +
        "(simpletdm streams no vehicles)",
    );
  }
  log(name, `seated by server: vehicle=${session.localSeating.vehicleId} seat=${session.localSeating.seat}`);

  return session.localSeating;
}

async function main(): Promise<void> {
  const suffix = Math.floor(Math.random() * 0xffff).toString(16);
  log("setup", `bridge=${bridgeUrl}`);

  // --- client B: the observer -------------------------------------------------
  const b = await connectProbe(`probeB${suffix}`);
  const seatB = await awaitSeated("B", b.session);
  const vehicleB = b.session.vehicles.get(seatB.vehicleId)!;
  log("B", `own vehicle model=${vehicleB.ModelID} pos=(${vehicleB.Position.x.toFixed(1)}, ${vehicleB.Position.y.toFixed(1)}, ${vehicleB.Position.z.toFixed(1)})`);
  // Park in our own seat (driver server-side, like a real second player idling in their car).
  const parked: LocalVehicleState = {
    position: { ...vehicleB.Position },
    rotation: quatFromZAngle(vehicleB.Angle),
    vehicleId: seatB.vehicleId,
  };
  b.session.setVehicleState(parked);

  // Everything B hears about OTHER drivers (packet 200 relays).
  const vehicleRelay: Array<{ from: number; vehicleId: number; x: number; y: number; z: number }> = [];
  const footRelay: number[] = [];
  const seatsSeen = new Map<number, number>();
  b.session.onRemoteUpdate((update) => {
    if (update.type === "vehicle") {
      vehicleRelay.push({
        from: update.playerId,
        vehicleId: update.data.VehicleID,
        x: update.data.Position.x,
        y: update.data.Position.y,
        z: update.data.Position.z,
      });
      seatsSeen.set(update.playerId, update.data.VehicleID);
    } else {
      footRelay.push(update.playerId);
    }
  });

  // --- client A: the driver ---------------------------------------------------
  const a = await connectProbe(`probeA${suffix}`);
  const seatA = await awaitSeated("A", a.session);
  const vehicleA = a.session.vehicles.get(seatA.vehicleId)!;
  const playerA = a.session.init?.PlayerID ?? -1;
  log("A", `driving vehicle=${seatA.vehicleId} model=${vehicleA.ModelID} from x=${vehicleA.Position.x.toFixed(1)} (playerId=${playerA})`);

  // Wait a moment so B has A streamed (join + RPC 164 for A's car).
  await sleep(1_000);
  const bSawVehicle = [...b.session.vehicles.keys()];
  log("B", `vehicle pool: [${bSawVehicle.join(", ")}]`);

  // --- drive: setVehicleState per frame, session sends packet 200 at InCarRate.
  let x = vehicleA.Position.x;
  const y = vehicleA.Position.y;
  const z = vehicleA.Position.z;
  let zAngle = vehicleA.Angle;
  const t0 = Date.now();
  const driveTimer = setInterval(() => {
    const dt = (Date.now() - t0) / 1000;
    x = vehicleA.Position.x + DRIVE_SPEED * dt;
    zAngle = vehicleA.Angle + dt * 0.15; // gentle right curve
    a.session.setVehicleState({
      health: 1000,
      leftRight: 0x0080, // steering right (SA-MP analog axis)
      playerHealth: 100,
      position: { x, y, z },
      rotation: quatFromZAngle(zAngle),
      upDown: 0xff80, // throttle forward
      vehicleId: seatA.vehicleId,
      velocity: { x: DRIVE_SPEED, y: 0, z: 0 },
    });
    // Keep the foot pose honest too: on exit the foot sync continues from the car.
    a.session.setLocalState({ position: { x, y, z }, rotation: quatFromZAngle(zAngle) });
  }, 33);
  log("A", `driving ${DRIVE_SECONDS}s at ${DRIVE_SPEED} m/s (packet 200 at InCarRate=${a.session.init?.InCarRate ?? 30}ms)`);
  await sleep(DRIVE_SECONDS * 1000);
  clearInterval(driveTimer);

  // --- exit: null vehicle state → RPC 154 + foot sync resumes -----------------
  a.session.setVehicleState(null);
  log("A", "exited (setVehicleState null) — foot sync resumed");
  await sleep(1_500);

  // --- transcript + assertions ------------------------------------------------
  const aRelay = vehicleRelay.filter((entry) => entry.from === playerA && entry.vehicleId === seatA.vehicleId);
  log("B", `packet-200 relays heard: total=${vehicleRelay.length} fromA=${aRelay.length} footFromA=${footRelay.filter((id) => id === playerA).length}`);
  for (const [index, entry] of aRelay.entries()) {
    if (index < 5 || index >= aRelay.length - 5 || index % 25 === 0) {
      log("B", `  #${index + 1} vehicle=${entry.vehicleId} pos=(${entry.x.toFixed(2)}, ${entry.y.toFixed(2)}, ${entry.z.toFixed(2)})`);
    }
  }
  const xs = aRelay.map((entry) => entry.x);
  // The InCarRate timer can fire twice within one 33ms state update (equal samples are fine);
  // an actual REGRESSION (older snapshot after a newer one) is a relay bug.
  const regressions = xs.filter((value, index) => index > 0 && value < xs[index - 1]).length;
  const travelled = xs.length > 1 ? xs[xs.length - 1] - xs[0] : 0;

  const failures: string[] = [];
  if (aRelay.length < 10) {
    failures.push(`expected ≥10 packet-200 relays from A, got ${aRelay.length}`);
  }
  if (regressions > 0) {
    failures.push(`${regressions} position regressions in the relay stream`);
  }
  if (travelled < DRIVE_SPEED * DRIVE_SECONDS * 0.5) {
    failures.push(`travelled only ${travelled.toFixed(1)}m (expected ≥ ${DRIVE_SPEED * DRIVE_SECONDS * 0.5}m)`);
  }

  log(
    "summary",
    `vehicle=${seatA.vehicleId} updates=${aRelay.length} travelled=${travelled.toFixed(1)}m regressions=${regressions} ` +
      `footAfterExit=${footRelay.filter((id) => id === playerA).length}`,
  );
  console.log(failures.length === 0 ? "PROOF OK: server relayed A's driving to B" : `PROOF FAILED: ${failures.join("; ")}`);

  a.session.stop();
  b.session.stop();
  a.raknet.close("done");
  b.raknet.close("done");
  await sleep(300);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("mp-driving-proof failed:", error);
  process.exit(1);
});
