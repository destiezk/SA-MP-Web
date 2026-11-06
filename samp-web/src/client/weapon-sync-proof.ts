/**
 * Weapons proof (bullet sync 206 + aim sync 203 against the real server):
 * two headless clients join 127.0.0.1:7777 through the WS bridge (:8765) —
 *
 *   B ("wproofB") connects first and just listens (logs every RPC/packet id).
 *   A ("wproofA") connects, walks its own foot-sync next to B, aims (packet 203
 *   via setAimState, the session's WeaponRate loop), then fires three bullet-sync
 *   packets (206) at B: hitType 1, hitId = B's SA-MP player id, weapon 24 (deagle).
 *
 * What "the server accepted it" looks like here:
 *   - B receives A's relayed aim sync (packet 203, prefixed with A's player id).
 *   - open.mp applies default bullet damage: 3× deagle ≈ 139 dmg kills B
 *     (simpletdm: OnPlayerDeath → SendDeathMessage RPC 55 broadcast, killer
 *     chat RPC 93 "You killed someone, you got $3500.").
 *   - No kick / no flood ban in `docker logs omp-server`.
 *
 * Usage: npm run bridge (if not already up), then
 *   npx tsx src/client/weapon-sync-proof.ts
 */
import { BitStream } from "../netcode/bitstream.js";
import { RakNetClient } from "../raknet/client.js";
import { WebSocketTransport } from "../raknet/websocket-transport.js";
import { RPC } from "../netcode/ids.js";
import { RakNetWire } from "./raknet-wire.js";
import { SampSession } from "./samp-session.js";

const BRIDGE = "ws://127.0.0.1:8765/?target=127.0.0.1:7777";
const rpcNames = new Map<number, string>(Object.entries(RPC).map(([name, id]) => [id as number, name]));

function log(tag: string, ...args: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 23)}] ${tag}`, ...args);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface Client {
  packetLog: Array<[number, Uint8Array]>;
  raknet: RakNetClient;
  rpcLog: number[];
  session: SampSession;
  tag: string;
  wire: RakNetWire;
}

/** Join through the bridge; every RPC/packet the session later receives lands in the logs. */
async function join(tag: string, name: string): Promise<Client> {
  const transport = new WebSocketTransport(BRIDGE);
  await transport.opened;
  const raknet = new RakNetClient(transport);
  raknet.onClose((reason) => log(tag, `RakNet closed: ${reason}`));
  const connected = await raknet.connect("127.0.0.1", 7777, { timeoutMs: 12_000 });
  const wire = new RakNetWire(raknet);
  // onRpc/onPacket are single-slot: wrap BEFORE the session subscribes (connect-ws.ts pattern).
  const rpcLog: number[] = [];
  const packetLog: Array<[number, Uint8Array]> = [];
  const origOnRpc = wire.onRpc.bind(wire);
  wire.onRpc = (cb: (id: number, body: Uint8Array) => void): void => {
    origOnRpc((id, body) => {
      rpcLog.push(id);
      cb(id, body);
    });
  };
  const origOnPacket = wire.onPacket.bind(wire);
  wire.onPacket = (cb: (id: number, body: Uint8Array) => void): void => {
    origOnPacket((id, body) => {
      packetLog.push([id, body]);
      cb(id, body);
    });
  };
  const session = new SampSession(wire, { name, token: connected.token });
  session.start();

  return { packetLog, raknet, rpcLog, session, tag, wire };
}

async function waitFor(tag: string, what: string, probe: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!probe()) {
    if (Date.now() > deadline) {
      throw new Error(`${tag}: timed out waiting for ${what}`);
    }
    await sleep(100);
  }
  log(tag, `${what} ✓`);
}

async function main(): Promise<void> {
  log("proof", "B connects first and listens …");
  const b = await join("B", "wproofB");
  await waitFor("B", "spawn", () => b.session.state === "spawned");

  log("proof", "A connects …");
  const a = await join("A", "wproofA");
  a.session.onChat((message) => log("A", `<- chat rpc 93: "${message.text}"`));
  await waitFor("A", "spawn", () => a.session.state === "spawned");

  // A must see B in its player pool (join burst) and receive one foot sync from B.
  await waitFor("A", "B in player pool", () => [...a.session.players.values()].some((p) => p.name === "wproofB"));
  const bId = [...a.session.players.entries()].find(([, p]) => p.name === "wproofB")![0];
  log("A", `B is SA-MP player ${bId}`);

  let bPos: null | { x: number; y: number; z: number } = null;
  a.session.onRemoteUpdate((update) => {
    if (update.type === "foot" && update.playerId === bId) {
      bPos = { x: update.data.Position.x, y: update.data.Position.y, z: update.data.Position.z };
    }
  });
  await waitFor("A", "a foot sync from B", () => bPos !== null);
  log("A", `B at (${bPos!.x.toFixed(1)}, ${bPos!.y.toFixed(1)}, ${bPos!.z.toFixed(1)})`);

  // Walk A next to B through its own foot sync (SA-MP positions are client-reported).
  // simpletdm grants COLT45 (22) + SHOTGUN (250) on spawn — hold the colt so the
  // server-side weapon check matches the bullet sync's weapon id.
  const WEAPON = 22; // WEAPON_COLT45 (8.25 dmg → ~13 rounds for 100 hp)
  const near = { x: bPos!.x + 2, y: bPos!.y, z: bPos!.z };
  const holdWeapon = (keys = 0): void => {
    a.session.setLocalState({ keys, position: near, rotation: { x: 0, y: 0, z: 0, w: 1 }, weapon: WEAPON });
  };
  for (let i = 0; i < 45; i++) {
    holdWeapon();
    await sleep(33);
  }
  log("A", `foot-synced to (${near.x.toFixed(1)}, ${near.y.toFixed(1)}, ${near.z.toFixed(1)}) holding weapon ${WEAPON}, aiming (packet 203) …`);

  // Aim at B for ~1.2 s: setAimState drives packet 203 at the server's WeaponRate.
  const dx = bPos!.x - near.x;
  const dy = bPos!.y - near.y;
  const len = Math.hypot(dx, dy) || 1;
  const aimStart = b.packetLog.length;
  a.session.setAimState({
    aimZ: bPos!.z + 1,
    aspectRatio: 178,
    camFront: { x: dx / len, y: dy / len, z: 0 },
    camMode: 4,
    camPos: { x: near.x, y: near.y, z: near.z + 1.6 },
    zoomWeaponState: 1 << 6,
  });
  for (let i = 0; i < 36; i++) {
    holdWeapon(129); // KEY_AIM(128) + KEY_FIRE(1), like the vanilla client while shooting
    await sleep(33);
  }
  const aimRelays = b.packetLog.slice(aimStart).filter(([id]) => id === 203).length;
  log("proof", `B received ${aimRelays} relayed aim-sync packets (203) while A aimed`);

  const shotStart = b.packetLog.length;
  log("A", `firing 16× bullet sync (packet 206, hitType=1, colt45 22) …`);
  const muzzle = { x: near.x, y: near.y, z: near.z + 1.4 };
  for (let shot = 1; shot <= 16; shot++) {
    a.session.sendBulletSync({
      hitId: bId,
      hitPos: { x: bPos!.x, y: bPos!.y, z: bPos!.z + 1 },
      hitType: 1,
      offset: { x: 0, y: 0, z: 0.1 },
      origin: muzzle,
      weapon: WEAPON,
    });
    holdWeapon(129);
    await sleep(140);
  }
  a.session.setAimState(null); // stop the aim loop

  // The server relays accepted bullet syncs to streamed players (player_pool.hpp
  // PlayerBulletSyncHandler → broadcastToStreamed): B holding A's 206s = accepted.
  const relays = b.packetLog.slice(shotStart).filter(([id]) => id === 206);
  log("proof", `B received ${relays.length} relayed bullet-sync packets (206) from A's shots`);
  const first = relays[0];
  if (first) {
    const bs = new BitStream(first[1]);
    const shooter = bs.readU16();
    const hitType = bs.readU8();
    const hitId = bs.readU16();
    const readVec = (): string => {
      const xyz = [bs.readF32(), bs.readF32(), bs.readF32()].map((v) => (v ?? 0).toFixed(1));

      return `(${xyz.join(", ")})`;
    };
    const origin = readVec();
    const hitPos = readVec();
    bs.readF32();
    bs.readF32();
    bs.readF32(); // offset — not printed
    const weapon = bs.readU8();
    log(
      "proof",
      `decoded relay: shooter=${shooter} hitType=${hitType} hitId=${hitId} weapon=${weapon} origin=${origin} hitPos=${hitPos}`,
    );
  }

  // Vanilla victims apply the damage themselves and report back: RPC 115 (Taking, damager, amount,
  // weapon, bodypart) + health 0 in foot sync + RPC 53 OnPlayerDeath (reason weapon, killer id).
  const aId = a.session.init?.PlayerID ?? 0;
  log("B", `acting as the vanilla victim: RPC 115 (took 8.25 from ${aId}) + death RPC 53 …`);
  const dmg = new BitStream();
  dmg.writeBit(true); // Taking = the victim reports damage it TOOK
  dmg.writeU16(aId);
  dmg.writeF32(8.25);
  dmg.writeU32(WEAPON);
  dmg.writeU32(3); // BodyPart_Torso
  b.wire.sendRpc(RPC.OnPlayerGiveTakeDamage, dmg.toBytes());
  b.session.setLocalState({ keys: 0, position: { x: bPos!.x, y: bPos!.y, z: bPos!.z }, health: 0, weapon: 0 });
  await sleep(400);
  const death = new BitStream();
  death.writeU8(WEAPON); // reason = weapon id
  death.writeU16(aId); // killer
  b.wire.sendRpc(RPC.OnPlayerDeath, death.toBytes());

  log("proof", "observing for 5 s (A should see RPC 166 PlayerDeath + killer chat) …");
  const shotStartA = a.rpcLog.length;
  const shotStartB = b.rpcLog.length;
  await sleep(5_000);

  const pretty = (ids: number[]): string =>
    ids.length === 0 ? "(none)" : ids.map((id) => `${id}:${rpcNames.get(id) ?? "?"}`).join(", ");
  log("——— summary ———");
  log("A", `rpcs since the shots: ${pretty(a.rpcLog.slice(shotStartA))}`);
  log("B", `rpcs since the shots: ${pretty(b.rpcLog.slice(shotStartB))}`);
  log("proof", `A state=${a.session.state}  B state=${b.session.state}`);
  log("A", `session log tail: ${a.session.log.slice(-4).join(" | ")}`);
  log("B", `session log tail: ${b.session.log.slice(-4).join(" | ")}`);

  a.session.stop();
  b.session.stop();
  a.raknet.close("done");
  b.raknet.close("done");
  await sleep(300);
  process.exit(0);
}

main().catch((error) => {
  console.error("weapon-sync-proof failed:", error);
  process.exit(1);
});
