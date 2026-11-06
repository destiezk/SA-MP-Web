/**
 * O2 stream-anomaly isolation (2026-10-19): the browser (worker + WS bridge
 * path) sees ZERO remoteUpdate events while every other event type flows and
 * the headless UDP path streams fine (verify-vw). This script joins through
 * the SAME WS bridge the browser uses and watches for stream-ins while a
 * walker walks nearby. If stream-ins flow here, the bridge/WS transport is
 * exonerated and the bug is browser-worker-specific; if they don't, the
 * bridge/WS leg is the drop point.
 *
 * Usage: npx tsx scripts/verify-ws-stream.ts [nick] [seconds]
 * (start scripts/verify-walker.ts <other-nick> <seconds> separately)
 */
import { SampSession } from "../src/client/samp-session.js";
import { RakNetClient } from "../src/raknet/client.js";
import { WebSocketTransport } from "../src/raknet/websocket-transport.js";
import { RakNetWire } from "../src/client/raknet-wire.js";

const host = "127.0.0.1";
const port = 7777;
const nick = process.argv[2] ?? "wsprobe1";
const totalMs = Number(process.argv[3] ?? 40) * 1000;

const log = (...a: unknown[]): void => console.log(`[${new Date().toISOString().slice(11, 23)}]`, ...a);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const transport = new WebSocketTransport(`ws://127.0.0.1:8765/?target=${host}:${port}`);
const raknet = new RakNetClient(transport);
let streamIns = 0;
let remoteUpdates = 0;
let chats = 0;

const connected = await raknet.connect(host, port, { timeoutMs: 12_000 });
log("raknet connected, token", connected.token);
const session = new SampSession(new RakNetWire(raknet), { name: nick, token: connected.token, classSelection: false });
session.onRemoteUpdate((u) => {
  remoteUpdates++;
  if (u.type === "streamIn") {
    streamIns++;
    log("STREAM-IN player", u.playerId);
  }
});
session.onChat(() => {
  chats++;
});
session.start();
for (let i = 0; i < 100 && session.state !== "spawned"; i++) await sleep(100);
log("session state:", session.state);

const t0 = Date.now();
while (Date.now() - t0 < totalMs) {
  await sleep(5000);
  log(`alive remoteUpdates=${remoteUpdates} streamIns=${streamIns} chats=${chats} players=${JSON.stringify(session.playersOf ? session.playersOf() : session.players)}`);
}
log(`RESULT remoteUpdates=${remoteUpdates} streamIns=${streamIns} chats=${chats}`);
process.exit(0);
