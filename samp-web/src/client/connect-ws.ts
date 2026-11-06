/**
 * Milestone 2: the browser-shaped connect path — same flow as connect.ts,
 * but the whole client runs over a WebSocket through the bridge instead of
 * raw UDP.
 *
 * Everything here is exactly what a browser tab will do (the only difference
 * later: WebSocketTransport swapped for the experimental WebRTCTransport):
 *
 *   WebSocketTransport(ws://127.0.0.1:8765/?target=127.0.0.1:7777)
 *     -> RakNetClient -> RakNetWire -> SampSession -> spawn -> 30 Hz foot sync
 *
 * Even the SA-MP server QUERY runs through the bridge (the "SAMP" query is
 * just another UDP datagram), proving datagram fidelity both ways before the
 * handshake starts.
 *
 * Usage:
 *   npm run bridge                       (terminal 1 — the relay service)
 *   npm run connect:ws                   (terminal 2 — this script)
 *   npm run connect:ws -- <bridgeUrl> [name]
 *   default bridgeUrl: ws://127.0.0.1:8765/?target=127.0.0.1:7777
 */
import dns from "node:dns/promises";
import { RakNetClient } from "../raknet/client.js";
import { WebSocketTransport } from "../raknet/websocket-transport.js";
import { RakNetWire } from "./raknet-wire.js";
import { SampSession } from "./samp-session.js";

const bridgeUrl = process.argv[2] ?? "ws://127.0.0.1:8765/?target=127.0.0.1:7777";
const name = process.argv[3] ?? "wsclient";

function log(...args: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 23)}]`, ...args);
}

// ---------------------------------------------------------------------------
// SA-MP query over any datagram transport (the "SAMP" channel from query.ts,
// re-implemented over Transport because the browser has no dgram).  The bridge
// relays query datagrams like any other — the server can't tell.
// ---------------------------------------------------------------------------

interface DatagramServerInfo {
  passworded: boolean;
  players: number;
  maxPlayers: number;
  hostname: string;
  gamemode: string;
  language: string;
}

function buildInfoRequest(host: string, port: number): Uint8Array {
  const out = new Uint8Array(11);
  out.set([0x53, 0x41, 0x4d, 0x50], 0); // "SAMP"
  const quad = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (quad) {
    out[4] = Number(quad[1]);
    out[5] = Number(quad[2]);
    out[6] = Number(quad[3]);
    out[7] = Number(quad[4]);
  }
  out[8] = port & 0xff;
  out[9] = (port >> 8) & 0xff;
  out[10] = 0x69; // 'i' — info
  return out;
}

/** The IPv4 literal a host resolves to (literals pass through; a failed lookup keeps the name — the zero-IP header). */
async function resolveIPv4(host: string): Promise<string> {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return host;
  }
  try {
    const { address } = await dns.lookup(host, { family: 4 });
    return address;
  } catch {
    return host;
  }
}

function isInfoResponse(bytes: Uint8Array): boolean {
  return (
    bytes.length > 11 &&
    bytes[0] === 0x53 &&
    bytes[1] === 0x41 &&
    bytes[2] === 0x4d &&
    bytes[3] === 0x50 &&
    bytes[10] === 0x69
  );
}

function parseInfoResponse(bytes: Uint8Array): DatagramServerInfo {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 11;
  const passworded = bytes[off++] !== 0;
  const players = dv.getUint16(off, true);
  off += 2;
  const maxPlayers = dv.getUint16(off, true);
  off += 2;
  const readString = (): string => {
    const len = dv.getUint32(off, true);
    off += 4;
    let s = "";
    for (let i = 0; i < len; i++) s += String.fromCharCode(bytes[off + i]);
    off += len;
    return s;
  };
  const hostname = readString();
  const gamemode = readString();
  const language = readString();
  return { passworded, players, maxPlayers, hostname, gamemode, language };
}

export async function queryInfoOverDatagrams(
  transport: WebSocketTransport,
  host: string,
  port: number,
  opts: { timeoutMs?: number; attempts?: number } = {},
): Promise<DatagramServerInfo> {
  // the legacy query header carries the literal target IP — a hostname target
  // would emit 0.0.0.0 (galaxy run 1); resolve first, same as raknet/query.ts
  const ip = await resolveIPv4(host);
  const attempts = opts.attempts ?? 3;
  const perAttempt = Math.ceil((opts.timeoutMs ?? 2000) / attempts);
  for (let attempt = 1; ; attempt++) {
    const reply = await new Promise<Uint8Array | null>((resolve) => {
      let settled = false;
      const done = (bytes: Uint8Array | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        transport.onReceive(() => undefined); // detach until the next caller
        resolve(bytes);
      };
      const timer = setTimeout(() => done(null), perAttempt);
      transport.onReceive((bytes) => {
        if (isInfoResponse(bytes)) done(bytes);
      });
      transport.send(buildInfoRequest(ip, port));
    });
    if (reply !== null) return parseInfoResponse(reply);
    if (attempt >= attempts) throw new Error(`query to ${host}:${port} through the bridge timed out`);
  }
}

// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  // the RakNet target is embedded in the bridge URL — the bridge relays to it,
  // and the RakNet layer must know the same host/port (obfuscation mask,
  // ID_NEW_INCOMING_CONNECTION echo)
  const url = new URL(bridgeUrl);
  const targetParam = url.searchParams.get("target");
  const targetMatch = targetParam?.match(/^([^:]+):(\d+)$/);
  if (!targetMatch) {
    throw new Error(`bridge URL must carry ?target=host:port (got "${bridgeUrl}")`);
  }
  const [, host, portStr] = targetMatch;
  const port = Number(portStr);

  log(`bridge ${bridgeUrl}`);
  const transport = new WebSocketTransport(bridgeUrl);
  await transport.opened;
  log("websocket open (browser-shaped path: WS instead of UDP)");

  log(`querying ${host}:${port} through the bridge …`);
  const info = await queryInfoOverDatagrams(transport, host, port);
  log(`server "${info.hostname}" mode=${info.gamemode} players=${info.players}/${info.maxPlayers}`);

  const raknet = new RakNetClient(transport);
  raknet.onClose((reason) => log(`RakNet closed: ${reason}`));

  log("connecting (RakNet handshake over WS) …");
  const t0 = Date.now();
  const connected = await raknet.connect(host, port, { timeoutMs: 12_000 });
  const handshakeMs = Date.now() - t0;
  log(
    `RakNet connected in ${handshakeMs} ms: playerIndex=${connected.playerIndex} token=0x${connected.token.toString(16)}`,
  );

  const wire = new RakNetWire(raknet);

  let syncSent = 0;
  const wire0 = wire.sendPacket.bind(wire);
  wire.sendPacket = (packetId: number, body: Uint8Array) => {
    if (packetId === 207) {
      syncSent++;
      if (syncSent % 50 === 1) {
        log(`foot-sync #${syncSent}`);
      }
    }
    wire0(packetId, body);
  };

  let rpcSeen = 0;
  const onRpc0 = wire.onRpc.bind(wire);
  wire.onRpc = (cb: (id: number, body: Uint8Array) => void) => {
    onRpc0((id, body) => {
      rpcSeen++;
      if (rpcSeen <= 20 || rpcSeen % 50 === 0) {
        log(`<- rpc ${id} (${body.length}B)`);
      }
      cb(id, body);
    });
  };

  // construct the session AFTER wrapping so the wrapper counts its subscription
  const session = new SampSession(wire, { name, token: connected.token });

  session.start();
  log(`PlayerConnect sent (name="${name}")`);

  // Let the flow run: class selection, spawn, 10 seconds of sync.
  await new Promise((resolve) => setTimeout(resolve, 10_000));

  log("——— summary ———");
  log(`state=${session.state} rpcsReceived=${rpcSeen} syncSent=${syncSent}`);
  log(`rtt≈${raknet.rtt.toFixed(1)} ms (ACK-timed EWMA over the WS path)`);
  if (session.init) {
    log(`PlayerInit: myId=${session.init.PlayerID} server="${session.init.ServerName}" worldTime=${session.init.SetWorldTime} gravity=${session.init.SetGravity} onFootRate=${session.init.OnFootRate}`);
  }
  if (session.classSpawn) {
    log(`class spawn: model=${session.classSpawn.model} pos=(${session.classSpawn.position.x}, ${session.classSpawn.position.y}, ${session.classSpawn.position.z}) zAngle=${session.classSpawn.zAngle}`);
  }
  log(`players seen: ${[...session.players.values()].map((p) => `${p.id}:"${p.name}"`).join(", ") || "(none)"}`);
  log(session.log.slice(-8).join("\n"));

  log("querying server again (fresh WS through the bridge) to see ourselves …");
  const afterTransport = new WebSocketTransport(bridgeUrl);
  await afterTransport.opened;
  const after = await queryInfoOverDatagrams(afterTransport, host, port);
  afterTransport.close();
  log(`players now: ${after.players}/${after.maxPlayers}`);

  session.stop();
  raknet.close("done");
  await new Promise((resolve) => setTimeout(resolve, 300));
  process.exit(0);
}

// tsx executes this file directly for `npm run connect:ws`; importing the
// module (tests) must not start a join — same guard as bridge/server.ts
const invoked = process.argv[1]?.replace(/\\/g, "/");
if (invoked !== undefined && invoked.endsWith("client/connect-ws.ts")) {
  main().catch((error) => {
    console.error("connect-ws failed:", error);
    process.exit(1);
  });
}
