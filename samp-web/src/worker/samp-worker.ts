/**
 * Dedicated-worker host for ONE SA-MP connection (see protocol.ts for why the
 * network loop must live in a worker).
 *
 * The worker owns the full client stack —
 *
 *   WebSocketTransport (bridge) -> RakNetClient -> RakNetWire -> SampSession
 *
 * — exactly as the Node connect scripts and OpenSA's direct path compose it.
 * The main thread drives it over postMessage with the protocol in protocol.ts:
 * state snapshots in, game state / chat out, session events fanned back.
 *
 * `createWorkerHost` is the testable core (transport injectable, post function
 * injected); the bottom of the file wires it to the real worker global scope.
 * The RakNet/SAMP timers (keepalive 5 s, tick 25 ms, sync 30 Hz) all run HERE,
 * where background-tab throttling cannot reach them.
 */

import { RakNetWire } from "../client/raknet-wire.js";
import { SampSession, type RemotePlayer, type RemoteVehicle, type SyncLoopState } from "../client/samp-session.js";
import type { PortLoopChannel } from "../client/port-rate-loop.js";
import { RakNetClient } from "../raknet/client.js";
import type { Transport } from "../raknet/transport.js";
import { MessagePortTransport } from "../raknet/message-port-transport.js";
import { WebSocketTransport } from "../raknet/websocket-transport.js";
import { ScheduledActorCoalescer } from "./actor-coalescer.js";
import {
  type ClassSpawn,
  isMainToWorkerMessage,
  type MainToWorkerMessage,
  type WorkerConnection,
  type WorkerStatus,
  type WorkerToMainMessage,
} from "./protocol.js";

export interface WorkerHostDeps {
  /** Builds the datagram transport for a connect (default: the bridge WebSocket; tests inject a loopback). */
  createTransport?: (url: string) => Transport;
  /** Status-poll cadence in ms (default 250 — worker timers are not throttled). */
  statusIntervalMs?: number;
  /** Actor position/facing coalescing window in ms (default 16; 0 posts every actor event verbatim). */
  actorFlushMs?: number;
  /** Worker→main delivery-probe cadence in ms (default 500; 0 disables the heartbeat). */
  heartbeatMs?: number;
  /**
   * Test seams forwarded to the session's throttle-immune sync loops
   * (SampSessionConfig.makeLoopChannel / loopClock — pumpable fake channels
   * and a fake clock; see PortRateLoop).
   */
  loopSeams?: { makeLoopChannel?: () => PortLoopChannel; loopClock?: () => number };
}

export interface WorkerHost {
  /** Handle one main->worker message. */
  handle(message: MainToWorkerMessage): void;
  /** Tear everything down (tests). */
  dispose(): void;
}

const DEFAULT_STATUS_INTERVAL_MS = 250;
/** Delivery-probe heartbeat cadence: a lag sample every 500 ms while online. */
const DEFAULT_HEARTBEAT_MS = 500;
/** The graceful RakNet close defers teardown 50 ms so the bye packet hits the wire. */
const DISCONNECT_FINISH_MS = 150;

/** The sync-loop diagnostic while no session exists (also the facade's offline mirror). */
const EMPTY_SYNC_LOOP_STATE: SyncLoopState = { running: false, ticks: 0, lastTickAtMs: null, lastSendAtMs: null, serverHealthOverride: null, pushedHealth: undefined, localCacheHealth: undefined };

/** Best-effort error text (thrown values may be anything). */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Signature of the scoreboard rows (the session's `playerBoard` — pool
 * players PLUS ourselves), so join/quit/skin/colour/score/ping AND the M5-10
 * team/name/nametag changes each emit one `players` event. Exported for tests.
 */
export function playersSignature(board: readonly RemotePlayer[]): string {
  let sig = "";
  for (const p of board) {
    sig +=
      `${p.id}:${p.name}:${p.isNpc ? 1 : 0}:${p.color ?? ""}:${p.skin ?? ""}:${p.score ?? ""}:${p.ping ?? ""}:` +
      `${p.team ?? ""}:${p.nametagHidden ? 1 : 0};`;
  }
  return sig;
}

/** Signature of the class spawn ("" while none) — the `classSpawn` event re-posts on every change. Exported for tests. */
export function classSpawnSignature(cs: ClassSpawn | null): string {
  return cs === null ? "" : `${cs.model}:${cs.position.x}:${cs.position.y}:${cs.position.z}:${cs.zAngle}`;
}

/**
 * Signature of the streamed vehicle pool: membership (RPC 164/165) and every
 * field the M5-10 script RPCs patch in place — health (147), position (159),
 * angle (160), interior (65), the four damage words (106), mods (57), plate
 * (123), params (24), colours / paintjob / added components (RPC 96 SetColour, SetPaintjob,
 * AddComponent patch Colour1/2, Paintjob, ModsAdded) — so each
 * change re-posts the `vehicles` snapshot.
 * Exported for tests.
 */
export function vehiclesSignatureOf(vehicles: readonly RemoteVehicle[]): string {
  let sig = "";
  for (const v of vehicles) {
    const p = v.Params;
    const params = p === undefined ? "" : `${p.engine},${p.lights},${p.alarm},${p.doors},${p.bonnet},${p.boot},${p.objective},${p.siren},${p.doorDriver},${p.doorPassenger},${p.doorBackLeft},${p.doorBackRight},${p.windowDriver},${p.windowPassenger},${p.windowBackLeft},${p.windowBackRight}`;
    sig +=
      `${v.VehicleID}:${v.StreamGeneration ?? ""}:${v.ModelID}:${v.Health}:${v.Colour1}/${v.Colour2}:` +
      `${v.Position.x},${v.Position.y},${v.Position.z}:${v.Angle}:${v.Interior}:` +
      `${v.PanelDamage}/${v.DoorDamage}/${v.LightDamage}/${v.TyreDamage}:${v.Mods.join(",")}:${v.Paintjob}:${(v.ModsAdded ?? []).join(",")}:${v.Plate ?? ""}:${params};`;
  }
  return sig;
}

/**
 * Build the worker-side host.  `post` delivers worker->main messages (the real
 * entry passes `self.postMessage`; tests collect them directly).
 */
export function createWorkerHost(
  post: (message: WorkerToMainMessage) => void,
  deps: WorkerHostDeps = {},
): WorkerHost {
  const createTransport = deps.createTransport ?? ((url: string) => new WebSocketTransport(url));
  const statusIntervalMs = deps.statusIntervalMs ?? DEFAULT_STATUS_INTERVAL_MS;
  const heartbeatMs = deps.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  // Last-write-wins per actor for SetActorPos/SetActorFacingAngle, one message per window;
  // every teardown path flushes before it posts the closed state.
  const actorCoalescer = new ScheduledActorCoalescer(
    (output) =>
      post(
        output.kind === "batch"
          ? { type: "event", name: "actorBatch", payload: output.records }
          : { type: "event", name: "actor", payload: output.event },
      ),
    { intervalMs: deps.actorFlushMs },
  );

  // One connection per host; a generation token makes every async continuation
  // and close callback from a superseded connection a no-op (the worker-side
  // twin of the fix for OpenSA's "closed by user" reconnect race).
  let generation = 0;
  let connection: WorkerConnection = "closed";
  let detail = "";
  /** `server denied: <reason>` once RPC 130 landed this connection ("" otherwise); sticks until the next connect. */
  let deniedDetail = "";
  let session: SampSession | null = null;
  let inputAvailable = true;
  let inputRevision: number | null = null;
  let raknet: RakNetClient | null = null;
  let transport: Transport | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let probeTimer: ReturnType<typeof setInterval> | null = null;
  let lastStatus: WorkerStatus | null = null;
  let sentInit = false;
  /** Signature of the last posted classSpawn ("" = none yet): RPC 68 SetSpawnInfo / 153 self-skin / 128 re-post it. */
  let classSpawnSig = "";
  let playersSig = "";
  let vehiclesSig = "";
  let deathDropsSig = "";
  let finished = true; // no teardown pending

  function pushStatus(): void {
    // M5-10: an RPC 130 denial names its reason; the text sticks through the
    // server's follow-up disconnect (onClose would otherwise overwrite it
    // with the bare RakNet reason) so the panel's auto-retry can read it.
    const reason = session?.deniedReasonName() ?? null;
    if (reason !== null && deniedDetail === "") {
      deniedDetail = `server denied: ${reason}`;
    }
    const status: WorkerStatus = {
      connection,
      detail: deniedDetail !== "" ? deniedDetail : detail,
      session: session === null ? "" : session.state,
      players: session?.players.size ?? 0,
      ...(reason !== null ? { denied: reason } : {}),
    };
    const last = lastStatus;
    if (
      last !== null &&
      last.connection === status.connection &&
      last.detail === status.detail &&
      last.session === status.session &&
      last.players === status.players &&
      last.denied === status.denied
    ) {
      return;
    }
    lastStatus = status;
    post({ type: "state", state: status });
  }

  /** Signature of the vehicle pool: RPC 164/165 membership plus every M5-10 script patch the `vehicles` snapshot must re-post. */
  function vehiclesSignature(s: SampSession): string {
    return vehiclesSignatureOf([...s.vehicles.values()]);
  }

  function pushSpawnSnapshots(s: SampSession): void {
    if (!sentInit && s.init !== null) {
      sentInit = true;
      post({ type: "event", name: "init", payload: s.init });
    }
    const cs = s.classSpawn;
    const csig = classSpawnSignature(cs);
    if (csig !== "" && csig !== classSpawnSig) {
      classSpawnSig = csig;
      post({ type: "event", name: "classSpawn", payload: cs! });
    }
  }

  /**
   * Watch the session for changes the session layer has no callback for
   * (pool contents, init/classSpawn appearing) and post them as events.
   */
  function startPolling(): void {
    if (pollTimer !== null) return;
    pollTimer = setInterval(() => {
      const s = session;
      if (s === null) return;
      // Re-posted on every CHANGE (not just once): RPC 68 SetSpawnInfo replaces
      // it, a class cycle (RPC 128) and an own-skin RPC 153 rewrite it too.
      pushSpawnSnapshots(s);
      const psig = playersSignature(s.playerBoard());
      if (psig !== playersSig) {
        playersSig = psig;
        post({ type: "event", name: "players", payload: s.playerBoard() });
      }
      const vsig = vehiclesSignature(s);
      if (vsig !== vehiclesSig) {
        vehiclesSig = vsig;
        post({ type: "event", name: "vehicles", payload: [...s.vehicles.values()] });
      }
      // Client-local corpse money drops: spawn + claim both change the small
      // list, so a signature of id:amount posts the whole snapshot on change.
      const dsig = [...s.deathDropsOf().values()].map((d) => `${d.id}:${d.amount}`).join(";");
      if (dsig !== deathDropsSig) {
        deathDropsSig = dsig;
        post({ type: "event", name: "deathDrops", payload: [...s.deathDropsOf().values()] });
      }
      pushStatus();
    }, statusIntervalMs);
  }

  function stopPolling(): void {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  /** Delivery probes date every heartbeat at post time; the main thread turns arrivals into lag samples. */
  function startProbes(): void {
    if (probeTimer !== null || heartbeatMs <= 0) return;
    probeTimer = setInterval(() => post({ type: "probe", sentUtc: Date.now() }), heartbeatMs);
  }

  function stopProbes(): void {
    if (probeTimer !== null) {
      clearInterval(probeTimer);
      probeTimer = null;
    }
  }

  function resetSessionTracking(): void {
    sentInit = false;
    classSpawnSig = "";
    playersSig = "";
    vehiclesSig = "";
    deathDropsSig = "";
    lastStatus = null;
  }

  async function connect(msg: Extract<MainToWorkerMessage, { type: "connect" }>): Promise<void> {
    if (connection !== "closed") return; // one connection per host; ignore while busy
    const gen = ++generation;
    finished = false;
    resetSessionTracking();
    connection = "connecting";
    detail = "";
    deniedDetail = "";
    startProbes();
    pushStatus();

    let t: Transport;
    try {
      t = msg.transportPort ? new MessagePortTransport(msg.transportPort) : createTransport(msg.url);
    } catch (error) {
      connection = "closed";
      detail = messageOf(error);
      pushStatus();
      finish(gen);
      return;
    }
    transport = t;
    // Fail fast when the bridge never opens (the RakNet handshake would
    // otherwise just time out).  Optional collaboration: only WebSocket-shaped
    // transports expose `opened`.
    const opened = (t as { opened?: Promise<void> }).opened;
    if (opened !== undefined) {
      try {
        await opened;
      } catch (error) {
        if (gen !== generation) return;
        t.close();
        transport = null;
        connection = "closed";
        detail = `bridge unreachable (${messageOf(error)})`;
        pushStatus();
        finish(gen);
        return;
      }
    }
    if (gen !== generation) {
      if (transport === t) t.close(); // disconnect() may already have closed it
      return;
    }

    const rk = new RakNetClient(t);
    raknet = rk; // visible to the disconnect path while the handshake is running
    if (t instanceof MessagePortTransport) t.onClose((reason) => rk.close(reason));
    rk.onClose((reason) => {
      if (gen !== generation) return; // stale client from a superseded connection
      if (finished) return; // user disconnect: final state already posted
      actorCoalescer.flush();
      session?.stop(); // halt the sync loop; keep the pools for the UI post-mortem
      connection = "closed";
      detail = reason;
      pushStatus();
      finish(gen);
    });

    try {
      const info = await rk.connect(msg.host, msg.port);
      if (gen !== generation) return;
      const s = new SampSession(new RakNetWire(rk), {
        name: msg.name,
        textEncoding: msg.textEncoding,
        token: info.token,
        classSelection: msg.classSelection,
        acceptedHitAttribution: msg.acceptedHitAttribution,
        ...deps.loopSeams,
      });
      s.onRemoteUpdate((payload) => post({ type: "event", name: "remoteUpdate", payload }));
      s.onWorldEvent((payload) => post({ type: "event", name: "worldEvent", payload }));
      s.onTextdraw((payload) => post({ type: "event", name: "textdraw", payload }));
      s.onTextdrawSelect((payload) => post({ type: "event", name: "textdrawSelect", payload }));
      s.onMenu((payload) => post({ type: "event", name: "menu", payload }));
      s.onTextLabel((payload) => post({ type: "event", name: "textLabel", payload }));
      s.onGangZone((payload) => post({ type: "event", name: "gangZone", payload }));
      s.onPlayerMarkers((payload) => post({ type: "event", name: "playerMarkers", payload }));
      s.onCheckpoint((payload) => post({ type: "event", name: "checkpoint", payload }));
      s.onMapIcon((payload) => post({ type: "event", name: "mapIcon", payload }));
      s.onWorldState((payload) => post({ type: "event", name: "worldState", payload }));
      s.onChat((payload) => post({ type: "event", name: "chat", payload }));
      s.onLocalSeating((payload) => post({ type: "event", name: "localSeating", payload }));
      s.onDialog((payload) => post({ type: "event", name: "dialog", payload }));
      s.onMoney((payload) => post({ type: "event", name: "money", payload }));
      s.onPlayerEffect((payload) => {
        if (payload.kind === "spawn") {
          // A complete death/respawn can fit between polls or render frames.
          // The life callback must already see its placement and own player id.
          pushSpawnSnapshots(s);
          pushStatus();
        }
        post({ type: "event", name: "playerEffect", payload });
      });
      s.onClassInfo((payload) => post({ type: "event", name: "classInfo", payload }));
      s.onGameText((payload) => post({ type: "event", name: "gameText", payload }));
      s.onSound((payload) => post({ type: "event", name: "sound", payload }));
      s.onCamera((payload) => post({ type: "event", name: "camera", payload }));
      s.onDeathMessage((payload) => post({ type: "event", name: "deathMessage", payload }));
      s.onChatBubble((payload) => post({ type: "event", name: "chatBubble", payload }));
      s.onAnimation((payload) => post({ type: "event", name: "animation", payload }));
      s.onAudioStream((payload) => post({ type: "event", name: "audioStream", payload }));
      s.onSpectate((payload) => post({ type: "event", name: "spectate", payload }));
      s.onVehicleEvent((payload) => post({ type: "event", name: "vehicleEvent", payload }));
      s.onActor((payload) => actorCoalescer.push(payload));
      s.setInputAvailable(inputAvailable);
      session = s;
      connection = "online";
      pushStatus();
      s.start();
      startPolling();
    } catch (error) {
      if (gen !== generation) return;
      actorCoalescer.flush();
      rk.close(); // no-op when the failure WAS the teardown
      session = null;
      raknet = null;
      transport = null;
      stopProbes();
      connection = "closed";
      detail = messageOf(error);
      pushStatus();
      finish(gen);
    }
  }

  function disconnect(): void {
    const gen = ++generation; // supersede in-flight connects and their callbacks
    actorCoalescer.flush();
    const s = session;
    const rk = raknet;
    session = null;
    raknet = null;
    if (rk === null) transport?.close(); // cancel while the bridge is still opening
    transport = null; // the RakNet teardown closes it
    stopPolling();
    stopProbes();
    connection = "closed";
    detail = "disconnected";
    deniedDetail = ""; // the user's own disconnect ends the denial's status text
    s?.stop();
    pushStatus();
    if (rk !== null) {
      rk.close("disconnected"); // graceful when connected: bye packet, teardown ~50 ms
      // onClose is gen-guarded away by now — settle on our own short timer
      // (just past the 50 ms deferred teardown) so `done` lands deterministically.
      setTimeout(() => finish(gen), DISCONNECT_FINISH_MS);
      return;
    }
    finish(gen);
  }

  /** Post `done` once teardown is complete (idempotent per generation). */
  function finish(gen: number): void {
    if (gen !== generation || finished) return;
    finished = true;
    stopPolling();
    stopProbes();
    post({ type: "done" });
  }

  return {
    handle(message: MainToWorkerMessage): void {
      if (message.type === "inputAvailability") {
        if (inputRevision !== null && message.inputRevision <= inputRevision) return;
        inputRevision = message.inputRevision;
        inputAvailable = message.available;
        session?.setInputAvailable(inputAvailable);
        return;
      }
      if (
        inputRevision !== null &&
        (message.type === "localState" || message.type === "vehicleState" || message.type === "passengerState" ||
          message.type === "aimSync" || message.type === "bulletSync" || message.type === "enterVehicle" || message.type === "exitVehicle") &&
        message.inputRevision !== inputRevision
      ) return;
      switch (message.type) {
        case "connect":
          void connect(message);
          return;
        case "localState":
          session?.setLocalState(message.state);
          return;
        case "vehicleState":
          session?.setVehicleState(message.state);
          return;
        case "unoccupiedState":
          session?.setUnoccupiedVehicleState(message.state);
          return;
        case "trailerState":
          session?.setTrailerState(message.state);
          return;
        case "passengerState":
          session?.setPassengerState(message.state);
          return;
        case "vehiclePartDamage":
          session?.reportVehiclePartDamage(message.vehicleId, message.streamGeneration, message.part, message.state, message.revision);
          return;
        case "vehicleDeath":
          session?.reportVehicleDeath(message.vehicleId);
          return;
        case "aimSync":
          session?.sendAimSync(message.state);
          return;
        case "bulletSync":
          session?.sendBulletSync(message.shot);
          return;
        case "chat":
          session?.chat(message.text);
          return;
        case "dialogResponse":
          session?.respondDialog(message.response, message.listItem, message.text);
          return;
        case "textdrawClick":
          session?.clickTextdraw(message);
          return;
        case "textdrawCancel":
          session?.cancelTextdrawSelect();
          return;
        case "menuSelect":
          session?.selectMenuRow(message.row, message.menuId);
          return;
        case "menuExit":
          session?.exitMenu(message.menuId);
          return;
        case "pickUp":
          session?.sendPickUp(message.pickupId);
          return;
        case "reportDamage":
          session?.reportDamage(message.report);
          return;
        case "clearDeathAttribution":
          session?.clearDeathAttribution();
          return;
        case "enterVehicle":
          session?.sendEnterVehicle(message.vehicleId, message.passenger);
          return;
        case "exitVehicle":
          session?.sendExitVehicle(message.vehicleId);
          return;
        case "setWeaponSlots":
          session?.setWeaponSlots(message.update);
          return;
        case "requestClass":
          session?.requestClass(message.id);
          return;
        case "requestSpawn":
          session?.requestSpawn();
          return;
        case "clearPlacement":
          session?.clearServerPlacement();
          return;
        case "syncLoopState":
          post({ type: "event", name: "syncLoopState", payload: session ? session.syncLoopState() : { running: false, ticks: 0, lastTickAtMs: null, lastSendAtMs: null, serverHealthOverride: null, pushedHealth: undefined, localCacheHealth: undefined } });
          return;
        case "disconnect":
          disconnect();
          return;
      }
    },
    dispose(): void {
      generation++;
      finished = true;
      stopPolling();
      stopProbes();
      actorCoalescer.discard();
      session?.stop();
      session = null;
      raknet?.close("disposed");
      transport?.close();
      raknet = null;
      transport = null;
      connection = "closed";
      detail = "disposed";
    },
  };
}

// ---------------------------------------------------------------------------
// Real worker entry.  Guarded so importing this module in Node (tests use
// createWorkerHost directly) does not touch a nonexistent worker global.
// ---------------------------------------------------------------------------

type WorkerGlobalScopeShape = {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage: (message: unknown) => void;
};

const scope = globalThis as unknown as Partial<WorkerGlobalScopeShape>;

if (typeof scope.postMessage === "function") {
  const host = createWorkerHost((message) => scope.postMessage!(message));
  scope.onmessage = (event: { data: unknown }): void => {
    const message = event.data;
    if (isMainToWorkerMessage(message)) host.handle(message);
  };
}
