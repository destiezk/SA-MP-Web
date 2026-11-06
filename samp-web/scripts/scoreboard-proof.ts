/**
 * M5 scoreboard proof — two probe clients through the WS bridge, no browser.
 *
 * Both clients spawn, the session's scoreboard poll fires (one empty RPC 155
 * request on spawn, then every 3 s — the vanilla cadence; the server caches
 * replies per 3 s window, player_pool.hpp), and after >3 s BOTH clients must
 * hold a board (session.playerBoard) containing BOTH player ids with numeric
 * score+ping — i.e. the real open.mp server answered RPC 155 for everyone
 * including ourselves (the derby gamemode awards kill scores server-side).
 *
 * Requirements: bridge running (npm run bridge, :8765) and the open.mp server
 * up (:7777). Any gamemode works — no vehicles needed here.
 *
 * Usage (from samp-web/): npx tsx scripts/scoreboard-proof.ts [bridgeUrl]
 */
import { type BoardEntry, SampSession } from "../src/client/samp-session.js";
import { RakNetWire } from "../src/client/raknet-wire.js";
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

/** >3 s so at least one server-accepted RPC 155 request/reply pair lands. */
const WAIT_MS = 4_500;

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

/** One ASCII table row — the printed board mirrors what the TAB panel shows. */
function boardRow(entry: BoardEntry): string {
  const score = entry.score === undefined ? "-" : String(entry.score);
  const ping = entry.ping === undefined ? "-" : String(entry.ping);
  return `  ${String(entry.id).padStart(3)}  ${entry.name.padEnd(24)} score=${score.padStart(4)} ping=${ping.padStart(4)}` +
    `${entry.isNpc ? " [NPC]" : ""}`;
}

async function main(): Promise<void> {
  const suffix = Math.floor(Math.random() * 0xffff).toString(16);
  log("setup", `bridge=${bridgeUrl}`);

  const a = await connectProbe(`sbA${suffix}`);
  const b = await connectProbe(`sbB${suffix}`);
  const idA = a.session.init?.PlayerID ?? -1;
  const idB = b.session.init?.PlayerID ?? -1;
  log("board", `playerIds: A=${idA} B=${idB}`);

  // B joins last: give the server a moment to send A's PlayerJoin to B, then
  // wait past the 3 s reply cache window so both boards refresh.
  await sleep(WAIT_MS);

  // --- transcript + assertions ------------------------------------------------
  const failures: string[] = [];
  for (const [tag, probe] of [["A", a], ["B", b]] as const) {
    const board = probe.session.playerBoard();
    log(tag, `board (${board.length} rows):`);
    for (const entry of board) log(tag, boardRow(entry));
    // Both ids must be present with numeric score+ping (idA is A's own row —
    // synthesized from the RPC 155 self entry; idB arrives via PlayerJoin).
    for (const id of [idA, idB]) {
      const row = board.find((entry) => entry.id === id);
      if (row === undefined) {
        failures.push(`${tag}: player ${id} missing from the board`);
      } else if (typeof row.score !== "number" || typeof row.ping !== "number") {
        failures.push(`${tag}: player ${id} score/ping not numeric (score=${row.score}, ping=${row.ping})`);
      }
    }
  }

  console.log(
    failures.length === 0
      ? "PROOF OK: both clients hold a scoreboard with both players (score+ping via RPC 155)"
      : `PROOF FAILED: ${failures.join("; ")}`,
  );

  a.session.stop();
  b.session.stop();
  a.raknet.close("done");
  b.raknet.close("done");
  await sleep(300);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("scoreboard-proof failed:", error);
  process.exit(1);
});
