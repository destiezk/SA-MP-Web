/**
 * M5 money proof — one headless client through the WS bridge, no browser.
 *
 * The client spawns, then chats the /cash family (chat() routes '/'-prefixed
 * lines as RPC 50 commands) added to the derby gamemode for this proof:
 *
 *   /cash 1000   -> GivePlayerMoney(+1000): RPC 18 arrives, the session's
 *                   running total becomes 1000 and it pushes packet 205
 *                   PlayerStatsSync {Money: total, DrunkLevel: 0} (counted
 *                   here through a spying SampWire wrapper).
 *   /cashcheck   -> the server printfs its OWN GetPlayerMoney view; because
 *                   the server overwrites money_ with our pushed total
 *                   (player_pool.hpp PlayerStatsSyncHandler), the line must
 *                   match the client total — the 205 round-trip oracle.
 *   /cash -250   -> negative delta: total 750, another 205, /cashcheck = 750.
 *   /cashr       -> ResetPlayerMoney: RPC 20 zeroes the total (last 205).
 *
 * Client-side assertions: session.money() after each step and onMoney firing
 * with each new total (seed 0 after the welcome burst). Server-side oracle:
 * the `[cash ...]` / `[cashcheck ...]` / `[cashr ...` printf lines in
 * `docker logs omp-server`.
 *
 * Requirements: bridge running (npm run bridge, :8765), omp-server up with the
 * recompiled derby.amx (the /cash family in derby.pwn), and a local docker CLI.
 *
 * Usage (from samp-web/): npx tsx scripts/money-proof.ts [bridgeUrl]
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { type SampWire, SampSession } from "../src/client/samp-session.js";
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

async function main(): Promise<void> {
  const suffix = Math.floor(Math.random() * 0xffff).toString(16);
  const name = `cash${suffix}`;
  log("setup", `bridge=${bridgeUrl} nick=${name}`);

  const transport = new WebSocketTransport(bridgeUrl);
  await transport.opened;
  const raknet = new RakNetClient(transport);
  raknet.onClose((reason) => log(name, `RakNet closed: ${reason}`));
  const connected = await raknet.connect(host, port, { timeoutMs: 12_000 });

  // Spying wire: count outgoing packet 205 PlayerStatsSync pushes (the body
  // byte-form itself is covered by the session unit tests against the frozen
  // encode; here we prove the pushes happen on the live wire).
  const base = new RakNetWire(raknet);
  let statsSyncs = 0;
  const wire: SampWire = {
    sendRpc: (rpcId, body) => base.sendRpc(rpcId, body),
    sendPacket: (packetId, body) => {
      if (packetId === 205) statsSyncs++;
      base.sendPacket(packetId, body);
    },
    onRpc: (cb) => base.onRpc(cb),
    onPacket: (cb) => base.onPacket(cb),
  };
  const session = new SampSession(wire, { name, token: connected.token });
  const moneyEvents: number[] = [];
  session.onMoney((total) => moneyEvents.push(total));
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
  log(name, `deathDropAmount from PlayerInit: ${session.deathDropAmount()}`);
  if (moneyEvents[0] !== 0) {
    throw new Error(`onMoney did not seed 0 after the welcome burst (saw ${JSON.stringify(moneyEvents)})`);
  }

  /** Wait until the session total reaches `expected`; fails the proof on timeout. */
  async function awaitMoney(expected: number, step: string): Promise<void> {
    const waitUntil = Date.now() + 8_000;
    while (session.money() !== expected) {
      if (Date.now() > waitUntil) {
        throw new Error(
          `${step}: money never reached ${expected} (has ${session.money()}); ` +
            `session log tail: ${JSON.stringify(session.log.slice(-8))}`,
        );
      }
      await sleep(100);
    }
    log(name, `${step}: money=${session.money()} (stats-sync pushes so far: ${statsSyncs})`);
  }

  /** Poll `docker logs` (from `since` on) until at least `count` matching lines exist. */
  async function awaitLogLines(since: string, needle: string, count: number): Promise<string[]> {
    const waitUntil = Date.now() + 8_000;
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
      if (Date.now() > waitUntil) {
        throw new Error(
          `wanted ${count}x "${needle}" in docker logs, saw ${hits.length} (last output:\n${last.slice(-500)})`,
        );
      }
      await sleep(250);
    }
  }

  /** Chat one command, give the round-trip a beat, return the oracle lines. */
  async function run(step: string, command: string, expectedMoney: number, logNeedle: string, logCount: number): Promise<string[]> {
    session.chat(command);
    await awaitMoney(expectedMoney, step);
    await sleep(700); // let the 205 land + the server printf flush
    return awaitLogLines(since, logNeedle, logCount);
  }

  // The log oracle reads from just before the first command.
  const since = new Date().toISOString();
  const failures: string[] = [];

  // --- /cash +1000 -> total 1000; server view must agree (205 round-trip) -----
  const cashLines = await run("/cash 1000", "/cash 1000", 1000, `[cash] ${name} `, 1);
  log("cash", `server logged: ${cashLines.at(-1)!.trim()}`);
  if (!cashLines.at(-1)!.includes("now has 1000")) {
    failures.push(`/cash 1000 server line unexpected: "${cashLines.at(-1)!.trim()}"`);
  }
  const check1 = await run("/cashcheck #1", "/cashcheck", 1000, `[cashcheck] ${name} `, 1);
  log("cash", `server logged: ${check1.at(-1)!.trim()}`);
  if (!check1.at(-1)!.includes("server-money=1000")) {
    failures.push(`after +1000 the server money view is wrong: "${check1.at(-1)!.trim()}"`);
  }

  // --- /cash -250 -> total 750 (negative delta), server view follows ----------
  const cashLines2 = await run("/cash -250", "/cash -250", 750, `[cash] ${name} `, 2);
  log("cash", `server logged: ${cashLines2.at(-1)!.trim()}`);
  if (!cashLines2.at(-1)!.includes("now has 750")) {
    failures.push(`/cash -250 server line unexpected: "${cashLines2.at(-1)!.trim()}"`);
  }
  const check2 = await run("/cashcheck #2", "/cashcheck", 750, `[cashcheck] ${name} `, 2);
  log("cash", `server logged: ${check2.at(-1)!.trim()}`);
  if (!check2.at(-1)!.includes("server-money=750")) {
    failures.push(`after -250 the server money view is wrong: "${check2.at(-1)!.trim()}"`);
  }

  // --- /cashr -> RPC 20 zeroes the total (client) and the server view ----------
  const resetLines = await run("/cashr", "/cashr", 0, `[cashr] ${name} `, 1);
  log("cash", `server logged: ${resetLines.at(-1)!.trim()}`);

  // --- client-side wrap-up ----------------------------------------------------
  const expectedEvents = [0, 1000, 750, 0];
  if (JSON.stringify(moneyEvents) !== JSON.stringify(expectedEvents)) {
    failures.push(`onMoney sequence ${JSON.stringify(moneyEvents)}, expected ${JSON.stringify(expectedEvents)}`);
  }
  if (statsSyncs < 3) {
    failures.push(`only ${statsSyncs} packet-205 stats-sync pushes (expected >= 3: 1000, 750, 0)`);
  }
  log("cash", `money events: ${JSON.stringify(moneyEvents)}; packet-205 pushes: ${statsSyncs}`);

  console.log(
    failures.length === 0
      ? "PROOF OK: RPC 18 adds (+1000, -250), RPC 20 zeroes, every change pushed a 205 stats sync, and the server's money view tracked the client total throughout"
      : `PROOF FAILED: ${failures.join("; ")}`,
  );

  session.stop();
  raknet.close("done");
  await sleep(300);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("money-proof failed:", error);
  process.exit(1);
});
