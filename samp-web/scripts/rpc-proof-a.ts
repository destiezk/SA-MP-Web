/**
 * M5-10 (session half A) RPC-coverage proof — two headless clients through
 * the WS bridge, no browser, against the real derby gamemode:
 *
 * - A sends every proof command via RPC 50 (`session.chat("/…")`) and asserts
 *   the decoded event on the right bus (game text / sound / camera / player
 *   effects / environment / kill feed / animation / audio stream) + the
 *   `[rpc] …` docker-log oracle line.
 * - Broadcasts land on B: team (RPC 69), rename (11), chat bubble (59 — the
 *   author is skipped), animation (86/87), and the stream-out / stream-in
 *   pair (/vw 1 -> RPC 163 for A, /vw 0 -> RPC 32).
 * - The raw-quaternion CONVENTION oracle: A streams a 90° yaw and `/angle`
 *   prints the server's GetPlayerFacingAngle (must read ~90, not ~270).
 * - Packet 205 carries the drunk level: /drunk, a money change, /drunkcheck.
 * - Spectate: /spec <B> -> RPC 124 + 126, A's packet 212 stream keeps the
 *   server in PLAYER_STATE_SPECTATING with OUR position (/mypos), /specoff
 *   -> RPC 129 -> 52 -> spawned again, 207 flows ([spec]/[spawn] oracles).
 * - SetSpawnInfo + ForceClassSelection drive the next respawn ([spawn]
 *   skin=101 / [cls] re-request).
 * - Outgoing M5-10 reports: reportDamage (RPC 115 -> [dmg]), sendEnterVehicle /
 *   sendExitVehicle (RPC 26/154 -> [enter]/[exit]).
 *
 * Requirements: bridge (:8765), omp-server with the recompiled derby.amx,
 * local docker CLI for the oracle.
 *
 * Usage (from samp-web/): npx tsx scripts/rpc-proof-a.ts [bridgeUrl]
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  BODY_PART,
  type CameraEvent,
  type LocalPlayerState,
  type PlayerEffect,
  quatFromZAngle,
  type RemoteUpdate,
  SampSession,
  type SampWire,
  type SpectateEvent,
  type WorldStateEvent,
} from "../src/client/samp-session.js";
import { RakNetWire } from "../src/client/raknet-wire.js";
import { RakNetClient } from "../src/raknet/client.js";
import { WebSocketTransport } from "../src/raknet/websocket-transport.js";

const execFileAsync = promisify(execFile);

const bridgeUrl = process.argv[2] ?? "ws://127.0.0.1:8765/?target=127.0.0.1:7777";
const url = new URL(bridgeUrl);
const target = url.searchParams.get("target")?.match(/^([^:]+):(\d+)$/);
if (!target) {
  throw new Error(`bridge URL must carry ?target=host:port (got "${bridgeUrl}")`);
}
const [, host, portText] = target;
const port = Number(portText);

function log(tag: string, ...args: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 23)}] [${tag}]`, ...args);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Wire proxy counting outgoing packets by id (212 while spectating, 207 after). */
class CountingWire implements SampWire {
  readonly packets = new Map<number, number>();

  constructor(private readonly inner: SampWire) {}

  sendRpc(rpcId: number, body: Uint8Array): void {
    this.inner.sendRpc(rpcId, body);
  }

  sendPacket(packetId: number, body: Uint8Array): void {
    this.packets.set(packetId, (this.packets.get(packetId) ?? 0) + 1);
    this.inner.sendPacket(packetId, body);
  }

  onRpc(cb: (rpcId: number, body: Uint8Array) => void): void {
    this.inner.onRpc(cb);
  }

  onPacket(cb: (packetId: number, body: Uint8Array) => void): void {
    this.inner.onPacket(cb);
  }

  count(packetId: number): number {
    return this.packets.get(packetId) ?? 0;
  }
}

interface Probe {
  raknet: RakNetClient;
  session: SampSession;
  wire: CountingWire;
}

async function connectProbe(name: string): Promise<Probe> {
  const transport = new WebSocketTransport(bridgeUrl);
  await transport.opened;
  const raknet = new RakNetClient(transport);
  raknet.onClose((reason) => log(name, `RakNet closed: ${reason}`));
  const connected = await raknet.connect(host, port, { timeoutMs: 12_000 });
  const wire = new CountingWire(new RakNetWire(raknet));
  // A short WASTED fade keeps the respawn steps quick (default 3.5 s).
  const session = new SampSession(wire, { name, token: connected.token, wastedRespawnMs: 800 });
  session.start();
  const deadline = Date.now() + 10_000;
  while (session.state !== "spawned" && Date.now() < deadline) {
    await sleep(100);
  }
  if (session.state !== "spawned") {
    throw new Error(`${name}: session did not spawn (state=${session.state})`);
  }
  log(name, `spawned as playerId=${session.init?.PlayerID}`);
  return { raknet, session, wire };
}

/** Wait until `poll` returns non-null; fails the proof on timeout. */
async function awaitFor<T>(what: string, poll: () => null | T | undefined, timeoutMs = 8_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const hit = poll();
    if (hit !== null && hit !== undefined) {
      return hit;
    }
    if (Date.now() > deadline) {
      throw new Error(`${what} never happened`);
    }
    await sleep(100);
  }
}

/** `docker logs` is read from the proof's start; each needle remembers how many matches it already consumed. */
const PROOF_SINCE = new Date(Date.now() - 1000).toISOString();
const consumedLines = new Map<string, number>();

/**
 * Poll `docker logs` until a NEW line with `needle` shows up — the N-th
 * occurrence after the ones earlier steps consumed (repeated commands such as
 * /angle or /mypos print identical oracle lines; a time window would re-match
 * the stale one).
 */
async function awaitLogLine(_since: string, needle: string, timeoutMs = 8_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  const skip = consumedLines.get(needle) ?? 0;
  let last = "";
  for (;;) {
    const { stdout } = await execFileAsync("docker", ["logs", "--since", PROOF_SINCE, "omp-server"], {
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    });
    const hits = stdout.split("\n").filter((line) => line.includes(needle));
    if (hits.length > skip) {
      consumedLines.set(needle, skip + 1);
      return hits[skip]!.trim();
    }
    last = stdout;
    if (Date.now() > deadline) {
      throw new Error(`"${needle}" (occurrence ${skip + 1}) never appeared in docker logs (last output:\n${last.slice(-600)})`);
    }
    await sleep(250);
  }
}

/** `[angle] name facing=12.3 vehicle=0.0` -> the facing, normalised to 0..360. */
function facingOf(line: string): number {
  const match = line.match(/facing=(-?[\d.]+)/);
  if (match === null) throw new Error(`no facing in "${line}"`);
  return ((Number(match[1]) % 360) + 360) % 360;
}

/** `[mypos] name x y z state=N`. */
function myposOf(line: string): { x: number; y: number; z: number; state: number } {
  const match = line.match(/\] \S+ (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) state=(\d+)/);
  if (match === null) throw new Error(`cannot parse "${line}"`);
  return { x: Number(match[1]), y: Number(match[2]), z: Number(match[3]), state: Number(match[4]) };
}

async function main(): Promise<void> {
  const suffix = Math.floor(Math.random() * 0xffff).toString(16);
  log("setup", `bridge=${bridgeUrl}`);
  const failures: string[] = [];
  const check = (ok: boolean, what: string): void => {
    if (!ok) failures.push(what);
  };

  const a = await connectProbe(`rpA${suffix}`);
  const b = await connectProbe(`rpB${suffix}`);
  const aId = a.session.init?.PlayerID ?? -1;
  const bId = b.session.init?.PlayerID ?? -1;

  // --- collectors ---------------------------------------------------------
  const aEffects: PlayerEffect[] = [];
  const aCameras: CameraEvent[] = [];
  const aWorld: WorldStateEvent[] = [];
  const aSpectate: SpectateEvent[] = [];
  const aUpdates: RemoteUpdate[] = [];
  const bUpdates: RemoteUpdate[] = [];
  const aMisc: string[] = [];
  const bMisc: string[] = [];
  a.session.onPlayerEffect((effect) => aEffects.push(effect));
  a.session.onCamera((event) => aCameras.push(event));
  a.session.onWorldState((state) => aWorld.push(state));
  a.session.onSpectate((event) => aSpectate.push(event));
  a.session.onRemoteUpdate((update) => aUpdates.push(update));
  b.session.onRemoteUpdate((update) => bUpdates.push(update));
  a.session.onGameText((event) => aMisc.push(`gt:${event.Style}:${event.Time}:${event.Text}`));
  a.session.onSound((event) => aMisc.push(`snd:${event.SoundID}`));
  a.session.onDeathMessage((event) => aMisc.push(`dm:${event.KillerID}:${event.PlayerID}:${event.reason}`));
  a.session.onAnimation((event) => aMisc.push(event.type === "apply" ? `anim:${event.data.PlayerID}:${event.data.Anim.lib}:${event.data.Anim.name}` : `animclear:${event.playerId}`));
  a.session.onAudioStream((event) => aMisc.push(event.type === "play" ? `stream:${event.data.URL}` : "streamoff"));
  a.session.onChatBubble((event) => aMisc.push(`bubble:${event.PlayerID}`));
  b.session.onChatBubble((event) => bMisc.push(`bubble:${event.PlayerID}:${event.Text}:${event.ExpireTime}:${event.DrawDistance}`));
  b.session.onAnimation((event) => bMisc.push(event.type === "apply" ? `anim:${event.data.PlayerID}:${event.data.Anim.name}` : `animclear:${event.playerId}`));
  const effectOf = <K extends PlayerEffect["kind"]>(kind: K): Extract<PlayerEffect, { kind: K }> | null =>
    (aEffects.filter((effect) => effect.kind === kind).at(-1) as Extract<PlayerEffect, { kind: K }> | undefined) ?? null;

  // A's heartbeat: the game loop's push (position / health / rotation), so
  // foot sync (or 212 while spectating) carries fresh state. The RPC 14 hook
  // mirrors scripted health (the death itself is CLIENT-reported, RPC 53).
  const home = a.session.classSpawn?.position ?? { x: -279.9, y: 2167.0, z: 106.7 };
  const aState: LocalPlayerState = { position: { ...home }, health: 100 };
  let heartbeat = true;
  const beat = setInterval(() => {
    if (heartbeat) a.session.setLocalState({ ...aState, position: { ...aState.position } });
  }, 100);
  a.session.onPlayerEffect((effect) => {
    if (effect.kind === "health") {
      aState.health = Math.max(0, Math.min(100, effect.health));
      a.session.setLocalState({ ...aState, position: { ...aState.position } });
    }
  });
  // A server teleport (RPC 12 — the derby re-seats us into our car after a
  // driver->on-foot flip) is applied like the renderer does, so the override
  // is consumed instead of riding forever.
  a.session.onWorldState((state) => {
    if (state.kind === "position") aState.position = { ...state.position };
  });
  b.session.setLocalState({ position: b.session.classSpawn?.position ?? home, health: 100 });
  const bBeat = setInterval(() => b.session.setLocalState({ position: b.session.classSpawn?.position ?? home, health: 100 }), 100);

  const seen = new Set<number>();
  b.session.onRemoteUpdate((update) => {
    if (update.type === "foot") seen.add(update.playerId);
  });
  await awaitFor("B to see A's sync", () => (seen.has(aId) ? aId : null), 15_000);
  await awaitFor("A to see B in the pool", () => (a.session.players.has(bId) ? bId : null));

  let since = new Date().toISOString();
  const step = async (command: string, oracle: string): Promise<string> => {
    since = new Date(Date.now() - 1000).toISOString();
    a.session.chat(command);
    const line = await awaitLogLine(since, oracle);
    log("oracle", line);
    return line;
  };

  // --- 1) game text / sound ------------------------------------------------
  await step("/gt 3", "[rpc] gt ");
  await awaitFor("game text", () => aMisc.find((entry) => entry.startsWith("gt:")));
  check(aMisc.includes("gt:3:3000:~r~RPC~w~ PROOF"), `game text decoded ${aMisc.find((e) => e.startsWith("gt:"))}`);
  await step("/snd 1057", "[rpc] snd ");
  await awaitFor("sound", () => aMisc.find((entry) => entry === "snd:1057"));

  // --- 2) camera -----------------------------------------------------------
  const aPos = () => ({ ...aState.position });
  await step("/cam", "[rpc] cam ");
  await awaitFor("camera position + lookAt", () => (aCameras.some((e) => e.type === "position") && aCameras.some((e) => e.type === "lookAt") ? true : null));
  const cam = a.session.cameraOf();
  check(cam.position !== null && Math.abs(cam.position.Pos.z - (aPos().z + 10)) < 1, `camera pos z=${cam.position?.Pos.z} expected ${aPos().z + 10}`);
  check(cam.lookAt !== null && cam.lookAt.CutType === 2, `camera lookAt cut=${cam.lookAt?.CutType} expected 2 (CAMERA_CUT)`);
  await step("/caminterp", "[rpc] caminterp ");
  await awaitFor("both interpolations", () => (a.session.cameraOf().interpolatePosition !== null && a.session.cameraOf().interpolateLookAt !== null ? true : null));
  check(a.session.cameraOf().interpolatePosition?.Time === 2000, "interpolate position Time 2000");
  check(a.session.cameraOf().interpolatePosition?.PosSet === true && a.session.cameraOf().interpolateLookAt?.PosSet === false, "PosSet distinguishes the axes");
  await step("/camoff", "[rpc] camoff ");
  await awaitFor("behind player", () => aCameras.find((e) => e.type === "behindPlayer"));
  check(a.session.cameraOf().position === null && a.session.cameraOf().interpolateLookAt === null, "162 resets the tracked camera");

  // --- 3) controllable / facing angle (+ the raw-quat convention oracle) ---
  await step("/freeze", "[rpc] freeze ");
  await awaitFor("controllable false", () => (a.session.isControllable() === false ? true : null));
  await step("/unfreeze", "[rpc] unfreeze ");
  await awaitFor("controllable true", () => (a.session.isControllable() === true ? true : null));

  delete aState.rotation; // no rotation pushed: the RPC 19 override alone rides the 207
  await step("/face 90", "[rpc] face ");
  await awaitFor("facing effect", () => (effectOf("facingAngle")?.angle === 90 ? true : null));
  await sleep(400);
  const angle90 = facingOf(await step("/angle", "[angle] "));
  log("angle", `server facing after /face 90 with the override riding the 207: ${angle90.toFixed(1)}`);
  check(Math.abs(angle90 - 90) <= 2, `facing after /face 90 read ${angle90.toFixed(1)} (270 would mean the CONJUGATE convention)`);
  // The game turns to 85° (inside the 10° window: override consumed), then 180° (its own push wins).
  aState.rotation = quatFromZAngle(85);
  await sleep(300);
  aState.rotation = quatFromZAngle(180);
  await sleep(400);
  const angle180 = facingOf(await step("/angle", "[angle] "));
  check(Math.abs(angle180 - 180) <= 2, `facing after the game's 180° push read ${angle180.toFixed(1)}`);
  // The session boundary rule: A pushes a STANDARD 90° yaw; B's relayed `foot`
  // update must carry that same standard quaternion (not its wire conjugate).
  const sent90 = quatFromZAngle(90);
  const bFootBefore = bUpdates.length;
  aState.rotation = sent90;
  await sleep(500);
  const relayed = bUpdates.slice(bFootBefore).filter((u) => u.type === "foot" && u.playerId === aId).at(-1);
  if (relayed === undefined || relayed.type !== "foot") {
    failures.push("B received no foot relay from A while A streamed the 90° yaw");
  } else {
    const r = relayed.data.Rotation;
    const err = Math.max(Math.abs(r.x - sent90.x), Math.abs(r.y - sent90.y), Math.abs(r.z - sent90.z), Math.abs(r.w - sent90.w));
    log("quat", `A sent ${JSON.stringify(sent90)} -> B received ${JSON.stringify(r)} (max err ${err.toExponential(2)})`);
    check(err < 1e-3, `B's relayed quaternion is the standard form A sent (err ${err}; the conjugate would show z = ${(-sent90.z).toFixed(4)})`);
  }
  delete aState.rotation;

  // --- 4) velocity / ammo / armed / reset / wanted -------------------------
  await step("/vel", "[rpc] vel ");
  await awaitFor("velocity effect", () => effectOf("velocity"));
  check(Math.abs((effectOf("velocity")?.velocity.z ?? 0) - 0.5) < 1e-6, "velocity z 0.5");
  await step("/ammo 22 77", "[rpc] ammo ");
  await awaitFor("ammo effect", () => effectOf("ammo"));
  check(effectOf("ammo")?.weapon === 22 && effectOf("ammo")?.ammo === 77, `ammo decoded ${JSON.stringify(effectOf("ammo"))}`);
  await step("/armed 22", "[rpc] armed ");
  await awaitFor("armed effect", () => (effectOf("armedWeapon")?.weapon === 22 ? true : null));
  await step("/resetw", "[rpc] resetw ");
  await awaitFor("reset effect", () => effectOf("resetWeapons"));
  await step("/wanted 3", "[rpc] wanted ");
  await awaitFor("wanted effect", () => (a.session.wantedLevel() === 3 ? true : null));

  // --- 5) drunk level rides packet 205 ------------------------------------
  await step("/drunk 2000", "[rpc] drunk ");
  await awaitFor("drunk effect", () => (a.session.drunkLevel() === 2000 ? true : null));
  await step("/cash 1", "[cash] "); // a money change: the 205 must carry DrunkLevel 2000, not 0
  await sleep(300);
  const drunkLine = await step("/drunkcheck", "[drunkcheck] ");
  check(drunkLine.includes("server-drunk=2000"), `server drunk view after the money 205: "${drunkLine}"`);

  // --- 6) team / rename (pool, both sides) ---------------------------------
  await step("/team 2", "[rpc] team ");
  await awaitFor("A's own team", () => (a.session.selfTeam() === 2 ? true : null));
  await awaitFor("B's view of A's team", () => (b.session.players.get(aId)?.team === 2 ? true : null));
  const newName = `rnA${suffix}`;
  await step(`/rename ${newName}`, "[rpc] rename ");
  await awaitFor("A's own name", () => (a.session.selfName() === newName ? true : null));
  await awaitFor("B's view of A's name", () => (b.session.players.get(aId)?.name === newName ? true : null));
  check(a.session.playerBoard().find((row) => row.id === aId)?.name === newName, "board row carries the new name");

  // --- 7) virtual world: stream-out / stream-in on B ------------------------
  await step("/vw 1", "[rpc] vw ");
  await awaitFor("B's streamOut for A", () => bUpdates.find((u) => u.type === "streamOut" && u.playerId === aId), 12_000);
  await step("/vw 0", "[rpc] vw ");
  const streamIn = await awaitFor("B's streamIn for A", () => bUpdates.find((u) => u.type === "streamIn" && u.playerId === aId), 12_000);
  if (streamIn.type === "streamIn") {
    log("vw", `B streamIn for A: skin=${streamIn.data.Skin} team=${streamIn.data.Team} angle=${streamIn.data.Angle.toFixed(1)} pos=${streamIn.data.Pos.x.toFixed(1)} ${streamIn.data.Pos.y.toFixed(1)}`);
    check(streamIn.data.Team === 2, `streamIn Team=${streamIn.data.Team} expected 2`);
    check(Math.abs(streamIn.data.Pos.x - aState.position.x) < 5, "streamIn Pos is A's synced position");
  }
  await awaitFor("A's streamIn for B (B came back into range)", () => aUpdates.find((u) => u.type === "streamIn" && u.playerId === bId), 12_000);

  // --- 8) environment: bounds / clock -------------------------------------
  await step("/bounds", "[rpc] bounds ");
  await awaitFor("world bounds", () => aWorld.find((s) => s.kind === "worldBounds"));
  const bounds = a.session.worldBounds();
  check(Math.abs(bounds.x - (aState.position.x + 500)) < 1 && Math.abs(bounds.w - (aState.position.y - 500)) < 1, `bounds decoded ${JSON.stringify(bounds)}`);
  await step("/clock 1", "[rpc] clock ");
  await awaitFor("clock shown", () => (a.session.clockShown() ? true : null));
  await step("/clock 0", "shown=0");
  await awaitFor("clock hidden", () => (a.session.clockShown() === false ? true : null));

  // --- 9) chat bubble (B only) / animation (both) / audio stream / kill feed
  await step("/bubble hello there", "[rpc] bubble ");
  await awaitFor("B's bubble for A", () => bMisc.find((e) => e.startsWith(`bubble:${aId}:`)));
  check(bMisc.includes(`bubble:${aId}:hello there:5000:50`), `bubble decoded ${bMisc.find((e) => e.startsWith("bubble:"))}`);
  check(!aMisc.some((e) => e.startsWith("bubble:")), "the author never receives its own bubble (skipFrom)");
  await step("/anim", "[rpc] anim ");
  await awaitFor("A's animation", () => aMisc.find((e) => e === `anim:${aId}:DANCING:DAN_Down_A`));
  await awaitFor("B's animation for A", () => bMisc.find((e) => e === `anim:${aId}:DAN_Down_A`));
  await step("/animclear", "[rpc] animclear ");
  await awaitFor("A's clear", () => aMisc.find((e) => e === `animclear:${aId}`));
  await awaitFor("B's clear for A", () => bMisc.find((e) => e === `animclear:${aId}`));
  await step("/stream http://example.invalid/a.ogg", "[rpc] stream ");
  await awaitFor("stream play", () => aMisc.find((e) => e === "stream:http://example.invalid/a.ogg"));
  await step("/streamoff", "[rpc] streamoff ");
  await awaitFor("stream stop", () => aMisc.find((e) => e === "streamoff"));
  await step("/deathmsg", "[rpc] deathmsg ");
  await awaitFor("death message", () => aMisc.find((e) => e === `dm:${aId}:${aId}:24`));

  // --- 10) outgoing M5-10 reports: RPC 115 / 26 / 154 oracles --------------
  since = new Date(Date.now() - 1000).toISOString();
  a.session.reportDamage({ taking: true, playerId: bId, damage: 5, weaponId: 22, bodypart: BODY_PART.Torso });
  log("oracle", await awaitLogLine(since, `[dmg] take ${aId} from ${bId}`));
  a.session.reportDamage({ taking: false, playerId: bId, damage: 7.5, weaponId: 22, bodypart: BODY_PART.Head });
  log("oracle", await awaitLogLine(since, `[dmg] give ${aId} to ${bId}`));
  const vehicleId = a.session.localSeating?.vehicleId ?? [...a.session.vehicles.keys()][0];
  check(vehicleId !== undefined, "a streamed vehicle to announce against");
  if (vehicleId !== undefined) {
    // RPC 26 needs us OnFoot + the vehicle streamed in (vehicles_impl.hpp
    // PlayerEnterVehicleHandler); RPC 154 needs the server to see us as its
    // DRIVER/PASSENGER with that vehicle as our seat record (line 96) — so
    // the exit is announced from a real driving stream (packet 200).
    a.session.sendEnterVehicle(vehicleId, false);
    log("oracle", await awaitLogLine(since, `[enter] ${aId} vehicle=${vehicleId}`));
    const carPos = a.session.vehicles.get(vehicleId)?.Position ?? aState.position;
    a.session.setVehicleState({ vehicleId, position: { ...carPos }, health: 1000, playerHealth: 100 });
    await sleep(500); // 200s flow: the server's state is Driver with this vehicle
    a.session.sendExitVehicle(vehicleId);
    log("oracle", await awaitLogLine(since, `[exit] ${aId} vehicle=${vehicleId}`));
    a.session.setVehicleState(null);
    await sleep(400); // back on foot (the derby re-seats us: RPC 70 + 12, applied above)
  }

  // --- 11) spectate: 212 keeps the server Spectating at OUR position --------
  const bPos = b.session.classSpawn?.position ?? home;
  await step(`/spec ${bId}`, "[rpc] spec ");
  log("oracle", await awaitLogLine(since, `[spec] ${aId} spectating`));
  await awaitFor("A's spectate target", () => (a.session.spectatingOf().enabled && a.session.spectatingOf().target?.kind === "player" ? true : null));
  check(a.session.spectatingOf().target?.kind === "player" && (a.session.spectatingOf().target as { playerId: number }).playerId === bId, "126 target is B");
  const specCam = { x: bPos.x + 3, y: bPos.y + 4, z: bPos.z + 20 };
  aState.position = { ...specCam };
  const before212 = a.wire.count(212);
  const before207 = a.wire.count(207);
  await sleep(700);
  check(a.wire.count(212) - before212 >= 10, `212s flowed while spectating (${a.wire.count(212) - before212})`);
  check(a.wire.count(207) === before207, "no 207 while spectating");
  const spec = myposOf(await step("/mypos", "[mypos] "));
  check(spec.state === 9, `server state while spectating = ${spec.state} (expected 9 SPECTATING — a stray 207 flips it)`);
  check(Math.abs(spec.x - specCam.x) < 1 && Math.abs(spec.z - specCam.z) < 1, `server position from our 212: ${spec.x} ${spec.y} ${spec.z}`);

  aState.position = { ...home };
  heartbeat = false; // let the fallback class spawn flow after the respawn first
  await step("/specoff", "[rpc] specoff ");
  await awaitFor("spawnRequested after the toggle-off", () => (a.session.state === "spawnRequested" || a.session.state === "spawned" ? true : null));
  await awaitFor("A spawned again", () => (a.session.state === "spawned" ? true : null));
  log("oracle", await awaitLogLine(since, `[spec] ${aId} left spectating`));
  check(a.session.spectatingOf().enabled === false, "spectate state cleared");
  const beforeFoot = a.wire.count(207);
  await sleep(500);
  check(a.wire.count(207) - beforeFoot >= 5, "207 flows again after the respawn");
  const back = myposOf(await step("/mypos", "[mypos] "));
  check(back.state === 1 || back.state === 8, `server state after /specoff = ${back.state} (expected 1 ONFOOT)`);
  heartbeat = true;
  check(aSpectate.map((e) => e.type).join(",") === "toggle,player,toggle", `spectate event order ${aSpectate.map((e) => e.type).join(",")}`);

  // --- 12) SetSpawnInfo: the next respawn uses it ---------------------------
  await step("/spawninfo", "[rpc] spawninfo ");
  await awaitFor("spawnInfo effect", () => effectOf("spawnInfo"));
  check(a.session.classSpawn?.model === 101 && Math.abs((a.session.classSpawn?.position.x ?? 0) - (aState.position.x + 5)) < 1, `classSpawn replaced: ${JSON.stringify(a.session.classSpawn)}`);
  heartbeat = false;
  since = new Date(Date.now() - 1000).toISOString();
  a.session.chat("/kill");
  await awaitFor("A wasted", () => (a.session.state === "wasted" ? true : null));
  await awaitFor("A respawned", () => (a.session.state === "spawned" ? true : null), 12_000);
  log("oracle", await awaitLogLine(since, `[spawn] ${aId} skin=101`));
  await sleep(400);
  const respawnPos = myposOf(await step("/mypos", "[mypos] "));
  check(Math.abs(respawnPos.x - (a.session.classSpawn?.position.x ?? 0)) < 1, `the fallback foot state streams the SetSpawnInfo spot (${respawnPos.x} vs ${a.session.classSpawn?.position.x})`);
  aState.health = 100;
  aState.position = { ...(a.session.classSpawn?.position ?? home) };
  heartbeat = true;
  // Re-arm the session's death latch with a LIVING push before the next /kill: the latch only
  // re-arms on a > 0 health push after a respawn (the hidden-tab stale-hp-0 guard), and the
  // 100 ms heartbeat could otherwise miss the window (flaked once on 2026-10-16).
  a.session.setLocalState({ position: aState.position, health: 100 });
  await sleep(150);

  // --- 13) ForcePlayerClassSelection: the next respawn re-requests the class
  await step("/forceclass", "[rpc] forceclass ");
  await awaitFor("forceClassSelection effect", () => effectOf("forceClassSelection"));
  since = new Date(Date.now() - 1000).toISOString();
  a.session.chat("/kill");
  await awaitFor("A wasted (2)", () => (a.session.state === "wasted" ? true : null));
  log("oracle", await awaitLogLine(since, `[cls] ${aId} class=0`, 12_000));
  await awaitFor("A respawned via class selection", () => (a.session.state === "spawned" ? true : null), 12_000);
  log("oracle", await awaitLogLine(since, `[spawn] ${aId} skin=0`));
  check(a.session.classSpawn?.model === 0, "the class response replaced the SetSpawnInfo skin again");
  aState.health = 100;
  aState.position = { ...(a.session.classSpawn?.position ?? home) };

  clearInterval(beat);
  clearInterval(bBeat);
  console.log(
    failures.length === 0
      ? "PROOF OK: game text, sound, camera (pos/lookAt/interpolate/behind), freeze, facing angle (override on the 207 + the " +
          "raw-quat convention read ~90 server-side), velocity/ammo/armed/reset/wanted, drunk level on packet 205, team + rename " +
          "(both sides), /vw stream-out + stream-in on B, bounds/clock, chat bubble (B only), animation (both), audio stream, " +
          "kill feed, RPC 115/26/154 oracles, spectate (212 keeps SPECTATING at our position, /specoff respawns + 207 resumes), " +
          "SetSpawnInfo respawn, ForceClassSelection respawn — all verified against the wire + docker logs"
      : `PROOF FAILED: ${failures.join("; ")}`,
  );

  for (const probe of [a, b]) {
    probe.session.stop();
    probe.raknet.close("done");
  }
  await sleep(300);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("rpc-proof-a failed:", error);
  process.exit(1);
});
