/**
 * Finding-3 settle experiment (2026-10-17): does open.mp re-send RPC 32
 * PlayerStreamIn to a client that leaves its virtual world (/vw 1 streams
 * everyone out via RPC 163) and comes back (/vw 0)?
 *
 * Two headless clients in one process: A and B both hold at their class spawns
 * (static 207s keep the server-side positions fresh); stream watchers attach
 * BEFORE session.start() so the spawn-burst stream-ins are never missed. B then
 * flips its own virtual world 1 → 0 and we wait for the re-stream in both
 * directions. The derby /pool command is issued at each stage so `docker logs
 * omp-server` carries the server-side streamedForMe truth alongside this output.
 *
 * Usage: npx tsx scripts/verify-vw.ts [secondsTotal=45]
 */
import { SampSession } from "../src/client/samp-session.js";
import { RakNetClient } from "../src/raknet/client.js";
import { queryInfo } from "../src/raknet/query.js";
import { UdpTransport } from "../src/raknet/udp-transport.js";
import { RakNetWire } from "../src/client/raknet-wire.js";

const host = "127.0.0.1";
const port = 7777;
const totalMs = Number(process.argv[2] ?? 45) * 1000;

function log(...args: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 23)}]`, ...args);
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface StreamEvent {
  at: number;
  id: number;
  kind: "in" | "out";
  who: "A" | "B";
}

const events: StreamEvent[] = [];

async function join(who: "A" | "B", name: string): Promise<{ raknet: RakNetClient; session: SampSession }> {
  const raknet = new RakNetClient(new UdpTransport(host, port));
  const connected = await raknet.connect(host, port, { timeoutMs: 12_000 });
  const wire = new RakNetWire(raknet);
  const session = new SampSession(wire, { name, token: connected.token });
  // Attach BEFORE start(): the spawn burst (stream-ins of everyone already in
  // range) lands within the first ~200 ms — a post-spawn subscriber misses it.
  session.onRemoteUpdate((update) => {
    if (update.type === "streamIn") {
      events.push({ at: Date.now(), id: update.playerId, kind: "in", who });
      log(`${who} SEES ${update.playerId} STREAM-IN`);
    } else if (update.type === "streamOut") {
      events.push({ at: Date.now(), id: update.playerId, kind: "out", who });
      log(`${who} SEES ${update.playerId} STREAM-OUT`);
    }
  });
  session.start();
  for (let i = 0; i < 100 && session.state !== "spawned"; i++) {
    await sleep(100);
  }
  if (session.state !== "spawned") {
    throw new Error(`${name} never spawned (state=${session.state})`);
  }

  return { raknet, session };
}

async function main(): Promise<void> {
  await queryInfo(host, port);
  const stamp = Math.floor(Math.random() * 900 + 100);
  const a = await join("A", `vwA${stamp}`);
  await sleep(1500); // stagger joins so ids settle
  const b = await join("B", `vwB${stamp}`);
  const aId = a.session.init?.PlayerID;
  const bId = b.session.init?.PlayerID;
  log(`A=vwA${stamp} id=${aId}  B=vwB${stamp} id=${bId}`);

  // Both hold at their class spawns (static foot sync — the headless proof pattern).
  const holdOf = (s: SampSession): { health: number; position: { x: number; y: number; z: number } } => {
    const spawn = s.classSpawn;
    if (spawn === null) {
      throw new Error("no class spawn info");
    }

    return { position: { ...spawn.position }, health: 100 };
  };
  const holdA = holdOf(a.session);
  const holdB = holdOf(b.session);
  const timer = setInterval(() => {
    a.session.setLocalState(holdA as never);
    b.session.setLocalState(holdB as never);
  }, 100);

  const insOf = (who: "A" | "B", id: number | undefined): number =>
    events.filter((e) => e.who === who && e.id === id && e.kind === "in").length;
  const outsOf = (who: "A" | "B", id: number | undefined): number =>
    events.filter((e) => e.who === who && e.id === id && e.kind === "out").length;

  try {
    // Stage 1: baseline — both should see each other (usually in the spawn burst).
    const t0 = Date.now();
    while (Date.now() - t0 < 10_000 && (insOf("B", aId) === 0 || insOf("A", bId) === 0)) {
      await sleep(200);
    }
    b.session.chat("/pool");
    await sleep(1000);
    if (insOf("B", aId) === 0 || insOf("A", bId) === 0) {
      log(`RESULT BASELINE-FAIL — no mutual streamIn (B→A:${insOf("B", aId)}, A→B:${insOf("A", bId)})`);
      log(`B log tail: ${b.session.log.slice(-15).join(" | ")}`);
      log(`A log tail: ${a.session.log.slice(-15).join(" | ")}`);

      return;
    }
    log("stage1 baseline OK (mutual streamIn)");

    // Stage 2: B leaves for virtual world 1 — everyone streams out both ways.
    await sleep(2000);
    b.session.chat("/vw 1");
    const t2 = Date.now();
    while (Date.now() - t2 < 6000 && (outsOf("B", aId) === 0 && outsOf("A", bId) === 0)) {
      await sleep(200);
    }
    b.session.chat("/pool");
    await sleep(1000);
    log(`stage2 after /vw 1: B→A ins=${insOf("B", aId)} outs=${outsOf("B", aId)}  A→B ins=${insOf("A", bId)} outs=${outsOf("A", bId)}`);

    // Stage 3: B returns to virtual world 0 — THE QUESTION: does A re-stream to B
    // (and B to A)? Wait far longer than any stream rate.
    await sleep(2000);
    const bInsBefore = insOf("B", aId);
    const aInsBefore = insOf("A", bId);
    b.session.chat("/vw 0");
    const t3 = Date.now();
    const waitCap = Math.max(5000, Math.min(15_000, totalMs - (Date.now() - t0) - 3000));
    while (Date.now() - t3 < waitCap && (insOf("B", aId) === bInsBefore || insOf("A", bId) === aInsBefore)) {
      await sleep(200);
    }
    b.session.chat("/pool");
    await sleep(1000);
    const bRestreamed = insOf("B", aId) > bInsBefore;
    const aRestreamed = insOf("A", bId) > aInsBefore;
    log(
      `stage3 after /vw 0 (${((Date.now() - t3) / 1000).toFixed(1)}s wait): B re-saw A=${bRestreamed} (ins=${insOf("B", aId)} outs=${outsOf("B", aId)}), A re-saw B=${aRestreamed} (ins=${insOf("A", bId)} outs=${outsOf("A", bId)})`,
    );
    log(
      `RESULT ${
        bRestreamed && aRestreamed
          ? "RE-STREAM-OK (server re-streams on world re-entry — a browser-side drop then)"
          : bRestreamed || aRestreamed
            ? "PARTIAL"
            : "NO-RE-STREAM (open.mp does not re-send RPC 32 after /vw round-trip)"
      }`,
    );
  } finally {
    clearInterval(timer);
    a.session.stop();
    b.session.stop();
    a.raknet.close("done");
    b.raknet.close("done");
    setTimeout(() => process.exit(0), 300).unref?.();
  }
}

void main();
