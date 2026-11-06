/**
 * M6 public-server compatibility probe (headless, Node, UDP direct — no bridge, no browser).
 *
 * Queries a real SA-MP / open.mp server (info + rules), joins ONCE as a plain 0.3.7-R5
 * client for a bounded time (~10 s by default), records what the server actually sends
 * (RPC/packet histograms, decode failures, the session state timeline, dialogs, chat,
 * world state counts, PlayerInit facts, denial/close reasons), disconnects cleanly and
 * writes a JSON report + a human summary. One connection, one server, a few seconds:
 * this is a bounded compatibility probe.
 *
 * Usage (from samp-web/):
 *   npm run probe:public -- <host> <port> [seconds] [--query-only] [--manual-class]
 *   npx tsx scripts/public-probe.ts <host:port> [nick] [seconds] [flags]   (legacy form)
 * Report: docs/m6/<host>_<port>.json
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { RakNetClient } from "../src/raknet/client.js";
import { BASE_QUERY_SIZE, queryInfo, queryPing, rawQuery } from "../src/raknet/query.js";
import { UdpTransport } from "../src/raknet/udp-transport.js";
import { RakNetWire } from "../src/client/raknet-wire.js";
import { SampSession, type SessionState } from "../src/client/samp-session.js";
import { RPC } from "../src/netcode/ids.js";

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith("--")));
const rest = argv.filter((a) => !a.startsWith("--"));
// npm form: <host> <port> [seconds]; legacy form: <host:port> [nick] [seconds].
let host: string;
let port: number;
let nick = `webprobe${Math.floor(Math.random() * 900 + 100)}`;
let seconds = 10;
if (rest.length >= 2 && !rest[0]!.includes(":")) {
  host = rest[0]!;
  port = Number(rest[1] ?? 7777);
  seconds = Number(rest[2] ?? 10) || 10;
} else {
  const target = rest[0] ?? "127.0.0.1:7777";
  [host, port] = [target.split(":")[0]!, Number(target.split(":")[1] ?? 7777)];
  nick = rest[1] ?? nick;
  seconds = Number(rest[2] ?? 10) || 10;
}
const queryOnly = flags.has("--query-only");
const manualClass = flags.has("--manual-class");
const REPORT_DIR = join(process.cwd(), "docs", "m6");

const RPC_NAME_BY_ID = new Map<number, string>();
for (const [name, id] of Object.entries(RPC)) {
  if (!RPC_NAME_BY_ID.has(id)) RPC_NAME_BY_ID.set(id, name);
}

/**
 * Latin1-decoded SESSION strings (chat/dialog/gametext — the frozen netcode decodes
 * huffman strings as latin1) re-read as windows-1251 for Russian servers. Query-side
 * strings (queryInfo/rules) are ALREADY CP1251-decoded by query.ts — do not double-decode.
 */
const cp1251 = new TextDecoder("windows-1251");
function ru(text: string): string {
  const bytes = Uint8Array.from(text, (ch) => ch.charCodeAt(0) & 0xff);
  return cp1251.decode(bytes);
}

function log(tag: string, ...args: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 23)}] [${tag}]`, ...args);
}
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 'r' — server rules (u16 count, then len8+name, len8+value pairs; CP1251 strings). */
async function queryRules(): Promise<Record<string, string>> {
  const res = await rawQuery(host, port, "r", { timeoutMs: 4000 });
  const body = res.subarray(BASE_QUERY_SIZE);
  let off = 0;
  const count = body[off]! | (body[off + 1]! << 8);
  off += 2;
  const rules: Record<string, string> = {};
  for (let i = 0; i < count && off < body.length; i++) {
    const nameLen = body[off++]!;
    const name = cp1251.decode(body.subarray(off, off + nameLen));
    off += nameLen;
    const valueLen = body[off++]!;
    const value = cp1251.decode(body.subarray(off, off + valueLen));
    off += valueLen;
    rules[name] = value;
  }
  return rules;
}

async function main(): Promise<void> {
  const report: Record<string, unknown> = { target: `${host}:${port}`, nick, at: new Date().toISOString() };
  log("query", `${host}:${port}`);
  const info = await queryInfo(host!, port, { timeoutMs: 4000 });
  const ping = await queryPing(host!, port, { timeoutMs: 4000 }).catch(() => -1);
  let rules: Record<string, string> = {};
  try {
    rules = await queryRules();
  } catch (error) {
    rules = { error: String(error) };
  }
  report.info = { ...info, ping };
  report.rules = rules;
  log("query", `"${info.hostname}" mode="${info.gamemode}" ${info.players}/${info.maxPlayers} ping=${ping} rules=${JSON.stringify(rules)}`);
  if (queryOnly) {
    finish(report);
    return;
  }

  const rpcHistogram = new Map<number, number>();
  const packetHistogram = new Map<number, number>();
  const timeline: Array<{ t: number; state: SessionState | string }> = [];
  const started = Date.now();
  const stamp = (): number => Date.now() - started;

  const transport = new UdpTransport(host!, port);
  const raknet = new RakNetClient(transport);
  let closeReason = "";
  raknet.onClose((reason) => {
    closeReason = reason;
    timeline.push({ t: stamp(), state: `raknet closed: ${reason}` });
    log("raknet", `closed: ${reason}`);
  });
  log("join", "RakNet handshake …");
  let connected;
  try {
    connected = await raknet.connect(host!, port, { timeoutMs: 12_000 });
  } catch (error) {
    report.join = { error: String(error) };
    log("join", `FAILED: ${String(error)}`);
    finish(report);
    return;
  }
  timeline.push({ t: stamp(), state: "raknet connected" });
  const wire = new RakNetWire(raknet);
  const onRpc0 = wire.onRpc.bind(wire);
  wire.onRpc = (cb) => {
    onRpc0((id, body) => {
      rpcHistogram.set(id, (rpcHistogram.get(id) ?? 0) + 1);
      cb(id, body);
    });
  };
  const onPacket0 = wire.onPacket.bind(wire);
  wire.onPacket = (cb) => {
    onPacket0((id, body) => {
      packetHistogram.set(id, (packetHistogram.get(id) ?? 0) + 1);
      cb(id, body);
    });
  };
  const session = new SampSession(wire, {
    name: nick,
    token: connected.token,
    classSelection: manualClass,
    spawnRetryMs: 10_000, // a denied spawn (login dialogs) retries gently
  });
  const chat: string[] = [];
  session.onChat((line) => {
    if (chat.length < 40) chat.push(ru(line.text));
  });
  const dialogs: unknown[] = [];
  session.onDialog((dialog) => {
    if (dialog !== null) {
      dialogs.push({
        t: stamp(),
        id: dialog.ID,
        style: dialog.Style,
        title: ru(dialog.Title),
        buttons: [ru(dialog.FirstButton), ru(dialog.SecondButton)],
        body: ru(dialog.Body).slice(0, 300),
      });
      log("dialog", `#${dialog.ID} style=${dialog.Style} "${ru(dialog.Title)}" [${ru(dialog.FirstButton)}|${ru(dialog.SecondButton)}]`);
    }
  });
  const gameTexts: string[] = [];
  session.onGameText((event) => gameTexts.push(`${event.Style}:${ru(event.Text)}`));
  let textdraws = 0;
  session.onTextdraw((event) => {
    if (event.type === "show") textdraws++;
  });
  const worldCounts = { objects: 0, pickups: 0, explosions: 0, removedBuildings: 0, attached: 0 };
  session.onWorldEvent((event) => {
    if (event.type === "objectCreate") worldCounts.objects++;
    else if (event.type === "pickupCreate") worldCounts.pickups++;
    else if (event.type === "explosion") worldCounts.explosions++;
    else if (event.type === "removeBuilding") worldCounts.removedBuildings++;
    else if (event.type === "attachedObject") worldCounts.attached++;
  });
  let labels = 0;
  session.onTextLabel((event) => {
    if (event.type === "show") labels++;
  });
  let zones = 0;
  session.onGangZone((event) => {
    if (event.type === "show") zones++;
  });
  const effects: string[] = [];
  session.onPlayerEffect((effect) => {
    if (effects.length < 60) effects.push(effect.kind);
  });
  const cameraEvents: string[] = [];
  session.onCamera((event) => {
    if (cameraEvents.length < 30) cameraEvents.push(event.type);
  });
  let remoteUpdates = 0;
  const remoteKinds = new Map<string, number>();
  session.onRemoteUpdate((update) => {
    remoteUpdates++;
    remoteKinds.set(update.type, (remoteKinds.get(update.type) ?? 0) + 1);
  });
  session.start();
  timeline.push({ t: stamp(), state: "PlayerConnect sent" });

  let lastState: string = session.state;
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline && closeReason === "") {
    if (session.state !== lastState) {
      lastState = session.state;
      timeline.push({ t: stamp(), state: session.state });
      log("state", session.state);
      if (session.state === "spawned") {
        // Keep the server's view honest: push a living foot state at the class spawn.
        const spawn = session.classSpawn?.position ?? { x: 0, y: 0, z: 10 };
        session.setLocalState({ position: spawn, health: 100, armour: 0 });
      }
    }
    await sleep(100);
  }
  if (manualClass && session.state === "classSelection") {
    timeline.push({ t: stamp(), state: "manual mode: stayed in class selection by design" });
  }

  const init = session.init;
  report.join = {
    durationMs: stamp(),
    finalState: session.state,
    closeReason,
    deniedReason: session.deniedReasonName(),
    timeline,
    playerInit: init
      ? {
          myId: init.PlayerID,
          serverName: ru(init.ServerName),
          classCount: init.SetSpawnInfoCount,
          onFootRate: init.OnFootRate,
          inCarRate: init.InCarRate,
          weaponRate: init.WeaponRate,
          lagCompensation: init.LagCompensation,
          vehicleModelsBytes: init.VehicleModels?.length ?? 0,
          nameTags: init.ShowNameTags,
          playerMarkers: init.ShowPlayerMarkers,
          weather: init.SetWeather,
          worldTime: init.SetWorldTime,
          gravity: init.SetGravity,
          zoneNames: init.EnableZoneNames,
          usePlayerPedAnims: init.UsePlayerPedAnims,
        }
      : null,
    classSpawn: session.classSpawn,
    players: session.players.size,
    playerNames: [...session.players.values()].slice(0, 12).map((p) => `${p.id}:${ru(p.name)}`),
    vehicles: session.vehicles.size,
    pickups: session.pickupsOf().size,
    labels,
    zones,
    textdraws,
    gameTexts: gameTexts.slice(0, 10),
    worldCounts,
    dialogs,
    chat,
    effects: [...new Set(effects)],
    cameraEvents: [...new Set(cameraEvents)],
    remoteUpdates,
    remoteKinds: Object.fromEntries(remoteKinds),
    rpcHistogram: [...rpcHistogram.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([id, count]) => ({ id, name: RPC_NAME_BY_ID.get(id) ?? "UNKNOWN", count })),
    packetHistogram: Object.fromEntries(packetHistogram),
    decodeFailures: session.log.filter((line) => /FAILED|failed|unknown rpc|dropped/i.test(line)).slice(0, 40),
    logTail: session.log.slice(-40),
  };

  log("summary", `state=${session.state} close="${closeReason}" denied=${session.deniedReasonName() ?? "-"} rpcs=${[...rpcHistogram.values()].reduce((a, b) => a + b, 0)} players=${session.players.size} vehicles=${session.vehicles.size} dialogs=${dialogs.length} textdraws=${textdraws} labels=${labels} objects=${worldCounts.objects} pickups=${worldCounts.pickups}`);
  const unknown = [...rpcHistogram.keys()].filter((id) => !RPC_NAME_BY_ID.has(id));
  if (unknown.length > 0) log("summary", `UNKNOWN RPC ids: ${unknown.join(", ")}`);
  session.stop();
  raknet.close("probe done");
  await sleep(300);
  finish(report);
}

function finish(report: Record<string, unknown>): void {
  const dir = REPORT_DIR;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${host.replace(/[^a-z0-9.-]/gi, "_")}_${port}.json`);
  writeFileSync(file, JSON.stringify(report, null, 2));
  log("report", file);
  setTimeout(() => process.exit(0), 100);
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
