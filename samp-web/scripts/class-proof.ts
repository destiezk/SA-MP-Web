/**
 * M5-7 class-selection proof — one headless client through the WS bridge, no
 * browser, in MANUAL mode (`classSelection: true`).
 *
 * The session still auto-requests class 0 after PlayerInit (the panel seed),
 * but must NOT auto-spawn. The proof then cycles classes 1..5 itself via
 * `requestClass`, asserting every RPC 128 reply carries the DISTINCT skin and
 * the per-class weapon/ammo the derby's six AddPlayerClass entries define
 * (omp-server/gamemodes/derby.pwn — order = class id). `requestSpawn` then
 * completes the spawn and the foot-sync loop must flow. The server-side
 * OnPlayerRequestClass printf (`[cls] <playerid> class=<id>`) in
 * `docker logs omp-server` is the independent oracle that every request
 * actually arrived.
 *
 * Requirements: bridge running (npm run bridge, :8765), omp-server up with the
 * recompiled derby.amx (six classes + the [cls] printf), and a local docker CLI.
 *
 * Usage (from samp-web/): npx tsx scripts/class-proof.ts [bridgeUrl]
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { type ClassInfo, type SampWire, SampSession } from "../src/client/samp-session.js";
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

/**
 * The derby's AddPlayerClass order (class id 0..5): skin, first weapon id and
 * its ammo — all three ride the RPC 128 response (ModelID / Weapons[0] /
 * Ammos[0]).
 */
const CLASSES = [
  { skin: 0, weapon: 22, ammo: 100 },
  { skin: 7, weapon: 23, ammo: 101 },
  { skin: 46, weapon: 24, ammo: 102 },
  { skin: 101, weapon: 25, ammo: 103 },
  { skin: 102, weapon: 26, ammo: 104 },
  { skin: 287, weapon: 27, ammo: 105 },
];

function log(tag: string, ...args: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 23)}] [${tag}]`, ...args);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wire proxy that counts what the session pushes: outgoing foot-sync packets
 * (207 — proves the sync loop flows after spawn) and spawn requests (RPC 129 —
 * proves manual mode never auto-spawns before we say so).
 */
class CountingWire implements SampWire {
  footSyncs = 0;
  spawnRequests = 0;

  constructor(private readonly inner: SampWire) {}

  sendRpc(rpcId: number, body: Uint8Array): void {
    if (rpcId === 129) {
      this.spawnRequests++;
    }
    this.inner.sendRpc(rpcId, body);
  }

  sendPacket(packetId: number, body: Uint8Array): void {
    if (packetId === 207) {
      this.footSyncs++;
    }
    this.inner.sendPacket(packetId, body);
  }

  onRpc(cb: (rpcId: number, body: Uint8Array) => void): void {
    this.inner.onRpc(cb);
  }

  onPacket(cb: (packetId: number, body: Uint8Array) => void): void {
    this.inner.onPacket(cb);
  }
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

/** Poll `docker logs` (from `since` on) until the expected [cls] line shows up. */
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
  const name = `cls${suffix}`; // no dashes — SA-MP rejects them
  log("setup", `bridge=${bridgeUrl} nick=${name}`);

  // The log oracle reads from just before the connect (the AUTO class-0
  // request right after PlayerInit must log [cls] too).
  const since = new Date().toISOString();

  const transport = new WebSocketTransport(bridgeUrl);
  await transport.opened;
  const raknet = new RakNetClient(transport);
  raknet.onClose((reason) => log(name, `RakNet closed: ${reason}`));
  const connected = await raknet.connect(host, port, { timeoutMs: 12_000 });
  const wire = new CountingWire(new RakNetWire(raknet));
  const session = new SampSession(wire, { name, token: connected.token, classSelection: true });
  const infos: ClassInfo[] = [];
  session.onClassInfo((info) => infos.push(info));
  session.start();

  const failures: string[] = [];
  const playerid = await awaitFor("PlayerInit", () => session.init?.PlayerID ?? null);
  log(name, `init landed: playerId=${playerid} classCount(SetSpawnInfoCount)=${session.init?.SetSpawnInfoCount}`);

  // --- the auto class-0 seed: data, but NO auto spawn ------------------------
  const first = await awaitFor("class 0 response", () =>
    infos.find((info) => info.classId === 0) ?? null,
  );
  log("cls", `class 0: skin=${first.ModelID} team=${first.TeamID} weapon=${first.Weapons[0]} ammo=${first.Ammos[0]}`);
  if (first.Selectable !== 1) failures.push(`class 0 Selectable=${first.Selectable}, expected 1`);
  if (first.ModelID !== CLASSES[0].skin) failures.push(`class 0 skin=${first.ModelID}, expected ${CLASSES[0].skin}`);
  if (first.Weapons[0] !== CLASSES[0].weapon || first.Ammos[0] !== CLASSES[0].ammo) {
    failures.push(`class 0 weapon/ammo=${first.Weapons[0]}/${first.Ammos[0]}, expected ${CLASSES[0].weapon}/${CLASSES[0].ammo}`);
  }
  if (session.state !== "classSelection") {
    failures.push(`manual mode state=${session.state} after the class response — must stay in classSelection`);
  }
  if (!session.isSelectingClass()) failures.push("isSelectingClass() false during selection");

  // --- cycle classes 1..5: distinct skins per AddPlayerClass order ----------
  for (let id = 1; id < CLASSES.length; id++) {
    session.requestClass(id);
    const info = await awaitFor(`class ${id} response`, () => infos.find((entry) => entry.classId === id) ?? null);
    const expected = CLASSES[id];
    log("cls", `class ${id}: skin=${info.ModelID} team=${info.TeamID} weapon=${info.Weapons[0]} ammo=${info.Ammos[0]}`);
    if (info.ModelID !== expected.skin) {
      failures.push(`class ${id} skin=${info.ModelID}, expected ${expected.skin}`);
    }
    if (info.Weapons[0] !== expected.weapon || info.Ammos[0] !== expected.ammo) {
      failures.push(`class ${id} weapon/ammo=${info.Weapons[0]}/${info.Ammos[0]}, expected ${expected.weapon}/${expected.ammo}`);
    }
    if (info.Selectable !== 1) failures.push(`class ${id} Selectable=${info.Selectable}, expected 1`);
  }

  // Manual mode must not have spawned on its own (no RPC 129 before we send one).
  if (wire.spawnRequests !== 0) {
    failures.push(`manual mode auto-sent ${wire.spawnRequests} spawn request(s) before requestSpawn()`);
  }
  const skins = new Set(infos.filter((info) => info.classId < CLASSES.length).map((info) => info.ModelID));
  if (skins.size !== CLASSES.length) {
    failures.push(`expected ${CLASSES.length} distinct skins, saw ${skins.size}: ${[...skins].join(",")}`);
  }

  // --- spawn: back on class 5 (the last cycle) -------------------------------
  session.requestClass(CLASSES.length - 1);
  await awaitFor("re-request of the last class", () =>
    infos.filter((info) => info.classId === CLASSES.length - 1).length >= 2 ? infos : null,
  );
  session.requestSpawn();
  await awaitFor("spawn", () => (session.state === "spawned" ? session.state : null), 10_000);
  log(name, `spawned (skin=${session.classSpawn?.model})`);
  if (session.isSelectingClass()) failures.push("isSelectingClass() still true after spawn");
  if (session.classSpawn?.model !== CLASSES[CLASSES.length - 1].skin) {
    failures.push(`spawned skin=${session.classSpawn?.model}, expected the last selected class`);
  }

  // Foot sync must flow (the fallback class-spawn state rides 207s).
  await sleep(1_200);
  if (wire.footSyncs === 0) failures.push("no foot sync packets flowed after spawn");
  else log(name, `foot sync flowing: ${wire.footSyncs} packet-207 sends`);

  // --- server-side oracle: one [cls] line per requested class ----------------
  for (let id = 0; id < CLASSES.length; id++) {
    const line = await awaitLogLine(since, `[cls] ${playerid} class=${id}`);
    log("oracle", line);
  }

  console.log(
    failures.length === 0
      ? `PROOF OK: manual class selection cycled ${CLASSES.length} distinct classes (skins + weapons verified), ` +
          "never auto-spawned, spawned on request, foot sync flows, and every request hit OnPlayerRequestClass"
      : `PROOF FAILED: ${failures.join("; ")}`,
  );

  session.stop();
  raknet.close("done");
  await sleep(300);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("class-proof failed:", error);
  process.exit(1);
});
