/**
 * M3.2 combat proof (victim-side damage + death + respawn + forced seating) against
 * the real server (127.0.0.1:7777, derby gamemode) through the WS bridge (:8765):
 *
 *   B ("cb...B") connects first and plays the VICTIM with the pure health logic:
 *   its "game loop" pushes setLocalState at ~30 Hz with health from `LocalVitals`
 *   (the same model MpHealth wraps in the browser). Relayed shots that target B
 *   (packet 206, hitType 1, hitId = B) subtract the weapon's damage; at 0 hp the
 *   SESSION self-reports death (RPC 53 {reason, killer}), goes silent for the
 *   WASTED window, then re-requests spawn (129 -> allow -> 52).
 *
 *   A ("cb...A") connects, walks next to B through its own foot sync, aims
 *   (packet 203) and fires colt45 bullet sync (206, 8.25 dmg x 13 = death).
 *
 * What "the milestone holds" looks like here:
 *   - B's health falls per relayed shot and reaches 0 -> RPC 53 leaves B's wire.
 *   - server log: [kill] cbA killed cbB Colt 45.
 *   - A receives RPC 166 PlayerDeath (broadcast to everyone but the victim).
 *   - B respawns WITHOUT class selection: 129-allow -> 52, and the derby's
 *     OnPlayerSpawn re-seats it: RPC 164 (new vehicle) + RPC 70 {vehicleId, seat 0}.
 *
 * Usage: npm run bridge (if not already up), then
 *   npx tsx src/client/combat-proof.ts
 */
import { execSync } from "node:child_process";

import { PACKET, RPC } from "../netcode/ids.js";
import { LocalVitals, SAMP_WEAPON_DAMAGE } from "../mp-sync/incoming-bullet.js";
import { RakNetClient } from "../raknet/client.js";
import { WebSocketTransport } from "../raknet/websocket-transport.js";
import { RakNetWire } from "./raknet-wire.js";
import { SampSession } from "./samp-session.js";

const BRIDGE = "ws://127.0.0.1:8765/?target=127.0.0.1:7777";
const rpcNames = new Map<number, string>(Object.entries(RPC).map(([name, id]) => [id as number, name]));
const run = process.pid % 10_000;

function log(tag: string, ...args: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 23)}] ${tag}`, ...args);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface Client {
  packetLog: Array<[number, Uint8Array]>;
  raknet: RakNetClient;
  rpcLog: number[];
  session: SampSession;
  tag: string;
  wire: RakNetWire;
}

/** Join through the bridge; every RPC/packet the session later receives lands in the logs. */
async function join(tag: string, name: string): Promise<Client> {
  const transport = new WebSocketTransport(BRIDGE);
  await transport.opened;
  const raknet = new RakNetClient(transport);
  raknet.onClose((reason) => log(tag, `RakNet closed: ${reason}`));
  const connected = await raknet.connect("127.0.0.1", 7777, { timeoutMs: 12_000 });
  const wire = new RakNetWire(raknet);
  // onRpc/onPacket are single-slot: wrap BEFORE the session subscribes (connect-ws.ts pattern).
  const rpcLog: number[] = [];
  const packetLog: Array<[number, Uint8Array]> = [];
  const origOnRpc = wire.onRpc.bind(wire);
  wire.onRpc = (cb: (id: number, body: Uint8Array) => void): void => {
    origOnRpc((id, body) => {
      rpcLog.push(id);
      cb(id, body);
    });
  };
  const origOnPacket = wire.onPacket.bind(wire);
  wire.onPacket = (cb: (packetId: number, body: Uint8Array) => void): void => {
    origOnPacket((id, body) => {
      packetLog.push([id, body]);
      cb(id, body);
    });
  };
  const session = new SampSession(wire, { name, token: connected.token });
  session.start();

  return { packetLog, raknet, rpcLog, session, tag, wire };
}

async function waitFor(tag: string, what: string, probe: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!probe()) {
    if (Date.now() > deadline) {
      throw new Error(`${tag}: timed out waiting for ${what}`);
    }
    await sleep(100);
  }
  log(tag, `${what} ✓`);
}

async function main(): Promise<void> {
  log("proof", "B (the victim) connects first …");
  const b = await join("B", `cb${run}B`);
  await waitFor("B", "spawn", () => b.session.state === "spawned");
  const bSpawn = b.session.classSpawn;
  if (bSpawn === null) {
    throw new Error("B: no class spawn");
  }
  const bId = b.session.init?.PlayerID ?? -1;
  const bPos = { x: bSpawn.position.x, y: bSpawn.position.y, z: bSpawn.position.z };
  log("B", `spawned as player ${bId} at (${bPos.x.toFixed(1)}, ${bPos.y.toFixed(1)}, ${bPos.z.toFixed(1)})`);

  // Forced seating on the INITIAL spawn (derby OnPlayerSpawn -> PutPlayerInVehicle).
  // The derby also re-puts on every driver->on-foot flip (our foot sync flips it), so
  // entries repeat — the RESPAWN seating is the one with a fresh vehicle id.
  const seatings: Array<{ at: number; seat: number; vehicleId: number }> = [];
  if (b.session.localSeating !== null) {
    seatings.push({ ...b.session.localSeating, at: Date.now() });
  }
  b.session.onLocalSeating((seating) => {
    if (seating !== null) {
      seatings.push({ ...seating, at: Date.now() });
    }
  });
  await waitFor("B", "RPC 70 forced seating on spawn", () => seatings.length >= 1);
  log("B", `seated by the server: vehicle ${seatings[0]!.vehicleId} seat ${seatings[0]!.seat}`);

  // B's "game loop": push the vitals-backed health at ~30 Hz (what MpWorld.tick
  // does in the browser). The health model only resets once the session has gone
  // through wasted and respawned — resetting earlier would race the death report
  // (the session needs to SEE a 0-health push to send RPC 53).
  const vitals = new LocalVitals(100);
  let awaitingRespawn = false;
  const bLoop = setInterval(() => {
    if (vitals.isDead() && b.session.state === "wasted") {
      awaitingRespawn = true; // death reported — now wait the server's respawn out
    }
    if (awaitingRespawn && b.session.state === "spawned") {
      awaitingRespawn = false;
      vitals.reset(); // respawned (the browser app calls MpHealth.respawn() here)
      log("B", `respawned — health back to ${vitals.health()}`);
    }
    b.session.setLocalState({
      health: vitals.health(),
      position: bPos,
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      weapon: 0,
    });
  }, 33);
  b.session.onRemoteUpdate((update) => {
    if (update.type !== "incomingBullet") {
      return;
    }
    const applied = vitals.hit(SAMP_WEAPON_DAMAGE[update.data.WeaponID] ?? 0);
    log(
      "B",
      `<- relayed shot: shooter=${update.playerId} weapon=${update.data.WeaponID} ` +
        `-${applied} hp → ${vitals.health()}${vitals.isDead() ? "  DEAD" : ""}`,
    );
  });

  log("proof", "A (the shooter) connects …");
  const a = await join("A", `cb${run}A`);
  await waitFor("A", "spawn", () => a.session.state === "spawned");
  const aId = a.session.init?.PlayerID ?? -1;
  await waitFor("A", "B in player pool", () => [...a.session.players.values()].some((p) => p.name === `cb${run}B`));
  log("A", `B is SA-MP player ${bId}; A is ${aId}`);
  // A's own view of B: one incoming foot sync proves the stream is up both ways.
  let sawB = false;
  a.session.onRemoteUpdate((update) => {
    if (update.type === "foot" && update.playerId === bId) {
      sawB = true;
    }
  });
  await waitFor("A", "B streamed in (foot sync received)", () => sawB);

  // Walk A next to B through its own foot sync (SA-MP positions are client-reported).
  const WEAPON = 22; // WEAPON_COLT45 — 8.25 dmg x 13 rounds = death from 100 hp
  const near = { x: bPos.x + 2, y: bPos.y, z: bPos.z };
  const holdWeapon = (keys = 0): void => {
    a.session.setLocalState({ keys, position: near, rotation: { x: 0, y: 0, z: 0, w: 1 }, weapon: WEAPON });
  };
  for (let i = 0; i < 45; i++) {
    holdWeapon();
    await sleep(33);
  }
  log("A", `foot-synced to (${near.x.toFixed(1)}, ${near.y.toFixed(1)}, ${near.z.toFixed(1)}) holding weapon ${WEAPON}`);

  // Brief aim (packet 203 at WeaponRate via setAimState), like the vanilla client.
  const dx = bPos.x - near.x;
  const dy = bPos.y - near.y;
  const len = Math.hypot(dx, dy) || 1;
  a.session.setAimState({
    aimZ: bPos.z + 1,
    aspectRatio: 178,
    camFront: { x: dx / len, y: dy / len, z: 0 },
    camMode: 4,
    camPos: { x: near.x, y: near.y, z: near.z + 1.6 },
    zoomWeaponState: 1 << 6,
  });
  for (let i = 0; i < 21; i++) {
    holdWeapon(129); // KEY_AIM(128) + KEY_FIRE(1)
    await sleep(33);
  }

  const relaysStart = b.packetLog.length;
  log("A", `firing 16x bullet sync (packet 206, hitType=1, hitId=${bId}, colt45) …`);
  const muzzle = { x: near.x, y: near.y, z: near.z + 1.4 };
  for (let shot = 1; shot <= 16; shot++) {
    if (vitals.isDead()) {
      log("A", `holding fire after ${shot - 1} rounds — B is dead`);
      break;
    }
    a.session.sendBulletSync({
      hitId: bId,
      hitPos: { x: bPos.x, y: bPos.y, z: bPos.z + 1 },
      hitType: 1,
      offset: { x: 0, y: 0, z: 0.1 },
      origin: muzzle,
      weapon: WEAPON,
    });
    holdWeapon(129);
    await sleep(140);
  }
  a.session.setAimState(null);

  // --- The victim's death flow (all driven by B's own session + health pushes). ---
  const firstVehicleId = seatings[0]!.vehicleId;
  await waitFor("B", "wasted (RPC 53 self-reported)", () => b.session.state === "wasted", 8_000);
  const diedAt = Date.now();
  const logAtDeath = b.session.log.length;
  const death = b.session.log.find((line) => line.includes("death reported"));
  log("B", `session: ${death ?? "(no death line?!)"}`);
  // 129 -> allow -> 52 round-trips faster than a 100 ms poll can see the transient
  // 'spawnRequested' state — the session's own state-change log proves the path.
  await waitFor(
    "B",
    "respawned via 129-allow -> 52 (state spawned again)",
    () => b.session.state === "spawned" && b.session.log.slice(logAtDeath).some((line) => line.includes("state=spawnRequested")),
    10_000,
  );
  await waitFor(
    "B",
    "re-seated by RPC 70 after the respawn",
    () => seatings.some((s) => s.at >= diedAt),
    10_000,
  );
  const respawnSeating = seatings.find((s) => s.at >= diedAt)!;
  log(
    "B",
    `respawn seating: vehicle ${respawnSeating.vehicleId} seat ${respawnSeating.seat} ` +
      `(the derby may reuse the destroyed car's id; initial seating was vehicle ${firstVehicleId})`,
  );

  // --- The shooter's corroborating view. ---
  const deathBroadcast = a.rpcLog.filter((id) => id === RPC.PlayerDeath).length;
  log("A", `received ${deathBroadcast} RPC 166 PlayerDeath broadcast(s)`);
  await sleep(1_500);

  // Server log excerpt (the [kill] line is the ground truth).
  let serverLog = "";
  try {
    serverLog = execSync("docker logs --tail 120 omp-server 2>&1", { encoding: "utf8" });
  } catch (error) {
    serverLog = `(docker logs unavailable: ${String(error)})`;
  }
  const relays = b.packetLog.slice(relaysStart).filter(([id]) => id === PACKET.PlayerBulletSync).length;
  const respawnAllowAt = b.rpcLog.lastIndexOf(RPC.PlayerRequestSpawnResponse);
  const bRpcsAfterDeath = [...new Set(b.rpcLog.slice(Math.max(0, respawnAllowAt)))];
  const seatingRpcCount = b.rpcLog.filter((id) => id === RPC.PutPlayerInVehicle).length;

  log("——— summary ———");
  log("proof", `relayed shots received by B: ${relays} (13 needed for the kill)`);
  log("proof", `B death self-reported: RPC 53 ${death !== undefined ? "SENT" : "MISSING"}`);
  log("proof", `A saw the kill broadcast (RPC 166): ${deathBroadcast > 0 ? "yes" : "NO"}`);
  log("proof", `B respawn: allowed + confirmed, re-seated into vehicle ${respawnSeating.vehicleId}`);
  log("B", `distinct RPCs around the respawn: ${bRpcsAfterDeath.map((id) => `${id}:${rpcNames.get(id) ?? "?"}`).join(", ")}`);
  log("B", `RPC 70 PutPlayerInVehicle received ${seatingRpcCount}x total (derby re-puts on every exit)`);
  log("B", `session log tail: ${b.session.log.slice(-5).join(" | ")}`);
  log("server", "log excerpt:");
  for (const line of serverLog.trim().split("\n").slice(-14)) {
    if (/\[kill\]|\[death\]|\[join\]|\[part\]/.test(line)) {
      console.log(`    ${line}`);
    }
  }

  const killLine = serverLog.includes(`[kill] cb${run}A killed cb${run}B`);
  log("proof", `server [kill] line for this run: ${killLine ? "FOUND" : "MISSING"}`);

  clearInterval(bLoop);
  a.session.stop();
  b.session.stop();
  a.raknet.close("done");
  b.raknet.close("done");
  await sleep(300);
  process.exit(killLine && relays >= 13 ? 0 : 1);
}

main().catch((error) => {
  console.error("combat-proof failed:", error);
  process.exit(1);
});
