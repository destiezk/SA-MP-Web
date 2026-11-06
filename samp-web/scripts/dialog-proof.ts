/**
 * M5 dialog proof — one headless client through the WS bridge, no browser.
 *
 * The client spawns, chats `/dlg` (session chat = RPC 101) and the derby
 * gamemode (see omp-server/gamemodes/derby.pwn) answers with a LIST dialog via
 * RPC 61. The session must fire onDialog with the decoded fields; the client
 * then responds (RPC 62, response 1 = first button, item 1) and the same round
 * runs again with `/dlgi` (INPUT, answered with typed text). The server-side
 * OnDialogResponse printf (`[dlg] id=... resp=... item=... text=...`) in
 * `docker logs omp-server` is the independent oracle that the responses
 * actually arrived and decoded correctly.
 *
 * Requirements: bridge running (npm run bridge, :8765), omp-server up with the
 * recompiled derby.amx (see the /dlg + /dlgi commands and OnDialogResponse in
 * derby.pwn), and a local docker CLI that can read the container's logs.
 *
 * Usage (from samp-web/): npx tsx scripts/dialog-proof.ts [bridgeUrl]
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { type ShowDialog, SampSession } from "../src/client/samp-session.js";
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

/** Dialog ids assigned by the /dlg + /dlgi commands in derby.pwn. */
const DIALOG_LIST_ID = 900;
const DIALOG_INPUT_ID = 901;

function log(tag: string, ...args: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 23)}] [${tag}]`, ...args);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function connectProbe(name: string): Promise<{ raknet: RakNetClient; session: SampSession }> {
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

/** Wait until the server shows us dialog `id`; fails the proof on timeout. */
async function awaitDialog(session: SampSession, id: number): Promise<ShowDialog> {
  const deadline = Date.now() + 8_000;
  for (;;) {
    const dialog = session.currentDialog();
    if (dialog !== null && dialog.ID === id) {
      return dialog;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `dialog ${id} never arrived (current=${session.currentDialog()?.ID ?? "none"}); ` +
          `session log tail: ${JSON.stringify(session.log.slice(-8))}`,
      );
    }
    await sleep(100);
  }
}

/** Poll `docker logs` (from `since` on) until the expected [dlg] line shows up. */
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
  log("setup", `bridge=${bridgeUrl}`);

  const { raknet, session } = await connectProbe(`dlg${suffix}`);
  const failures: string[] = [];

  // The log oracle reads from just before the first chat command.
  const since = new Date().toISOString();

  // --- /dlg: LIST dialog, answer with the FIRST button + row 1 ----------------
  session.chat("/dlg");
  const list = await awaitDialog(session, DIALOG_LIST_ID);
  log("dlg", `dialog 900 shown: style=${list.Style} title="${list.Title}" rows=${list.Body.split("\n").length}`);
  if (list.Style !== 2) failures.push(`/dlg dialog style=${list.Style}, expected 2 (LIST)`);
  if (!list.Body.includes("Bravo")) failures.push(`/dlg body missing the Bravo row: "${list.Body}"`);
  session.respondDialog(1, 1, "Bravo"); // Enter on row 1
  if (session.currentDialog() !== null) failures.push("respondDialog did not clear the dialog");
  const listLine = await awaitLogLine(since, `[dlg] id=${DIALOG_LIST_ID} `);
  log("dlg", `server logged: ${listLine}`);
  if (!listLine.includes("resp=1") || !listLine.includes("item=1") || !listLine.includes("text=Bravo")) {
    failures.push(`unexpected LIST response line: "${listLine}"`);
  }

  // --- /dlgi: INPUT dialog, answer with typed text ----------------------------
  session.chat("/dlgi");
  const input = await awaitDialog(session, DIALOG_INPUT_ID);
  log("dlg", `dialog 901 shown: style=${input.Style} title="${input.Title}"`);
  if (input.Style !== 1) failures.push(`/dlgi dialog style=${input.Style}, expected 1 (INPUT)`);
  const typed = `hello-from-web-${suffix}`;
  session.respondDialog(1, -1, typed);
  const inputLine = await awaitLogLine(since, `[dlg] id=${DIALOG_INPUT_ID} `);
  log("dlg", `server logged: ${inputLine}`);
  if (!inputLine.includes("resp=1") || !inputLine.includes("item=-1") || !inputLine.includes(`text=${typed}`)) {
    failures.push(`unexpected INPUT response line: "${inputLine}"`);
  }

  console.log(
    failures.length === 0
      ? "PROOF OK: /dlg showed a LIST (RPC 61), RPC 62 reached OnDialogResponse (item 1), and /dlgi round-tripped input text"
      : `PROOF FAILED: ${failures.join("; ")}`,
  );

  session.stop();
  raknet.close("done");
  await sleep(300);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("dialog-proof failed:", error);
  process.exit(1);
});
