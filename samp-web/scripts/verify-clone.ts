/** O2 anomaly: are RemoteUpdate payloads structured-cloneable (worker postMessage-safe)? */
import { SampSession } from "../src/client/samp-session.js";
import { RakNetClient } from "../src/raknet/client.js";
import { WebSocketTransport } from "../src/raknet/websocket-transport.js";
import { RakNetWire } from "../src/client/raknet-wire.js";

const host = "127.0.0.1", port = 7777;
const log = (...a: unknown[]): void => console.log(`[${new Date().toISOString().slice(11, 23)}]`, ...a);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const transport = new WebSocketTransport(`ws://127.0.0.1:8765/?target=${host}:${port}`);
const raknet = new RakNetClient(transport);
const connected = await raknet.connect(host, port, { timeoutMs: 12_000 });
const session = new SampSession(new RakNetWire(raknet), { name: process.argv[2] ?? "cloneprobe", token: connected.token });
const samples = new Map<string, unknown>();
let total = 0;
session.onRemoteUpdate((u) => {
  total++;
  if (!samples.has(u.type)) samples.set(u.type, u);
});
session.start();
for (let i = 0; i < 100 && session.state !== "spawned"; i++) await sleep(100);
log("spawned; collecting for 12s…");
await sleep(12000);
for (const [type, payload] of samples) {
  try {
    structuredClone(payload);
    log(`CLONE OK   ${type}`);
  } catch (e) {
    log(`CLONE FAIL ${type}: ${(e as Error).message}`);
    log("  payload keys:", Object.keys(payload as object), "data keys:", Object.keys((payload as { data?: object }).data ?? {}));
    try { log("  JSON:", JSON.stringify(payload).slice(0, 200)); } catch { log("  JSON: NOT SERIALIZABLE"); }
  }
}
log(`RESULT total=${total} types=${[...samples.keys()].join(",")}`);
process.exit(0);
