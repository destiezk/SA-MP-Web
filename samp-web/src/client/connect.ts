/**
 * Milestone 1: connect a headless 0.3.7-R5 client to an SA-MP/open.mp server.
 *
 * Usage: npm run connect [-- host port name]
 * Defaults: 127.0.0.1 7777 webclient
 *
 * Prints every stage: query -> RakNet handshake -> SAMP connect -> PlayerInit
 * -> class spawn -> on-foot sync flowing, plus the server's view afterwards.
 */
import { RakNetClient } from "../raknet/client.js";
import { queryInfo } from "../raknet/query.js";
import { UdpTransport } from "../raknet/udp-transport.js";
import { RakNetWire } from "./raknet-wire.js";
import { SampSession } from "./samp-session.js";

const host = process.argv[2] ?? "127.0.0.1";
const port = Number(process.argv[3] ?? 7777);
const name = process.argv[4] ?? "webclient";

function log(...args: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 23)}]`, ...args);
}

async function main(): Promise<void> {
  log(`querying ${host}:${port} …`);
  const info = await queryInfo(host, port);
  log(`server "${info.hostname}" mode=${info.gamemode} players=${info.players}/${info.maxPlayers}`);

  const raknet = new RakNetClient(new UdpTransport(host, port));
  raknet.onClose((reason) => log(`RakNet closed: ${reason}`));

  log("connecting (RakNet handshake) …");
  const connected = await raknet.connect(host, port, { timeoutMs: 12_000 });
  log(`RakNet connected: playerIndex=${connected.playerIndex} token=0x${connected.token.toString(16)}`);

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
  if (session.init) {
    log(`PlayerInit: myId=${session.init.PlayerID} server="${session.init.ServerName}" worldTime=${session.init.SetWorldTime} gravity=${session.init.SetGravity} onFootRate=${session.init.OnFootRate}`);
  }
  if (session.classSpawn) {
    log(`class spawn: model=${session.classSpawn.model} pos=(${session.classSpawn.position.x}, ${session.classSpawn.position.y}, ${session.classSpawn.position.z}) zAngle=${session.classSpawn.zAngle}`);
  }
  log(`players seen: ${[...session.players.values()].map((p) => `${p.id}:"${p.name}"`).join(", ") || "(none)"}`);
  log(session.log.slice(-8).join("\n"));

  log("querying server again to see ourselves …");
  const after = await queryInfo(host, port);
  log(`players now: ${after.players}/${after.maxPlayers}`);

  session.stop();
  raknet.close("done");
  setTimeout(() => process.exit(0), 300).unref();
  process.exit(0);
}

main().catch((error) => {
  console.error("connect failed:", error);
  process.exit(1);
});
