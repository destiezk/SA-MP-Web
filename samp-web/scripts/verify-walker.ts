/**
 * Browser-verification helper: a headless remote that joins and WALKS in a square,
 * rotating through the four cardinal headings, so a browser tab can verify remote-ped
 * persistence, stream-in/out, facing direction and spectate. Prints [walk] lines with
 * its live position/heading for the checker; /vw <id> from another client streams it out.
 *
 * Usage: npx tsx scripts/verify-walker.ts [nick] [durationSeconds=180]
 */
import { SampSession, quatFromZAngle } from "../src/client/samp-session.js";
import { RakNetClient } from "../src/raknet/client.js";
import { queryInfo } from "../src/raknet/query.js";
import { UdpTransport } from "../src/raknet/udp-transport.js";
import { RakNetWire } from "../src/client/raknet-wire.js";

const host = "127.0.0.1";
const port = 7777;
const name = process.argv[2] ?? `wk${Math.floor(Math.random() * 9000 + 1000)}`;
const durationMs = Number(process.argv[3] ?? 180) * 1000;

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

  // Wait for spawn + class info (auto mode: class 0 → auto spawn).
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
  // Optional start override: "x y z" — walk the square THERE instead of the class spawn.
  const override = process.argv[4];
  const pos = override
    ? (([x, y, z]) => ({ x, y, z }))(override.split(" ").map(Number) as [number, number, number])
    : { ...spawn.position };
  log(`[walk] spawned id=${session.init?.PlayerID} at ${pos.x.toFixed(1)} ${pos.y.toFixed(1)} ${pos.z.toFixed(1)}`);

  const SPEED = 2.5; // m/s walking
  const TICK = 1000 / 30;
  const HEADINGS = [0, 90, 180, 270]; // GTA degrees: N, E, S, W
  const PER_LEG = 8000;
  const start = Date.now();
  let tick = 0;

  const timer = setInterval(() => {
    const elapsed = Date.now() - start;
    if (elapsed > durationMs) {
      clearInterval(timer);
      session.stop();
      raknet.close("done");
      setTimeout(() => process.exit(0), 300).unref();
      return;
    }
    const leg = Math.floor(elapsed / PER_LEG) % HEADINGS.length;
    const heading = HEADINGS[leg]!;
    // Facing direction of quatFromZAngle(heading): the rotated +Y axis = (−sinθ, cosθ).
    const rad = (heading * Math.PI) / 180;
    pos.x -= Math.sin(rad) * SPEED * (TICK / 1000);
    pos.y += Math.cos(rad) * SPEED * (TICK / 1000);
    session.setLocalState({
      position: { ...pos },
      rotation: quatFromZAngle(heading),
      keys: 0x08, // walking keys bits (forward)
      health: 100,
    });
    tick++;
    if (tick % 60 === 0) {
      log(`[walk] heading=${heading} pos=${pos.x.toFixed(1)} ${pos.y.toFixed(1)} ${pos.z.toFixed(1)}`);
    }
  }, TICK);
}

main().catch((error) => {
  console.error("walker failed:", error);
  process.exit(1);
});
