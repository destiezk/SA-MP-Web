/**
 * M5 textdraw wiring proof — one headless client through the WS bridge, no browser.
 *
 * The client spawns, chats the derby gamemode's textdraw commands and asserts the
 * session's textdraw bus (RPC 134/135/105, relayed verbatim) delivers what the
 * script showed:
 *
 *   /td   — RPC 134 PlayerShowTextDraw for a global-pool draw: text "DERBY PROOF",
 *           font 2 (Style), right alignment (pawn 3 -> wire 2), red letter colour
 *           (0xFF0000FF as 0xRRGGBBAA), position (500, 150), letter size (0.5, 1).
 *   /td2  — a second RPC 134: font 1, UseBox on, ~n~ list text, box colour 50% black.
 *   /tds  — RPC 105 PlayerTextDrawSetString on the first draw: "CHANGED 1".
 *   /tdh  — RPC 135 PlayerHideTextDraw for BOTH shown ids.
 *
 * Server oracle: the [td]/[td2]/[tds]/[tdh] printfs in docker logs.
 *
 * Requirements: bridge running (npm run bridge, :8765), omp-server up with the
 * recompiled derby.amx (the /td family in derby.pwn), and a local docker CLI.
 *
 * Usage (from samp-web/): npx tsx scripts/textdraw-proof.ts [bridgeUrl]
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  type SampWire,
  SampSession,
  type TextdrawEvent,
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
  const name = `tdpx${suffix}`;
  log("setup", `bridge=${bridgeUrl} nick=${name}`);

  const transport = new WebSocketTransport(bridgeUrl);
  await transport.opened;
  const raknet = new RakNetClient(transport);
  raknet.onClose((reason) => log(name, `RakNet closed: ${reason}`));
  const connected = await raknet.connect(host, port, { timeoutMs: 12_000 });
  const session = new SampSession(new RakNetWire(raknet), { name, token: connected.token });

  const events: TextdrawEvent[] = [];
  session.onTextdraw((event) => events.push(event));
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

  // --- /td -> RPC 134 for the global-pool corner draw ---------------------------
  session.chat("/td");
  await until(
    "RPC 134 show for DERBY PROOF",
    () => events.some((e) => e.type === "show" && e.data.Text === "DERBY PROOF"),
    session,
  );
  const corner = events.find((e) => e.type === "show" && e.data.Text === "DERBY PROOF")!;
  const draw = "data" in corner ? corner.data : null;
  if (draw === null || draw.PlayerTextDraw !== false) {
    failures.push("corner draw is not in the GLOBAL pool (PlayerTextDraw != false)");
  } else {
    if (draw.Style !== 2) failures.push(`corner Style=${draw.Style} (expected font 2)`);
    if (draw.Alignment !== 2) failures.push(`corner Alignment=${draw.Alignment} (expected wire 2 = pawn right)`);
    if (draw.LetterColour.r !== 0xff || draw.LetterColour.g !== 0 || draw.LetterColour.b !== 0) {
      failures.push(`corner LetterColour=${JSON.stringify(draw.LetterColour)} (expected red)`);
    }
    if (draw.Position.x !== 500 || draw.Position.y !== 150) {
      failures.push(`corner Position=${draw.Position.x},${draw.Position.y} (expected 500,150)`);
    }
    if (draw.LetterSize.x !== 0.5 || draw.LetterSize.y !== 1) {
      failures.push(`corner LetterSize=${draw.LetterSize.x},${draw.LetterSize.y} (expected 0.5,1)`);
    }
    if (draw.Proportional !== true) failures.push("corner Proportional != true");
    if (draw.Outline !== 1) failures.push(`corner Outline=${draw.Outline} (expected 1)`);
    log("td", `show g${draw.TextDrawID}: "${draw.Text}" style=${draw.Style} align=${draw.Alignment} pos=${draw.Position.x},${draw.Position.y}`);
  }

  // --- /td2 -> a second RPC 134, box + list style -------------------------------
  session.chat("/td2");
  await until(
    "RPC 134 show for the box list",
    () => events.some((e) => e.type === "show" && e.data.Text.includes("PROOF LIST")),
    session,
  );
  const box = events.find((e) => e.type === "show" && e.data.Text.includes("PROOF LIST"))!;
  const boxDraw = "data" in box ? box.data : null;
  if (boxDraw === null || boxDraw.PlayerTextDraw !== false) {
    failures.push("box draw is not in the GLOBAL pool");
  } else {
    if (boxDraw.Style !== 1) failures.push(`box Style=${boxDraw.Style} (expected font 1)`);
    if (boxDraw.UseBox !== true) failures.push("box UseBox != true");
    if (!boxDraw.Text.includes("~n~")) failures.push(`box text has no ~n~: "${boxDraw.Text}"`);
    if (boxDraw.BoxColour.a !== 0x80 || boxDraw.BoxColour.r !== 0) {
      failures.push(`box BoxColour=${JSON.stringify(boxDraw.BoxColour)} (expected 50% black)`);
    }
    if (boxDraw.TextSize.x !== 150) failures.push(`box TextSize.x=${boxDraw.TextSize.x} (expected 150)`);
    // open.mp wire codes (TextDraws/textdraw.hpp): Default=0, Left=1, Right=2, Center=4 —
    // the pawn-centred box arrives as 4, NOT the "pawn minus one" 1.
    if (boxDraw.Alignment !== 4) failures.push(`box Alignment=${boxDraw.Alignment} (expected wire 4 = pawn centre)`);
    log("td2", `show g${boxDraw.TextDrawID}: "${boxDraw.Text.replace(/~n~/g, "\\n")}" box=${boxDraw.UseBox}`);
  }

  // --- /tds -> RPC 105 PlayerTextDrawSetString on the corner draw ---------------
  session.chat("/tds");
  await until(
    "RPC 105 setString to CHANGED 1",
    () => events.some((e) => e.type === "setString" && e.data.Text === "CHANGED 1"),
    session,
  );
  const set = events.find((e) => e.type === "setString")!;
  const setId = "data" in set ? set.data : null;
  if (setId === null || setId.TextDrawID !== (draw?.TextDrawID ?? -1) || setId.PlayerTextDraw !== false) {
    failures.push(`setString targeted the wrong id: ${JSON.stringify(setId)}`);
  } else {
    log("tds", `setString g${setId.TextDrawID} -> "${setId.Text}"`);
  }

  // --- /tdh -> RPC 135 hides for BOTH shown ids ----------------------------------
  session.chat("/tdh");
  const shownIds = [draw?.TextDrawID, boxDraw?.TextDrawID].filter((id): id is number => id !== undefined);
  await until(
    "RPC 135 hides for both draws",
    () => shownIds.every((id) => events.some((e) => e.type === "hide" && e.data.TextDrawID === id && !e.data.PlayerTextDraw)),
    session,
  );
  const hides = events.filter((e) => e.type === "hide");
  if (hides.length !== shownIds.length) {
    failures.push(`${hides.length} hide events (expected exactly ${shownIds.length})`);
  } else {
    log("tdh", `hide ids: ${hides.map((e) => (e.type === "hide" ? e.data.TextDrawID : -1)).join(", ")}`);
  }

  // --- server oracle: every proof printf -----------------------------------------
  await sleep(500); // let the printfs flush
  const tdLines = [
    ...(await awaitLogLines("[td] ", 1)),
    ...(await awaitLogLines("[td2]", 1)),
    ...(await awaitLogLines("[tds]", 1)),
    ...(await awaitLogLines("[tdh]", 1)),
  ];
  log("server", `${tdLines.length} oracle lines:`);
  for (const line of tdLines) {
    log("server", `  ${line.trim()}`);
  }
  if (!tdLines.every((line) => line.includes(name))) {
    failures.push("an oracle line belongs to another player");
  }

  console.log(
    failures.length === 0
      ? `PROOF OK: /td showed the corner draw decoded verbatim (global pool, font 2, red, right-aligned, 500/150), /td2 the box+list draw (font 1, UseBox, ~n~ lines), /tds pushed RPC 105 "CHANGED 1" onto it, /tdh hid both via RPC 135 — the session's onTextdraw bus relayed every payload.`
      : `PROOF FAILED: ${failures.join("; ")}`,
  );

  session.stop();
  raknet.close("done");
  await sleep(300);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("textdraw-proof failed:", error);
  process.exit(1);
});
