/**
 * M5 weather + world-time + interior proof — one headless client through the
 * WS bridge, no browser.
 *
 * The client joins, snapshots the PlayerInit environment (derby's
 * OnGameModeInit SetWeather(18) / SetWorldTime(20) arrive in the welcome
 * burst), then drives the session's onWorldState bus through the live RPCs:
 *
 *   /weather 8  — RPC 152 SetPlayerWeather {WeatherID u8} (broadcast).
 *   /weather 16 — a second, different weather (rainy countryside).
 *   /wtime 6    — RPC 94 SetPlayerWorldTime {Time u8 HOURS} -> minutes 360.
 *   /int 5 /int 0 — RPC 71 (un-seat) + 156 SetPlayerInterior {Interior u8}
 *                 (two REAL changes — the session starts at 0) + 12
 *                 SetPlayerPosition {Pos vec3} (Ganton): asserts the interior
 *                 events, the position events AND that the server position
 *                 rides the outgoing foot sync (207) — the
 *                 client-authoritative-position override — before any game
 *                 push could consume it (headless never pushes).
 *
 * Determinism (the /td lesson): /weather and /wtime mutate GLOBAL server
 * state, so the proof restores derby's defaults (18 / 20) at the end — the
 * next run's init snapshot sees them again.
 *
 * Server oracle: the [weather]/[wtime]/[int] printfs in docker logs.
 *
 * Requirements: bridge running (npm run bridge, :8765), omp-server up with the
 * recompiled derby.amx (the /weather //wtime //int commands in derby.pwn), and
 * a local docker CLI.
 *
 * Usage (from samp-web/): npx tsx scripts/world-proof.ts [bridgeUrl]
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { BitStream } from "../src/netcode/bitstream.js";
import { PlayerFootSyncCodec } from "../src/netcode/index.js";
import { type SampWire, SampSession, type WorldStateEvent } from "../src/client/samp-session.js";
import { RakNetWire } from "../src/client/raknet-wire.js";
import { RakNetClient } from "../src/raknet/client.js";
import { WebSocketTransport } from "../src/raknet/websocket-transport.js";

const execFileAsync = promisify(execFile);

/** derby.pwn OnGameModeInit defaults — the proof restores them on exit. */
const DERBY_WEATHER = 18;
const DERBY_HOUR = 20;
/** derby's /int target (the OpenSA app's Ganton spawn street). */
const INT_TARGET = { x: 2495, y: -1675, z: 13.4 };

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

/** Wait until the predicate holds; throws with the session log tail on timeout. */
async function until(desc: string, predicate: () => boolean, session: SampSession): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`${desc} (session log tail: ${JSON.stringify(session.log.slice(-10))})`);
    }
    await sleep(100);
  }
}

async function main(): Promise<void> {
  const suffix = Math.floor(Math.random() * 0xffff).toString(16);
  const name = `wpx${suffix}`;
  log("setup", `bridge=${bridgeUrl} nick=${name}`);

  const transport = new WebSocketTransport(bridgeUrl);
  await transport.opened;
  const raknet = new RakNetClient(transport);
  raknet.onClose((reason) => log(name, `RakNet closed: ${reason}`));
  const connected = await raknet.connect(host, port, { timeoutMs: 12_000 });
  const raknetWire = new RakNetWire(raknet);
  // Tee the outgoing wire so the proof can decode what the sync loop actually
  // sends (the money proof's packet-205 spy pattern) — the foot-sync override
  // below needs a REAL 207, not a session-log line.
  const sentPackets: Array<[number, Uint8Array]> = [];
  const teeWire: SampWire = {
    sendRpc: (id, body) => raknetWire.sendRpc(id, body),
    sendPacket: (id, body) => {
      sentPackets.push([id, body]);
      raknetWire.sendPacket(id, body);
    },
    onRpc: (cb) => raknetWire.onRpc(cb),
    onPacket: (cb) => raknetWire.onPacket(cb),
  };
  const session = new SampSession(teeWire, { name, token: connected.token });

  const events: WorldStateEvent[] = [];
  session.onWorldState((state) => events.push(state));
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

  // The log oracle reads from just before the first command.
  const since = new Date().toISOString();
  const failures: string[] = [];

  /** Poll `docker logs` until at least `count` matching lines exist. */
  async function awaitLogLines(needle: string, count: number): Promise<string[]> {
    const untilTs = Date.now() + 8_000;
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
      if (Date.now() > untilTs) {
        throw new Error(`wanted ${count}x "${needle}" in docker logs, saw ${hits.length} (last:\n${last.slice(-400)})`);
      }
      await sleep(250);
    }
  }

  // --- INIT application: the welcome burst seeded the bus -------------------------
  const initEvents = events.filter((event) => event.kind !== "position");
  const initWeather = session.init?.SetWeather;
  const initHour = session.init?.SetWorldTime;
  log("init", `PlayerInit weather=${initWeather} worldTime=${initHour}h gravity=${session.init?.SetGravity}`);
  if (initWeather === undefined || initHour === undefined) {
    failures.push(`init did not carry weather/time (weather=${initWeather} time=${initHour})`);
  } else {
    // The bus must have delivered exactly what the accessors hold (the seed —
    // values are whatever the server globals are; derby's defaults are
    // 18/20 unless a previous run left them mutated).
    const weatherSeed = initEvents.find((event) => event.kind === "weather");
    const timeSeed = initEvents.find((event) => event.kind === "worldTime");
    if (weatherSeed === undefined || weatherSeed.kind !== "weather" || weatherSeed.weather !== initWeather) {
      failures.push(`init weather seed missing/mismatched: ${JSON.stringify(weatherSeed)} vs ${initWeather}`);
    }
    if (timeSeed === undefined || timeSeed.kind !== "worldTime" || timeSeed.minutes !== initHour * 60) {
      failures.push(`init worldTime seed missing/mismatched: ${JSON.stringify(timeSeed)} vs ${initHour * 60}`);
    }
    if (session.weather() !== initWeather || session.worldTime() !== initHour * 60) {
      failures.push(`accessors hold ${session.weather()}/${session.worldTime()} after init`);
    }
    if (initWeather !== DERBY_WEATHER || initHour !== DERBY_HOUR) {
      log("init", `note: server globals are not derby defaults (${DERBY_WEATHER}/${DERBY_HOUR}) — a previous run may have left them; the proof restores them below`);
    }
  }

  // --- /weather <id> -> RPC 152 ----------------------------------------------------
  session.chat(`/weather 8`);
  await until(
    "RPC 152 weather 8 event",
    () => events.some((event) => event.kind === "weather" && event.weather === 8),
    session,
  );
  session.chat(`/weather 16`);
  await until(
    "RPC 152 weather 16 event",
    () => events.some((event) => event.kind === "weather" && event.weather === 16),
    session,
  );
  if (session.weather() !== 16) {
    failures.push(`weather() is ${session.weather()} after /weather 16 (expected 16)`);
  } else {
    log("weather", `RPC 152 applied: 8 -> 16, weather()=${session.weather()}`);
  }

  // --- /wtime 6 -> RPC 94 (hours) -> minutes 360 -----------------------------------
  session.chat(`/wtime 6`);
  await until(
    "RPC 94 worldTime 360 event",
    () => events.some((event) => event.kind === "worldTime" && event.minutes === 360),
    session,
  );
  if (session.worldTime() !== 360) {
    failures.push(`worldTime() is ${session.worldTime()} after /wtime 6 (expected 360)`);
  } else {
    log("wtime", `RPC 94 applied: worldTime()=${session.worldTime()} minutes (06:00)`);
  }

  // --- /int <id> -> RPC 71 + 156 + 12 -------------------------------------------------
  // The session starts at interior 0, so the proof drives TWO real changes
  // (5, then back to 0) — every interior RPC must land as an event. The
  // headless client never pushes a game position, so the server teleport must
  // also ride the outgoing foot sync (the client-authoritative-position
  // override) until something lands on it.
  session.chat(`/int 5`);
  await until(
    "RPC 156 interior 5 event",
    () => events.some((event) => event.kind === "interior" && event.interior === 5),
    session,
  );
  session.chat(`/int 0`);
  await until(
    "RPC 156 interior 0 event",
    () => events.some((event) => event.kind === "interior" && event.interior === 0),
    session,
  );
  const interiors = events.filter((event) => event.kind === "interior");
  if (interiors.length !== 2 || session.interior() !== 0) {
    failures.push(`interior flow wrong: ${JSON.stringify(interiors)}, interior()=${session.interior()}`);
  } else {
    log("int", `RPC 156 applied twice: interior 5 -> 0, interior()=${session.interior()}`);
  }

  const positionEvents = events.filter((event) => event.kind === "position");
  if (positionEvents.length === 0) {
    failures.push("no position event from RPC 12");
  } else {
    const onTarget = positionEvents.every((event) => {
      if (event.kind !== "position") return false;
      const { x, y, z } = event.position;
      return Math.hypot(x - INT_TARGET.x, y - INT_TARGET.y, z - INT_TARGET.z) < 1;
    });
    if (!onTarget) {
      failures.push(`a position event is off the Ganton target: ${JSON.stringify(positionEvents)}`);
    } else {
      log("int", `RPC 12 applied: ${positionEvents.length}x position event at Ganton`);
    }
    // The override semantics ON THE WIRE: every outgoing foot sync after the
    // RPC must carry the SERVER's position (the client-authoritative-position
    // override — a game push landing on the spot is what clears it, and none
    // can happen headless).
    await until("a foot sync carrying the server position", () => {
      const feet = sentPackets.filter(([id]) => id === 207);
      if (feet.length === 0) return false;
      const decoded = PlayerFootSyncCodec.decode!(new BitStream(feet.at(-1)![1]));
      if (decoded === null) return false;
      return Math.hypot(
        decoded.Position.x - INT_TARGET.x,
        decoded.Position.y - INT_TARGET.y,
        decoded.Position.z - INT_TARGET.z,
      ) < 2;
    }, session);
    const lastFoot = PlayerFootSyncCodec.decode!(
      new BitStream(sentPackets.filter(([id]) => id === 207).at(-1)![1]),
    );
    log(
      "int",
      `foot sync 207 carries the override: (${lastFoot!.Position.x.toFixed(1)}, ${lastFoot!.Position.y.toFixed(1)}, ${lastFoot!.Position.z.toFixed(1)})`,
    );
  }

  // --- server oracle: every proof printf ---------------------------------------------
  await sleep(500); // let the printfs flush
  const oracleLines = [
    ...(await awaitLogLines("[weather]", 2)),
    ...(await awaitLogLines("[wtime]", 1)),
    ...(await awaitLogLines("[int]", 2)),
  ];
  log("server", `${oracleLines.length} oracle lines:`);
  for (const line of oracleLines) {
    log("server", `  ${line.trim()}`);
  }
  if (!oracleLines.every((line) => line.includes(name))) {
    failures.push("an oracle line belongs to another player");
  }

  // --- determinism: restore derby's globals for the next run -------------------------
  session.chat(`/weather ${DERBY_WEATHER}`);
  session.chat(`/wtime ${DERBY_HOUR}`);
  await until(
    "weather/time restored",
    () =>
      events.some((event) => event.kind === "weather" && event.weather === DERBY_WEATHER) &&
      events.some((event) => event.kind === "worldTime" && event.minutes === DERBY_HOUR * 60),
    session,
  );
  log("restore", `server globals back to derby defaults (${DERBY_WEATHER}/${DERBY_HOUR})`);

  console.log(
    failures.length === 0
      ? `PROOF OK: PlayerInit seeded weather ${initWeather}/time ${initHour}h onto the bus; /weather 8->16 (RPC 152), /wtime 6 (RPC 94 -> 360 min), /int (RPC 156 interior 0 + RPC 12 Ganton, override riding the foot sync) — all decoded, applied and logged by the server.`
      : `PROOF FAILED: ${failures.join("; ")}`,
  );

  session.stop();
  raknet.close("done");
  await sleep(300);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("world-proof failed:", error);
  process.exit(1);
});
