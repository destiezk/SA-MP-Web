/**
 * M5 pickup-interaction proof — one headless client through the WS bridge, no browser.
 *
 * The client spawns, chats `/pickups` (RPC 50) and the derby gamemode spawns four
 * pickups AT the player (health 1240, armour 1242, money 1212, deagle 348 — type 2,
 * which the server destroys on pickup). The proof then WALKS the session's own foot
 * sync position onto each pickup (positions are client-driven in SA-MP; the derby
 * arena distance is irrelevant), applying the same proximity rule the browser
 * canvas-host system uses: within 1.5 m planar -> SampSession.sendPickUp(id) once.
 *
 * Assertions per pickup:
 *   wire    — RPC 131 OnPlayerPickUpPickup left the client with EXACTLY the
 *             client-mapped PickupID from RPC 95 (the open.mp server maps it back
 *             through fromClientID; anything else is silently dropped).
 *   server  — the `[pick] player=... pickup=... model=...` printf in docker logs.
 *   effect  — the decoded RPC event arrived: health 42 (RPC 14), armour 77
 *             (RPC 66), money +500 (RPC 18), weapon {24 deagle, 123} (RPC 22).
 *   wire-2  — the server-set health/armour RIDE the outgoing foot sync (the
 *             headless game never pushes its own values, so the session's
 *             RPC overlay is what packet 207 carries: health byte 42, armour 77).
 *   world   — the type-2 pickup disappears server-side: RPC 63 PlayerDestroyPickup
 *             arrives and pickupsOf() drops the id.
 *
 * Requirements: bridge running (npm run bridge, :8765), omp-server up with the
 * recompiled derby.amx (the /pickups family in derby.pwn), and a local docker CLI.
 *
 * Usage (from samp-web/): npx tsx scripts/pickup-proof.ts [bridgeUrl]
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { BitStream } from "../src/netcode/bitstream.js";
import { PlayerFootSyncCodec } from "../src/netcode/index.js";
import {
  type PlayerEffect,
  quatFromZAngle,
  type SampWire,
  SampSession,
  type TrackedPickup,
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

/** The browser system's trigger radius (canvas-host mp-pickups) — mirrored here. */
const TRIGGER_RADIUS = 1.5;
const WALK_SPEED = 6; // m/s along the planar line to the pickup

function log(tag: string, ...args: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 23)}] [${tag}]`, ...args);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const suffix = Math.floor(Math.random() * 0xffff).toString(16);
  const name = `pick${suffix}`;
  log("setup", `bridge=${bridgeUrl} nick=${name}`);

  const transport = new WebSocketTransport(bridgeUrl);
  await transport.opened;
  const raknet = new RakNetClient(transport);
  raknet.onClose((reason) => log(name, `RakNet closed: ${reason}`));
  const connected = await raknet.connect(host, port, { timeoutMs: 12_000 });

  // Spying wire: capture outgoing RPC 131 bodies (byte-exact vs the tracked ids)
  // and the latest packet 207 bodies (the server-vitals overlay oracle).
  const base = new RakNetWire(raknet);
  const pickUpsSent: Array<{ id: number; body: Uint8Array }> = [];
  const footBodies: Uint8Array[] = [];
  const wire: SampWire = {
    sendRpc: (rpcId, body) => {
      if (rpcId === 131) pickUpsSent.push({ id: rpcId, body });
      base.sendRpc(rpcId, body);
    },
    sendPacket: (packetId, body) => {
      if (packetId === 207) footBodies.push(body);
      base.sendPacket(packetId, body);
    },
    onRpc: (cb) => base.onRpc(cb),
    onPacket: (cb) => base.onPacket(cb),
  };
  const session = new SampSession(wire, { name, token: connected.token });
  const effects: PlayerEffect[] = [];
  const moneyEvents: number[] = [];
  const destroys: number[] = [];
  session.onPlayerEffect((effect) => effects.push(effect));
  session.onMoney((total) => moneyEvents.push(total));
  session.onWorldEvent((event) => {
    if (event.type === "pickupDestroy") destroys.push(event.data.PickupID);
  });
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

  // --- /pickups -> wait for the four proof pickups to stream in ----------------
  session.chat("/pickups");
  const wantedModels = [1240, 1242, 1212, 348];
  const waitUntil = Date.now() + 8_000;
  while (Date.now() < waitUntil) {
    const models = new Set([...session.pickupsOf().values()].map((pickup) => pickup.Model));
    if (wantedModels.every((model) => models.has(model))) {
      break;
    }
    await sleep(100);
  }
  const pickups = [...session.pickupsOf().values()];
  if (wantedModels.some((model) => !pickups.some((pickup) => pickup.Model === model))) {
    throw new Error(
      `proof pickups never streamed in (tracked ${JSON.stringify(pickups.map((p) => [p.PickupID, p.Model]))})`,
    );
  }
  log(name, `tracked ${pickups.length} pickups: ${pickups.map((p) => `#${p.PickupID}=m${p.Model}`).join(" ")}`);

  // The log oracle reads from just before the walk.
  const since = new Date().toISOString();
  const failures: string[] = [];

  /** Walk the session's sync position onto one pickup; fire RPC 131 at the trigger radius. */
  async function walkOnto(pickup: TrackedPickup, label: string): Promise<void> {
    const start = { x: pickup.Position.x + 4, y: pickup.Position.y, z: pickup.Position.z };
    const distance = 4; // straight line through the trigger radius onto the pickup
    const walked = { x: start.x, y: start.y };
    let reported = false;
    const t0 = Date.now();
    for (;;) {
      const travelled = Math.min(distance, (WALK_SPEED * (Date.now() - t0)) / 1000);
      walked.x = start.x - travelled;
      session.setLocalState({ position: { x: walked.x, y: walked.y, z: pickup.Position.z }, rotation: quatFromZAngle(0) });
      const planar = Math.hypot(pickup.Position.x - walked.x, pickup.Position.y - walked.y);
      if (!reported && planar <= TRIGGER_RADIUS) {
        reported = true;
        session.sendPickUp(pickup.PickupID); // the canvas-host rule, headless
        log(label, `within ${planar.toFixed(2)} m -> RPC 131 pickup=${pickup.PickupID} (model ${pickup.Model})`);
      }
      if (travelled >= distance) {
        break;
      }
      await sleep(33);
    }
  }

  /** Poll `docker logs` until at least `count` matching lines exist. */
  async function awaitLogLines(needle: string, count: number): Promise<string[]> {
    const until = Date.now() + 8_000;
    let last = "";
    for (;;) {
      const { stdout } = await execFileAsync("docker", ["logs", "--since", since, "omp-server"], {
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
      });
      const hits = stdout.split("\n").filter((line) => line.includes(needle));
      if (hits.length >= count) {
        return hits;
      }
      last = stdout;
      if (Date.now() > until) {
        throw new Error(`wanted ${count}x "${needle}" in docker logs, saw ${hits.length} (last:\n${last.slice(-400)})`);
      }
      await sleep(250);
    }
  }

  /** Wait until the predicate holds; throws with the session log tail on timeout. */
  async function until(desc: string, predicate: () => boolean): Promise<void> {
    const until = Date.now() + 8_000;
    while (!predicate()) {
      if (Date.now() > until) {
        throw new Error(`${desc} (session log tail: ${JSON.stringify(session.log.slice(-10))})`);
      }
      await sleep(100);
    }
  }

  const byModel = (model: number): TrackedPickup => pickups.find((pickup) => pickup.Model === model)!;
  const pickUpsByModel = (model: number) =>
    pickUpsSent.filter(({ body }) => new BitStream(body).readI32() === byModel(model).PickupID);
  const lastFoot = () => PlayerFootSyncCodec.decode!(new BitStream(footBodies.at(-1)!));

  // --- health pickup (1240): RPC 14 -> 42, and 42 rides the wire ---------------
  await walkOnto(byModel(1240), "health");
  await until("health effect (RPC 14 -> 42)", () => effects.some((e) => e.kind === "health" && e.health === 42));
  await until("health pickup destroyed (RPC 63)", () => destroys.includes(byModel(1240).PickupID));
  if (pickUpsByModel(1240).length !== 1) {
    failures.push(`health: ${pickUpsByModel(1240).length} RPC 131 sends (expected exactly 1)`);
  }
  if (lastFoot()?.HealthArmour.x !== 42) {
    failures.push(`foot sync health after RPC 14 = ${lastFoot()?.HealthArmour.x} (expected 42)`);
  }
  log("health", `effect + destroy arrived; foot-sync health=${lastFoot()?.HealthArmour.x}`);

  // --- armour pickup (1242): RPC 66 -> 77, also riding the wire ----------------
  await walkOnto(byModel(1242), "armour");
  await until("armour effect (RPC 66 -> 77)", () => effects.some((e) => e.kind === "armour" && e.armour === 77));
  await until("armour pickup destroyed (RPC 63)", () => destroys.includes(byModel(1242).PickupID));
  if (pickUpsByModel(1242).length !== 1) {
    failures.push(`armour: ${pickUpsByModel(1242).length} RPC 131 sends (expected exactly 1)`);
  }
  if (lastFoot()?.HealthArmour.y !== 77) {
    failures.push(`foot sync armour after RPC 66 = ${lastFoot()?.HealthArmour.y} (expected 77)`);
  }
  log("armour", `effect + destroy arrived; foot-sync armour=${lastFoot()?.HealthArmour.y}`);

  // --- money pickup (1212): RPC 18 -> +500 (the proven /cash flow) -------------
  await walkOnto(byModel(1212), "money");
  await until("money +500 (RPC 18)", () => session.money() === 500);
  await until("money pickup destroyed (RPC 63)", () => destroys.includes(byModel(1212).PickupID));
  if (pickUpsByModel(1212).length !== 1) {
    failures.push(`money: ${pickUpsByModel(1212).length} RPC 131 sends (expected exactly 1)`);
  }
  log("money", `total=${session.money()} events=${JSON.stringify(moneyEvents)}`);

  // --- weapon pickup (348): RPC 22 -> {Weapon: 24 deagle, Ammo: 123} ------------
  await walkOnto(byModel(348), "weapon");
  await until(
    "weapon effect (RPC 22 -> deagle 24 / 123)",
    () => effects.some((e) => e.kind === "weapon" && e.weapon === 24 && e.ammo === 123),
  );
  await until("weapon pickup destroyed (RPC 63)", () => destroys.includes(byModel(348).PickupID));
  if (pickUpsByModel(348).length !== 1) {
    failures.push(`weapon: ${pickUpsByModel(348).length} RPC 131 sends (expected exactly 1)`);
  }

  // --- server oracle: every [pick] line, one per model --------------------------
  await sleep(500); // let the printfs flush
  const pickLines = await awaitLogLines("[pick] player=", 4);
  log("pick", `server logged ${pickLines.length} pickup lines`);
  for (const line of pickLines) {
    log("pick", `  ${line.trim()}`);
  }
  for (const model of wantedModels) {
    if (!pickLines.some((line) => line.includes(`model=${model}`))) {
      failures.push(`no [pick] log line for model ${model}`);
    }
  }
  if (!pickLines.every((line) => line.includes(`player=${session.init?.PlayerID} `))) {
    failures.push("a [pick] line belongs to another player");
  }
  if (pickUpsSent.length !== 4) {
    failures.push(`${pickUpsSent.length} RPC 131 sends total (expected exactly 4 — once per pickup)`);
  }

  console.log(
    failures.length === 0
      ? "PROOF OK: walking onto each pickup sent RPC 131 with the client-mapped id (once each), the server dispatched OnPlayerPickUpPickup ([pick] lines + type-2 destroys), and every effect arrived: health 42 + armour 77 ride the foot sync, money +500, weapon {24, 123}"
      : `PROOF FAILED: ${failures.join("; ")}`,
  );

  session.stop();
  raknet.close("done");
  await sleep(300);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("pickup-proof failed:", error);
  process.exit(1);
});
