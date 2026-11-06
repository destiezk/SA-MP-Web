/**
 * M5-8 world-markers proof — headless clients through the WS bridge, no
 * browser, against the real derby gamemode (omp-server/gamemodes/derby.pwn):
 *
 * - /label + /labelp + /labelh — 3D text labels (RPC 36/58): colored runs,
 *   drawDistance, the per-player namespace and attach ids.
 * - /gz + /gzh — gang zones (RPC 108/121/120): colours incl. the flash state.
 * - /cp + /racecp + /cpoff — checkpoints (RPC 107/38/37/39). Entry detection
 *   is SERVER-side (open.mp polls our foot sync against the radius): the proof
 *   WALKS the local state into the checkpoint and the [cpenter]/[cpleave]
 *   docker-log lines are the oracle that it fired with zero client reports.
 * - /icon — map icons (RPC 56): tracked + typed (rendering deferred, no radar).
 * - Death drop — TWO clients: the server's config `game.death_drop_amount`
 *   seeds clients via PlayerInit (the server creates NO pickup itself);
 *   B /kill → RPC 166 → A spawns the client-local drop at B's last synced
 *   position → A walks onto it → +5000 money → packet 205 → the server's
 *   /cashcheck view matches.
 *
 * Requirements: bridge (:8765), omp-server up with the recompiled derby.amx
 * and death_drop_amount=5000 in config.json, local docker CLI for the oracle.
 *
 * Usage (from samp-web/): npx tsx scripts/markers-proof.ts [bridgeUrl]
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  type CheckpointEvent,
  type GangZoneEvent,
  type MapIconEvent,
  type SampWire,
  SampSession,
  type TextLabelEvent,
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

/** The derby's configured drop amount (omp-server/config.json game.death_drop_amount). */
const DEATH_DROP_AMOUNT = 5000;

function log(tag: string, ...args: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 23)}] [${tag}]`, ...args);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Wire proxy counting outgoing packet-205 stats syncs (the death-drop claim). */
class CountingWire implements SampWire {
  statsSyncs = 0;

  constructor(private readonly inner: SampWire) {}

  sendRpc(rpcId: number, body: Uint8Array): void {
    this.inner.sendRpc(rpcId, body);
  }

  sendPacket(packetId: number, body: Uint8Array): void {
    if (packetId === 205) {
      this.statsSyncs++;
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

interface Probe {
  raknet: RakNetClient;
  session: SampSession;
  wire: CountingWire;
}

async function connectProbe(name: string): Promise<Probe> {
  const transport = new WebSocketTransport(bridgeUrl);
  await transport.opened;
  const raknet = new RakNetClient(transport);
  raknet.onClose((reason) => log(name, `RakNet closed: ${reason}`));
  const connected = await raknet.connect(host, port, { timeoutMs: 12_000 });
  const wire = new CountingWire(new RakNetWire(raknet));
  const session = new SampSession(wire, { name, token: connected.token });
  session.start();
  const deadline = Date.now() + 10_000;
  while (session.state !== "spawned" && Date.now() < deadline) {
    await sleep(100);
  }
  if (session.state !== "spawned") {
    throw new Error(`${name}: session did not spawn (state=${session.state})`);
  }
  log(name, `spawned as playerId=${session.init?.PlayerID}`);
  return { raknet, session, wire };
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

/** Push the local player state at a position (drives foot sync + drop claims). */
function standAt(session: SampSession, position: { x: number; y: number; z: number }, health = 100): void {
  session.setLocalState({ health, position });
}

async function main(): Promise<void> {
  const suffix = Math.floor(Math.random() * 0xffff).toString(16);
  log("setup", `bridge=${bridgeUrl}`);
  const since = new Date().toISOString();
  const failures: string[] = [];

  const a = await connectProbe(`mkA${suffix}`);
  const b = await connectProbe(`mkB${suffix}`);
  const aId = a.session.init?.PlayerID ?? -1;
  const bId = b.session.init?.PlayerID ?? -1;

  // Event collectors on A.
  const labels: TextLabelEvent[] = [];
  const zones: GangZoneEvent[] = [];
  const checkpoints: CheckpointEvent[] = [];
  const icons: MapIconEvent[] = [];
  a.session.onTextLabel((event) => labels.push(event));
  a.session.onGangZone((event) => zones.push(event));
  a.session.onCheckpoint((event) => checkpoints.push(event));
  a.session.onMapIcon((event) => icons.push(event));

  // A must know B's position before B dies (the drop anchors on it).
  const footSeen = new Set<number>();
  a.session.onRemoteUpdate((update) => {
    if (update.type === "foot" || update.type === "vehicle" || update.type === "passenger") {
      footSeen.add(update.playerId);
    }
  });
  await awaitFor("A to see B in the pool", () => (a.session.players.has(bId) ? bId : null));
  await awaitFor("B's first sync", () => (footSeen.has(bId) ? bId : null), 15_000);

  // --- 3D labels: /label (static near + far), /labelp (attached), /labelh ----
  a.session.chat("/label");
  await awaitFor("the near label", () =>
    labels.find((event) => event.type === "show" && event.data.Text.includes("MARKERS")) ?? null,
  );
  await awaitFor("the far label", () =>
    labels.find((event) => event.type === "show" && event.data.Text.includes("FAR LABEL")) ?? null,
  );
  const near = labels.find((event) => event.type === "show" && event.data.Text.includes("MARKERS"))!.data;
  const far = labels.find((event) => event.type === "show" && event.data.Text.includes("FAR LABEL"))!.data;
  log("label", `near: dist=${near.DrawDistance} attach=${near.PlayerAttachID}/${near.VehicleAttachID}`);
  log("label", `far: dist=${far.DrawDistance} pos=${far.Position.x.toFixed(1)} ${far.Position.y.toFixed(1)}`);
  if (near.DrawDistance < 199) failures.push(`near label DrawDistance=${near.DrawDistance}, expected ~200`);
  if (near.PlayerTextLabel) failures.push("near label flagged per-player, expected global namespace");
  if (near.PlayerAttachID !== 0xffff || near.VehicleAttachID !== 0xffff) {
    failures.push("static label carries attach ids");
  }
  if (!near.Text.includes("{00FF00}") || !near.Text.includes("~n~")) {
    failures.push(`label text lost its embedded markup: "${near.Text}"`);
  }
  if (Math.abs(far.DrawDistance - 40) > 1) failures.push(`far label DrawDistance=${far.DrawDistance}, expected 40`);
  if (far.Position.x - near.Position.x < 90) failures.push("far label not ~100m east of the near one");

  a.session.chat("/labelp");
  const attached = await awaitFor("the attached player label", () =>
    labels.find((event) => event.type === "show" && event.data.PlayerTextLabel) ?? null,
  );
  log("labelp", `attached: attachPlayer=${attached.data.PlayerAttachID} offset-z=${attached.data.Position.z}`);
  if (attached.data.PlayerAttachID !== aId) {
    failures.push(`attached label PlayerAttachID=${attached.data.PlayerAttachID}, expected ${aId}`);
  }
  if (Math.abs(attached.data.Position.z - 2) > 0.1) {
    failures.push(`attached label offset z=${attached.data.Position.z}, expected 2`);
  }

  a.session.chat("/labelh");
  await awaitFor("3 label hides", () => (labels.filter((event) => event.type === "hide").length >= 3 ? 3 : null));
  if (a.session.textLabelsOf().size !== 0) failures.push("labels remain tracked after /labelh");
  for (const [tag, needle] of [
    ["label", `[label] `],
    ["labelp", "[labelp] "],
    ["labelh", "[labelh] "],
  ] as const) {
    log("oracle", await awaitLogLine(since, needle));
  }

  // --- gang zones: /gz (static + flashing) + /gzh ----------------------------
  a.session.chat("/gz");
  await awaitFor("2 zone shows", () => (zones.filter((event) => event.type === "show").length >= 2 ? 2 : null));
  await awaitFor("the flash start", () =>
    zones.find((event) => event.type === "flash") ?? null,
  );
  const tracked = [...a.session.gangZonesOf().values()];
  const flashing = tracked.find((zone) => zone.FlashColor !== null);
  log("gz", `zones=${tracked.length} flashing=${flashing ? `#${tracked.indexOf(flashing)}` : "none"}`);
  if (tracked.length !== 2) failures.push(`tracked ${tracked.length} zones, expected 2`);
  const green = tracked.find((zone) => zone.Col.g > 200);
  if (green === undefined || green.Col.r !== 0 || green.Col.b !== 0 || green.Col.a !== 0xaa) {
    failures.push(`green zone colour decoded ${JSON.stringify(green?.Col)}, expected pure green 0x00FF00AA`);
  }
  if (flashing === undefined) {
    failures.push("no zone carries a flash colour after /gz");
  } else if (flashing.FlashColor!.b < 200 || flashing.FlashColor!.r !== 0 || flashing.FlashColor!.g !== 0) {
    failures.push(`flash colour decoded ${JSON.stringify(flashing.FlashColor)}, expected pure blue`);
  }
  const side = tracked[0]!.Max.x <= tracked[1]!.Min.x || tracked[0]!.Max.y <= tracked[1]!.Min.y;
  if (!side) failures.push("zones overlap — min/max decoding suspect");
  a.session.chat("/gzh");
  await awaitFor("2 zone hides", () => (zones.filter((event) => event.type === "hide").length >= 2 ? 2 : null));
  if (a.session.gangZonesOf().size !== 0) failures.push("zones remain tracked after /gzh");
  log("oracle", await awaitLogLine(since, "[gz] "));
  log("oracle", await awaitLogLine(since, "[gzh] "));

  // --- checkpoints: set, WALK IN ([cpenter]), out ([cpleave]), race, off -----
  a.session.chat("/cp");
  const cpSet = await awaitFor("the checkpoint", () =>
    checkpoints.find((event) => event.type === "set") ?? null,
  );
  const cp = a.session.checkpoint();
  log("cp", `radius=${cp?.size} at ${cp?.position.x.toFixed(1)} ${cp?.position.y.toFixed(1)} ${cp?.position.z.toFixed(1)}`);
  if (cp === null || Math.abs(cp.size - 5) > 0.1) failures.push(`checkpoint size=${cp?.size}, expected 5 (RADIUS)`);
  // Walk INTO it: server-side entry detection polls our foot sync.
  for (let i = 0; i < 8; i++) {
    standAt(a.session, { x: cp!.position.x, y: cp!.position.y, z: cp!.position.z });
    await sleep(120);
  }
  log("oracle", await awaitLogLine(since, `[cpenter] ${aId}`));
  // Walk OUT of it.
  for (let i = 0; i < 8; i++) {
    standAt(a.session, { x: cp!.position.x + 30, y: cp!.position.y, z: cp!.position.z });
    await sleep(120);
  }
  log("oracle", await awaitLogLine(since, `[cpleave] ${aId}`));

  a.session.chat("/racecp");
  const raceSet = await awaitFor("the race checkpoint", () =>
    checkpoints.find((event) => event.type === "setRace") ?? null,
  );
  const race = a.session.raceCheckpoint();
  log("racecp", `type=${race?.type} radius=${race?.size} next=${race?.nextPosition.x.toFixed(1)}`);
  if (race === null || race.type !== 0) failures.push(`race checkpoint type=${race?.type}, expected 0`);
  if (race === null || Math.abs(race.size - 6) > 0.1) failures.push(`race size=${race?.size}, expected 6`);
  if (race !== null && race.nextPosition.x - race.position.x < 10) {
    failures.push("race next-position not ~12m east");
  }
  a.session.chat("/cpoff");
  await awaitFor("both disables", () =>
    checkpoints.filter((event) => event.type === "disable" || event.type === "disableRace").length >= 2 ? 2 : null,
  );
  if (a.session.checkpoint() !== null || a.session.raceCheckpoint() !== null) {
    failures.push("checkpoints remain tracked after /cpoff");
  }
  log("oracle", await awaitLogLine(since, "[cp] "));
  log("oracle", await awaitLogLine(since, "[racecp] "));
  log("oracle", await awaitLogLine(since, "[cpoff] "));

  // --- map icons (tracked; radar rendering deferred) --------------------------
  a.session.chat("/icon");
  const iconSet = await awaitFor("the map icon", () =>
    icons.find((event) => event.type === "set") ?? null,
  );
  const icon = a.session.mapIconsOf().get(1);
  log("icon", `id=${icon?.IconID} type=${icon?.Type} style=${icon?.Style}`);
  if (icon === undefined || icon.Type !== 12 || icon.Style !== 0) {
    failures.push(`map icon type/style=${icon?.Type}/${icon?.Style}, expected 12/0`);
  }
  if (icon !== undefined && (icon.Col.r < 200 || icon.Col.g !== 0 || icon.Col.b !== 0)) {
    failures.push(`map icon colour decoded ${JSON.stringify(icon.Col)}, expected red`);
  }
  log("oracle", await awaitLogLine(since, "[icon] "));

  // --- death drop: B dies, A's client-local drop, A claims, 205 lands ----------
  if (a.session.deathDropAmount() !== DEATH_DROP_AMOUNT) {
    failures.push(`A's deathDropAmount=${a.session.deathDropAmount()}, expected ${DEATH_DROP_AMOUNT} (config)`);
  }
  // /kill is SERVER-set health (RPC 14) — the death itself is CLIENT-reported
  // (victim-side model, like the browser does): push the fallen health back.
  const bHome = b.session.classSpawn?.position ?? { x: -279.9, y: 2167.0, z: 106.7 };
  standAt(b.session, bHome, 100); // arm the death latch (a living push, like the game loop)
  const offHealth = b.session.onPlayerEffect((effect) => {
    if (effect.kind === "health") {
      standAt(b.session, bHome, Math.max(0, Math.min(100, effect.health)));
    }
  });
  const dropsBefore = a.session.deathDropsOf().size;
  b.session.chat("/kill");
  const drop = await awaitFor("A's death drop", () => [...a.session.deathDropsOf().values()][0] ?? null, 12_000);
  offHealth();
  log("drop", `amount=${drop.amount} for player ${drop.playerId} at ${drop.position.x.toFixed(1)} ${drop.position.y.toFixed(1)}`);
  if (drop.amount !== DEATH_DROP_AMOUNT) failures.push(`drop amount=${drop.amount}, expected ${DEATH_DROP_AMOUNT}`);
  if (drop.playerId !== bId) failures.push(`drop playerId=${drop.playerId}, expected ${bId}`);
  if (dropsBefore !== 0) failures.push("drops existed before the death");
  // Walk onto it — the claim adds to OUR money and pushes packet 205.
  const before = a.session.money();
  const statsBefore = a.wire.statsSyncs;
  for (let i = 0; i < 8; i++) {
    standAt(a.session, { x: drop.position.x, y: drop.position.y, z: drop.position.z });
    await sleep(120);
  }
  await awaitFor("the claim", () => (a.session.money() === before + DEATH_DROP_AMOUNT ? a.session.money() : null));
  log("drop", `claimed: money ${before} -> ${a.session.money()} (packet-205 sends: ${a.wire.statsSyncs - statsBefore})`);
  if (a.wire.statsSyncs === statsBefore) failures.push("no packet 205 pushed for the claim");
  if (a.session.deathDropsOf().size !== 0) failures.push("drop remains after the claim");
  // The server's own view must match (client-authoritative money via 205).
  a.session.chat("/cashcheck");
  const cashLine = await awaitLogLine(since, "[cashcheck] ");
  log("oracle", cashLine);
  if (!cashLine.includes(`server-money=${DEATH_DROP_AMOUNT}`)) {
    failures.push(`server money view after the claim: "${cashLine}"`);
  }

  console.log(
    failures.length === 0
      ? "PROOF OK: labels (colors/drawDistance/attach/namespaces), gang zones (colours + flash), checkpoints " +
          "(radius + server-side entry oracle), map icons (tracked), and the client-owned death drop " +
          "(spawn at corpse, claim, +5000 via packet 205, server view matched) all verified against the wire + docker logs"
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
  console.error("markers-proof failed:", error);
  process.exit(1);
});
