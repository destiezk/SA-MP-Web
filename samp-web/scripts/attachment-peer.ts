/** Controlled remote for the attachment browser gate; local derby only, bounded lifetime.
 * node --import tsx scripts/attachment-peer.ts [nickname=erbonepeer...] [seconds=120]
 * --help prints usage without opening a connection. Check this script separately:
 * npx tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext
 *   --strict --esModuleInterop --skipLibCheck --types node scripts/attachment-peer.ts
 */
import { RakNetWire } from "../src/client/raknet-wire.js";
import { quatFromZAngle, SampSession } from "../src/client/samp-session.js";
import { RakNetClient } from "../src/raknet/client.js";
import { WebSocketTransport } from "../src/raknet/websocket-transport.js";

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  if (process.argv[2] === "--help" || process.argv[2] === "-h") {
    console.log(
      "Usage: node --import tsx scripts/attachment-peer.ts [erbonepeerNickname] [seconds=120]",
    );
    console.log(
      "Local derby only: bridge 127.0.0.1:8765, server 127.0.0.1:7777. Lifetime 1..600 seconds.",
    );
    console.log(
      'READY {"name":"...","id":N} is printed only after /erpeer placement and slots8/9 arrive.',
    );
    console.log(
      "SIGTERM/SIGINT gracefully stop and release the nickname. Run with the browser gate only.",
    );
    return;
  }
  const name =
    process.argv[2] ?? `erbonepeer${Date.now().toString().slice(-5)}`;
  const seconds = Number(process.argv[3] ?? 120);
  if (
    process.argv.length > 4 ||
    !/^erbonepeer[A-Za-z0-9_]{0,14}$/.test(name) ||
    !Number.isFinite(seconds) ||
    seconds < 1 ||
    seconds > 600
  ) {
    throw new Error(
      "Expected erbonepeer nickname (up to24 ASCII letters/digits/underscores) and lifetime1..600 seconds; use --help",
    );
  }

  const transport = new WebSocketTransport(
    "ws://127.0.0.1:8765/?target=127.0.0.1:7777",
    { connectTimeoutMs: 5000 },
  );
  const raknet = new RakNetClient(transport);
  let session: SampSession | null = null;
  let stopped = false;
  let closing = false;
  let deadlineExpired = false;
  const close = (): void => {
    if (closing) return;
    closing = true;
    session?.stop();
    raknet.close("attachment peer stopped");
  };
  const stop = (): void => {
    stopped = true;
    close();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  const lifetimeLimit = setTimeout(
    () => {
      deadlineExpired = true;
      console.error("attachment peer exceeded its bounded lifetime");
      process.exitCode = 1;
      stop();
    },
    (seconds + 30) * 1000,
  );
  let unsubscribePosition = (): void => undefined;
  try {
    await transport.opened;
    if (stopped) return;
    const connected = await raknet.connect("127.0.0.1", 7777, {
      timeoutMs: 8000,
    });
    if (stopped) return;
    session = new SampSession(new RakNetWire(raknet), {
      name,
      token: connected.token,
    });
    session.start();
    const spawnDeadline = Date.now() + 12000;
    while (session.state !== "spawned" && !stopped) {
      if (!raknet.connected) throw new Error("peer disconnected before spawn");
      if (Date.now() > spawnDeadline)
        throw new Error(`peer spawn timeout (state=${session.state})`);
      await sleep(50);
    }
    if (stopped) return;
    const id = session.init?.PlayerID;
    if (id === undefined) throw new Error("peer spawned without a PlayerID");
    let placed = false;
    unsubscribePosition = session.onWorldState((event) => {
      if (event.kind === "position") {
        placed =
          Math.hypot(
            event.position.x - 2498,
            event.position.y + 1675,
            event.position.z - 13.3,
          ) < 0.1;
      }
    });
    session.chat("/erpeer");
    const setupDeadline = Date.now() + 5000;
    while (
      !stopped &&
      (!placed ||
        ![8, 9].every((slot) =>
          session!.attachedObjectsOf().has(`${id}:${slot}`),
        ))
    ) {
      if (!raknet.connected)
        throw new Error("peer disconnected during /erpeer");
      if (Date.now() > setupDeadline)
        throw new Error(
          "peer /erpeer placement or attached slots8/9 did not arrive",
        );
      await sleep(25);
    }
    if (stopped) return;
    unsubscribePosition();
    session.clearServerPlacement();
    console.log("READY", JSON.stringify({ name, id }));
    const start = performance.now();
    while (!stopped && performance.now() - start < seconds * 1000) {
      if (!raknet.connected) throw new Error("attachment peer lost connection");
      const t = (performance.now() - start) / 1000;
      session.setLocalState({
        position: {
          x: 2498 + Math.sin(t * 0.6),
          y: -1675 + 0.5 * Math.cos(t * 0.6),
          z: 13.3,
        },
        rotation: quatFromZAngle(20 * Math.sin(t)),
        velocity: {
          x: 0.6 * Math.cos(t * 0.6),
          y: -0.3 * Math.sin(t * 0.6),
          z: 0,
        },
        keys: 8,
        health: 100,
      });
      await sleep(33);
    }
  } catch (error) {
    if (!stopped || deadlineExpired) throw error;
  } finally {
    clearTimeout(lifetimeLimit);
    process.removeListener("SIGTERM", stop);
    process.removeListener("SIGINT", stop);
    unsubscribePosition();
    close();
    await sleep(100);
    transport.close();
  }
  if (deadlineExpired)
    throw new Error("attachment peer exceeded its bounded lifetime");
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
