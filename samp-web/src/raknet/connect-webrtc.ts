/**
 * Milestone 6: the WebRTC connect path — full client stack over an
 * unordered/unreliable DataChannel through the bridge, instead of raw UDP
 * (`connect`) or the WS relay (`connect:ws`).
 *
 * This is the headless proof of the production browser path.  A browser tab
 * would run connectWebRTCTransport() on the GLOBAL RTCPeerConnection; Node has
 * none, so this demo stands the browser in with node-datachannel's W3C-shaped
 * polyfill — the same call, the same signaling glue, the same Transport
 * contract.  The bridge runs in-process in WebRTC mode:
 *
 *   this script ── DataChannel (unordered/unreliable) ── bridge ── UDP ── SA-MP server
 *     RTCPeerConnection (node-datachannel polyfill)       │      127.0.0.1:7777
 *     connectWebRTCTransport() — the browser glue          └─ webrtc-relay.ts
 *        signaling: ws://127.0.0.1:<port>/?signal=room (JSON join/offer/answer/ICE)
 *
 * Even the SA-MP server QUERY rides the DataChannel (it is just another UDP
 * datagram), proving 1:1 datagram fidelity both ways before the handshake.
 *
 * Usage (server must be running on 127.0.0.1:7777 — docker start omp-server):
 *   npm run connect:webrtc
 *   npm run connect:webrtc -- 127.0.0.1 7777 MyNick
 */
import { startBridge, type BridgeHandle } from '../bridge/server.js';
import type { RtcConnectionFactory } from '../bridge/webrtc-relay.js';
import { RakNetClient } from './client.js';
import type { Transport } from './transport.js';
import {
  connectWebRTCTransport,
  DEFAULT_STUN_SERVERS,
  type RTCPeerConnectionFactory,
  type WebRTCConnection,
} from './webrtc-transport.js';
import { RakNetWire } from '../client/raknet-wire.js';
import { SampSession } from '../client/samp-session.js';

const host = process.argv[2] ?? '127.0.0.1';
const port = Number(process.argv[3] ?? 7777);
const name = process.argv[4] ?? `rtc${Math.floor(Math.random() * 900 + 100)}`;

function log(...args: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 23)}]`, ...args);
}

// ---------------------------------------------------------------------------
// SA-MP query over any datagram transport (same channel as connect-ws.ts)
// ---------------------------------------------------------------------------

interface DatagramServerInfo {
  passworded: boolean;
  players: number;
  maxPlayers: number;
  hostname: string;
  gamemode: string;
  language: string;
}

function buildInfoRequest(targetHost: string, targetPort: number): Uint8Array {
  const out = new Uint8Array(11);
  out.set([0x53, 0x41, 0x4d, 0x50], 0); // "SAMP"
  const quad = targetHost.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (quad) {
    out[4] = Number(quad[1]);
    out[5] = Number(quad[2]);
    out[6] = Number(quad[3]);
    out[7] = Number(quad[4]);
  }
  out[8] = targetPort & 0xff;
  out[9] = (targetPort >> 8) & 0xff;
  out[10] = 0x69; // 'i' — info
  return out;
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
    let s = '';
    for (let i = 0; i < len; i++) s += String.fromCharCode(bytes[off + i]);
    off += len;
    return s;
  };
  const hostname = readString();
  const gamemode = readString();
  const language = readString();
  return { passworded, players, maxPlayers, hostname, gamemode, language };
}

async function queryInfoOverDatagrams(
  transport: Transport,
  timeoutMs = 2500,
): Promise<DatagramServerInfo> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const reply = await new Promise<Uint8Array | null>((resolve) => {
      let settled = false;
      const done = (bytes: Uint8Array | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        transport.onReceive(() => undefined); // detach until the next caller
        resolve(bytes);
      };
      const timer = setTimeout(() => done(null), Math.ceil(timeoutMs / 3));
      transport.onReceive((bytes) => {
        if (isInfoResponse(bytes)) done(bytes);
      });
      transport.send(buildInfoRequest(host, port));
    });
    if (reply !== null) return parseInfoResponse(reply);
  }
  throw new Error(`query to ${host}:${port} through the DataChannel timed out`);
}

// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  log('loading node-datachannel (browser stand-in + bridge endpoint) …');
  const polyfill = (await import('node-datachannel/polyfill')) as unknown as {
    RTCPeerConnection: new (config: unknown) => unknown;
  };
  const clientFactory = ((config: unknown) => new polyfill.RTCPeerConnection(config)) as unknown as RTCPeerConnectionFactory;
  const bridgeFactory = ((config: unknown) => new polyfill.RTCPeerConnection(config)) as unknown as RtcConnectionFactory;

  log('starting bridge (in-process, WebRTC mode) …');
  const bridge: BridgeHandle = await startBridge({
    port: 0,
    host: '127.0.0.1',
    webrtc: { createPeerConnection: bridgeFactory },
    log: (...args) => log('bridge:', ...args),
  });
  const signalUrl = `ws://127.0.0.1:${bridge.port}/?signal=webrtc-${Math.random().toString(36).slice(2, 8)}`;

  log(`signaling ${signalUrl} — joining target ${host}:${port} (STUN: ${DEFAULT_STUN_SERVERS.length} servers)`);
  const rtc: WebRTCConnection = await connectWebRTCTransport({
    signalUrl,
    target: `${host}:${port}`,
    iceServers: [...DEFAULT_STUN_SERVERS],
    createPeerConnection: clientFactory,
    timeoutMs: 12_000,
  });
  log(`datachannel open (unordered/unreliable, browser glue over node-datachannel)`);

  log(`querying ${host}:${port} through the DataChannel …`);
  const info = await queryInfoOverDatagrams(rtc.transport);
  log(`server "${info.hostname}" mode=${info.gamemode} players=${info.players}/${info.maxPlayers}`);

  const raknet = new RakNetClient(rtc.transport);
  raknet.onClose((reason) => log(`RakNet closed: ${reason}`));

  log('connecting (RakNet handshake over the DataChannel) …');
  const t0 = Date.now();
  const connected = await raknet.connect(host, port, { timeoutMs: 12_000 });
  log(
    `RakNet connected in ${Date.now() - t0} ms: playerIndex=${connected.playerIndex} token=0x${connected.token.toString(16)}`,
  );

  const wire = new RakNetWire(raknet);

  let syncSent = 0;
  const wire0 = wire.sendPacket.bind(wire);
  wire.sendPacket = (packetId: number, body: Uint8Array) => {
    if (packetId === 207) {
      syncSent++;
      if (syncSent % 50 === 1) log(`foot-sync #${syncSent}`);
    }
    wire0(packetId, body);
  };

  let rpcSeen = 0;
  const onRpc0 = wire.onRpc.bind(wire);
  wire.onRpc = (cb: (id: number, body: Uint8Array) => void) => {
    onRpc0((id, body) => {
      rpcSeen++;
      if (rpcSeen <= 20 || rpcSeen % 50 === 0) log(`<- rpc ${id} (${body.length}B)`);
      cb(id, body);
    });
  };

  // construct the session AFTER wrapping so the wrapper counts its subscription
  const session = new SampSession(wire, { name, token: connected.token });

  session.start();
  log(`PlayerConnect sent (name="${name}")`);

  // Let the flow run: class selection, spawn, 8 seconds of sync.
  await new Promise((resolve) => setTimeout(resolve, 8_000));

  const stats = bridge.webrtcSessions()[0];
  log('——— summary ———');
  log(`state=${session.state} rpcsReceived=${rpcSeen} syncSent=${syncSent}`);
  log(`rtt≈${raknet.rtt.toFixed(1)} ms (ACK-timed EWMA over the DataChannel path)`);
  if (session.init) {
    log(`PlayerInit: myId=${session.init.PlayerID} server="${session.init.ServerName}" worldTime=${session.init.SetWorldTime} gravity=${session.init.SetGravity} onFootRate=${session.init.OnFootRate}`);
  }
  if (session.classSpawn) {
    log(`class spawn: model=${session.classSpawn.model} pos=(${session.classSpawn.position.x}, ${session.classSpawn.position.y}, ${session.classSpawn.position.z}) zAngle=${session.classSpawn.zAngle}`);
  }
  log(`players seen: ${[...session.players.values()].map((p) => `${p.id}:"${p.name}"`).join(', ') || '(none)'}`);
  log(session.log.slice(-8).join('\n'));
  if (stats !== undefined) {
    log(
      `bridge webrtc session: state=${stats.state} target=${stats.target} udpPort=${stats.localPort} dcIn=${stats.dcIn} dcOut=${stats.dcOut} udpIn=${stats.udpIn} udpOut=${stats.udpOut} signalFrames=${stats.signalIn}/${stats.signalOut}`,
    );
  }

  const ok =
    (session.state === 'spawned' || session.state === 'wasted') &&
    rpcSeen > 20 &&
    syncSent > 100 &&
    stats !== undefined &&
    stats.udpIn >= 10 && // server->client is sparse (RPCs + acks), client->server dominates
    stats.udpOut > 100;
  log(ok ? 'WEBRTC CONNECT OK' : 'WEBRTC CONNECT INCOMPLETE');

  session.stop();
  rtc.close();
  await bridge.close();
  await new Promise((resolve) => setTimeout(resolve, 300));
  process.exit(ok ? 0 : 1);
}

main().catch((error) => {
  console.error('connect-webrtc failed:', error);
  process.exit(1);
});
