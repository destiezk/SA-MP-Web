/**
 * Finding-3 diagnostic: join, spawn, hold a STATIC local state at the class spawn
 * (the rpc-proof-a pattern) and print every streamIn/streamOut with live positions.
 * Settles whether the server streams players for a client in the browser's exact
 * server-side situation (derby seat ping-pong included).
 *
 * Usage: npx tsx scripts/verify-observer.ts <nick> <seconds>
 */
import { SampSession } from "../src/client/samp-session.js";
import { RakNetClient } from "../src/raknet/client.js";
import { queryInfo } from "../src/raknet/query.js";
import { UdpTransport } from "../src/raknet/udp-transport.js";
import { RakNetWire } from "../src/client/raknet-wire.js";

const host = "127.0.0.1";
const port = 7777;
const name = process.argv[2] ?? `obs${Math.floor(Math.random() * 9000 + 1000)}`;
const durationMs = Number(process.argv[3] ?? 60) * 1000;

function log(...args: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 23)}]`, ...args);
}

async function main(): Promise<void> {
  await queryInfo(host, port);
  const raknet = new RakNetClient(new UdpTransport(host, port));
  const connected = await raknet.connect(host, port, { timeoutMs: 12_000 });
  const wire = new RakNetWire(raknet);
  const session = new SampSession(wire, { name, token: connected.token });
  session.start();

  for (let i = 0; i < 100 && session.state !== "spawned"; i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  if (session.state !== "spawned") {
    log(`never spawned (state=${session.state})`);
    process.exit(1);
  }
  const spawn = session.classSpawn;
  if (spawn === null) {
    log("no class spawn info");
    process.exit(1);
  }
  log(
    `spawned id=${session.init?.PlayerID} at ${spawn.position.x.toFixed(1)} ${spawn.position.y.toFixed(1)} ${spawn.position.z.toFixed(1)} — holding static, logging stream events`,
  );

  session.onRemoteUpdate((update) => {
    if (update.type === "streamIn") {
      log(
        `STREAM-IN player=${update.playerId} skin=${update.data.Skin} pos=${update.data.Pos.x.toFixed(1)} ${update.data.Pos.y.toFixed(1)} ${update.data.Pos.z.toFixed(1)}`,
      );
    } else if (update.type === "streamOut") {
      log(`STREAM-OUT player=${update.playerId}`);
    }
  });

  // Hold the spawn pose (static foot sync — the headless proof pattern).
  const hold = { position: { ...spawn.position }, health: 100 };
  const timer = setInterval(() => {
    session.setLocalState(hold as never);
  }, 100);

  await new Promise((r) => setTimeout(r, durationMs));
  clearInterval(timer);
  session.stop();
  raknet.close("done");
  setTimeout(() => process.exit(0), 300).unref?.();
}

void main();
