/**
 * Message protocol between the main thread (SampWorkerClient facade) and the
 * dedicated worker hosting the network stack (samp-worker.ts).
 *
 * WHY A WORKER: Chromium throttles timers in background tabs (down to ~1/min
 * after 5 min hidden).  The RakNet keepalive (5 s), the reliability tick
 * (25 ms) and the SAMP sync loop (30 Hz) all run on setInterval — in a
 * background tab they go silent, the server stops hearing from us and drops
 * the "silent peer".  Dedicated workers are NOT subject to the owning tab's
 * timer throttling, so the whole client (WebSocketTransport -> RakNetClient
 * -> SampSession) lives there and the main thread only forwards game state
 * in and events out.
 *
 * Every message is structured-clone-safe: plain objects, numbers, strings
 * and typed arrays only (PlayerInit.VehicleModels survives as a Uint8Array).
 */

import type {
  ActorEvent,
  AnimationEvent,
  AudioStreamEvent,
  CameraEvent,
  ChatBubbleEvent,
  ChatMessage,
  CheckpointEvent,
  ClassInfo,
  DamageReport,
  DeathDrop,
  DeathMessageEvent,
  GameTextEvent,
  GangZoneEvent,
  LocalAimState,
  LocalBulletShot,
  LocalPassengerState,
  LocalPlayerState,
  LocalTrailerState,
  LocalUnoccupiedVehicleState,
  LocalVehicleState,
  LocalSeating,
  MapIconEvent,
  MenuEvent,
  PlayerEffect,
  PlayerMarkersEvent,
  RemotePlayer,
  RemoteUpdate,
  RemoteVehicle,
  SoundEvent,
  SpectateEvent,
  TextdrawClick,
  TextdrawEvent,
  TextdrawSelectEvent,
  TextLabelEvent,
  VehicleEvent,
  WeaponSlotsUpdate,
  WorldStateEvent,
  WorldEvent,
  SessionState,
  SyncLoopState,
} from "../client/samp-session.js";
import type { TextEncoding } from "../client/cp1251.js";
import type { DatagramPort } from "../raknet/message-port-transport.js";
import type { PlayerInit, ShowDialog } from "../netcode/index.js";
import type { ActorBatch } from "./actor-coalescer.js";

/** Connection lifecycle as seen from the worker (mirrors the app's status line). */
export type WorkerConnection = "connecting" | "online" | "closed";

/** Status snapshot; posted on every change and once after each connect. */
export interface WorkerStatus {
  connection: WorkerConnection;
  /**
   * Last close reason / connect error ("" while healthy). After an RPC 130
   * denial it reads `server denied: <reason>` (M5-10) and keeps that text
   * through the server's follow-up disconnect — see `denied`.
   */
  detail: string;
  /** Raw SAMP session state; "" while no session exists yet. */
  session: SessionState | "";
  /** session.players.size. */
  players: number;
  /**
   * M5-10: the RPC 130 denial reason by name (`DENIAL_REASON`) once the server
   * refused us ("version mismatch", "bad name or name in use", …); absent
   * otherwise. A reconnect loop must not retry blindly on these two.
   */
  denied?: string;
}

/** The class-selection spawn point (SampSession.classSpawn). */
export interface ClassSpawn {
  model: number;
  position: { x: number; y: number; z: number };
  zAngle: number;
}

/** Options for the facade's {@link SampWorkerClient.connect} (the full bridge URL, target already appended). */
export interface WorkerConnectOptions {
  connectionType?: "websocket" | "webrtc";
  url: string;
  host: string;
  port: number;
  name: string;
  /** Wire text encoding (see SampSessionConfig.textEncoding); default "auto". */
  textEncoding?: TextEncoding;
  /** Manual class selection (see SampSessionConfig.classSelection); default false = auto spawn. */
  classSelection?: boolean;
  /** Defer death attribution until the game reports a validated positive taking hit. */
  acceptedHitAttribution?: boolean;
}

/** Optional only for legacy callers before their first availability boundary. */
type InputPublication = { inputRevision?: number };

/** Main thread -> worker. */
export type MainToWorkerMessage =
  | { type: "inputAvailability"; available: boolean; inputRevision: number }
  | { type: "clearDeathAttribution" }
  | ({ type: "connect"; transportPort?: DatagramPort } & WorkerConnectOptions)
  | ({ type: "localState"; state: LocalPlayerState } & InputPublication)
  | ({ type: "vehicleState"; state: LocalVehicleState | null } & InputPublication)
  /** A driverless streamed car we simulate (packet 209; null = stop). */
  | { type: "unoccupiedState"; state: LocalUnoccupiedVehicleState | null }
  /** The linked trailer's state while we drive the cab (packet 210; null = stop). */
  | { type: "trailerState"; state: LocalTrailerState | null }
  /** M5-10: our passenger seat while we ride one (packet 211 replaces 207; null = back on foot). */
  | ({ type: "passengerState"; state: LocalPassengerState | null } & InputPublication)
  /** M5-10: report our vehicle destroyed (RPC 136 VehicleDeath). */
  | { type: "vehicleDeath"; vehicleId: number }
  | { type: "vehiclePartDamage"; vehicleId: number; streamGeneration: number; part: string; state: number; revision: number }
  | ({ type: "aimSync"; state: LocalAimState } & InputPublication)
  | ({ type: "bulletSync"; shot: LocalBulletShot } & InputPublication)
  | { type: "chat"; text: string }
  | { type: "dialogResponse"; response: number; listItem: number; text: string }
  /** Click a selectable textdraw while selection mode is active (client RPC 83; the session gates on its own state). */
  | ({ type: "textdrawClick" } & TextdrawClick)
  /** ESC out of textdraw selection (client RPC 83 with INVALID_TEXTDRAW). */
  | { type: "textdrawCancel" }
  /** Select a row of the open server menu (client RPC 132; the session gates on its own menu state). */
  | { type: "menuSelect"; row: number; menuId: number }
  /** ESC out of the open server menu (client RPC 140; sent once per shown menu; dropped when `menuId` is no longer active). */
  | { type: "menuExit"; menuId: number }
  /** Report walking onto a server pickup (RPC 131; the client-mapped RPC 95 id). */
  | { type: "pickUp"; pickupId: number }
  /** M5-10: report damage taken/given (RPC 115 OnPlayerGiveTakeDamage). */
  | { type: "reportDamage"; report: DamageReport }
  /** M5-10: announce the start of entering a vehicle (RPC 26). */
  | ({ type: "enterVehicle"; vehicleId: number; passenger: boolean } & InputPublication)
  /** M5-10: announce the start of leaving a vehicle (RPC 154). */
  | ({ type: "exitVehicle"; vehicleId: number } & InputPublication)
  /** M5-10: our weapon slots + aim target (packet 204; the session sends on change, <= 1 Hz). */
  | { type: "setWeaponSlots"; update: WeaponSlotsUpdate }
  /** Manual class selection: request class `id` (the panel's ◀ ▶ cycle). */
  | { type: "requestClass"; id: number }
  /** Manual class selection: spawn on the selected class (the panel's ENTER). */
  | { type: "requestSpawn" }
  /** Drop a stale server placement override (the debug-teleport seam — see SampSession.clearServerPlacement). */
  | { type: "clearPlacement" }
  /** Ask the worker for the session's throttle-immune sync loop diagnostic (reply: a `syncLoopState` event). */
  | { type: "syncLoopState" }
  | { type: "disconnect" };

/** Worker -> main thread. */
export type WorkerToMainMessage =
  | { type: "state"; state: WorkerStatus }
  | { type: "event"; name: "remoteUpdate"; payload: RemoteUpdate }
  | { type: "event"; name: "worldEvent"; payload: WorldEvent }
  /** Script-shown HUD textdraws (RPC 134 show / 135 hide / 105 setString), verbatim. */
  | { type: "event"; name: "textdraw"; payload: TextdrawEvent }
  /** Textdraw selection mode (RPC 83 begin/end, or our own ESC cancel). */
  | { type: "event"; name: "textdrawSelect"; payload: TextdrawSelectEvent }
  /** Server menu lifecycle (RPC 76/77/78: `show` with the full menu, `hide`; also our own select / exit / reset). */
  | { type: "event"; name: "menu"; payload: MenuEvent }
  /** World markers (M5-8): text labels (RPC 36 show / 58 hide), verbatim. */
  | { type: "event"; name: "textLabel"; payload: TextLabelEvent }
  /** World markers (M5-8): gang zones (RPC 108/120/121/85), verbatim. */
  | { type: "event"; name: "gangZone"; payload: GangZoneEvent }
  /** Global player markers (packet 208 sync, or a local remove on PlayerQuit), verbatim. */
  | { type: "event"; name: "playerMarkers"; payload: PlayerMarkersEvent }
  /** World markers (M5-8): checkpoints (RPC 107/37/38/39), verbatim. */
  | { type: "event"; name: "checkpoint"; payload: CheckpointEvent }
  /** World markers (M5-8): map icons (RPC 56/144), verbatim (radar deferred). */
  | { type: "event"; name: "mapIcon"; payload: MapIconEvent }
  /**
   * Client-local corpse money drops snapshot (the whole small list — spawns
   * and claims both replace it; the pool poll posts on change).
   */
  | { type: "event"; name: "deathDrops"; payload: DeathDrop[] }
  /** Server-owned environment (weather / world time / interior / gravity / server teleport). */
  | { type: "event"; name: "worldState"; payload: WorldStateEvent }
  | { type: "event"; name: "chat"; payload: ChatMessage }
  /** Scoreboard rows (pool + ourselves) with last-known score/ping (RPC 155). */
  | { type: "event"; name: "players"; payload: RemotePlayer[] }
  /** The streamed vehicle pool (RPC 164/165 + the M5-10 script patches: health/position/angle/interior/damage/mods/plate/params). */
  | { type: "event"; name: "vehicles"; payload: RemoteVehicle[] }
  | { type: "event"; name: "init"; payload: PlayerInit }
  | { type: "event"; name: "classSpawn"; payload: ClassSpawn }
  /**
   * Class-selection reply (RPC 128 verbatim + the requested class id — see
   * SampSession.onClassInfo); fires for every response in both modes.
   */
  | { type: "event"; name: "classInfo"; payload: ClassInfo }
  | { type: "event"; name: "localSeating"; payload: LocalSeating | null }
  /**
   * Dialog lifecycle (RPC 61 show/replace, close on ID -1 or our own response):
   * the dialog while one is open, null whenever it closes.
   */
  | { type: "event"; name: "dialog"; payload: ShowDialog | null }
  /** The running money total (RPC 18/20 changes; seeded 0 after PlayerInit). */
  | { type: "event"; name: "money"; payload: number }
  /** A server-applied effect arrived (RPC 14 health / 66 armour / 22 weapon / the M5-10 set). */
  | { type: "event"; name: "playerEffect"; payload: PlayerEffect }
  /** M5-10: RPC 73 GameText, verbatim. */
  | { type: "event"; name: "gameText"; payload: GameTextEvent }
  /** M5-10: RPC 16 PlayerPlaySound, verbatim. */
  | { type: "event"; name: "sound"; payload: SoundEvent }
  /** M5-10: script camera (RPC 157/158/162/82/81). */
  | { type: "event"; name: "camera"; payload: CameraEvent }
  /** M5-10: RPC 55 SendDeathMessage (kill feed), verbatim. */
  | { type: "event"; name: "deathMessage"; payload: DeathMessageEvent }
  /** M5-10: RPC 59 SetPlayerChatBubble, verbatim. */
  | { type: "event"; name: "chatBubble"; payload: ChatBubbleEvent }
  /** M5-10: RPC 86 ApplyAnimation / 87 ClearAnimations. */
  | { type: "event"; name: "animation"; payload: AnimationEvent }
  /** M5-10: RPC 41 PlayAudioStream / 42 StopAudioStream. */
  | { type: "event"; name: "audioStream"; payload: AudioStreamEvent }
  /** M5-10: spectate lifecycle (RPC 124 toggle / 126 player / 127 vehicle). */
  | { type: "event"; name: "spectate"; payload: SpectateEvent }
  /** M5-10: script vehicle state (RPC 147/159/160/91/24/123/106/136/65/57/96 SetColour/SetPaintjob/AddComponent), verbatim; the `vehicles` snapshot re-posts too. */
  | { type: "event"; name: "vehicleEvent"; payload: VehicleEvent }
  /** M5-10: script actors (RPC 171-178), verbatim. */
  | { type: "event"; name: "actor"; payload: ActorEvent }
  /** Coalesced SetActorPos/SetActorFacingAngle (last write per actor per window); samp-client expands it into the same per-actor `actor` events. */
  | { type: "event"; name: "actorBatch"; payload: ActorBatch }
  /** Teardown finished after a `disconnect` — the main thread may terminate the worker. */
  | { type: "done" }
  /**
   * Reply to a `syncLoopState` request: the session's throttle-immune sync
   * loop diagnostic (the hidden-page gate's instrumentation; zeroed while no
   * session exists).
   */
  | { type: "event"; name: "syncLoopState"; payload: SyncLoopState }
  /**
   * Worker→main delivery probe (backpressure instrumentation): dated at post
   * time; samp-client turns the arrival into a delivery-lag sample instead of
   * an event-bus fan-out.
   */
  | { type: "probe"; sentUtc: number };

/**
 * Structural guard for data arriving on worker.onmessage (postMessage data is
 * `unknown`; never trust it blindly).
 */
export function isMainToWorkerMessage(value: unknown): value is MainToWorkerMessage {
  if (typeof value !== "object" || value === null) return false;
  const inputRevision = (value as { inputRevision?: unknown }).inputRevision;
  if (inputRevision !== undefined && (!Number.isSafeInteger(inputRevision) || (inputRevision as number) < 0)) return false;
  const type = (value as { type?: unknown }).type;
  switch (type) {
    case "inputAvailability":
      return typeof (value as { available?: unknown }).available === "boolean" && Number.isSafeInteger(inputRevision) && (inputRevision as number) >= 0;
    case "connect":
      return (
        typeof (value as { url?: unknown }).url === "string" &&
        typeof (value as { host?: unknown }).host === "string" &&
        typeof (value as { port?: unknown }).port === "number" &&
        typeof (value as { name?: unknown }).name === "string" &&
        ((value as { acceptedHitAttribution?: unknown }).acceptedHitAttribution === undefined ||
          typeof (value as { acceptedHitAttribution?: unknown }).acceptedHitAttribution === "boolean") &&
        ((value as { connectionType?: unknown }).connectionType === undefined ||
          (value as { connectionType?: unknown }).connectionType === "websocket" ||
          (value as { connectionType?: unknown }).connectionType === "webrtc") &&
        ((value as { connectionType?: unknown }).connectionType !== "webrtc" ||
          (typeof (value as { transportPort?: DatagramPort }).transportPort?.postMessage === "function" &&
            typeof (value as { transportPort?: DatagramPort }).transportPort?.close === "function"))
      );
    case "vehicleState":
    case "unoccupiedState":
    case "trailerState":
      return hasValidVehicleGeneration((value as { state?: unknown }).state);
    case "clearDeathAttribution":
    case "localState":
    case "aimSync":
    case "bulletSync":
    case "chat":
      return true;
    case "passengerState": {
      const state = (value as { state?: unknown }).state;
      return (
        state === null ||
        (typeof state === "object" &&
          state !== null &&
          typeof (state as { vehicleId?: unknown }).vehicleId === "number" &&
          typeof (state as { seat?: unknown }).seat === "number" &&
          typeof (state as { position?: unknown }).position === "object" &&
          hasValidVehicleGeneration(state))
      );
    }
    case "vehiclePartDamage": {
      const m = value as { vehicleId?: unknown; streamGeneration?: unknown; part?: unknown; state?: unknown; revision?: unknown };
      return Number.isSafeInteger(m.vehicleId) && Number.isSafeInteger(m.streamGeneration) && typeof m.part === "string" && Number.isInteger(m.state) && Number.isSafeInteger(m.revision);
    }
    case "vehicleDeath":
      return typeof (value as { vehicleId?: unknown }).vehicleId === "number";
    case "dialogResponse":
      return (
        typeof (value as { response?: unknown }).response === "number" &&
        typeof (value as { listItem?: unknown }).listItem === "number" &&
        typeof (value as { text?: unknown }).text === "string"
      );
    case "textdrawClick":
      return (
        typeof (value as { playerTextDraw?: unknown }).playerTextDraw === "boolean" &&
        Number.isSafeInteger((value as { textDrawId?: unknown }).textDrawId)
      );
    case "textdrawCancel":
      return true;
    case "menuSelect":
      return (
        Number.isSafeInteger((value as { row?: unknown }).row) &&
        Number.isSafeInteger((value as { menuId?: unknown }).menuId)
      );
    case "menuExit":
      return Number.isSafeInteger((value as { menuId?: unknown }).menuId);
    case "pickUp":
      return typeof (value as { pickupId?: unknown }).pickupId === "number";
    case "reportDamage": {
      const report = (value as { report?: unknown }).report;
      return (
        typeof report === "object" &&
        report !== null &&
        typeof (report as { playerId?: unknown }).playerId === "number" &&
        typeof (report as { damage?: unknown }).damage === "number"
      );
    }
    case "enterVehicle":
      return (
        typeof (value as { vehicleId?: unknown }).vehicleId === "number" &&
        typeof (value as { passenger?: unknown }).passenger === "boolean"
      );
    case "exitVehicle":
      return typeof (value as { vehicleId?: unknown }).vehicleId === "number";
    case "setWeaponSlots": {
      const update = (value as { update?: unknown }).update;
      return (
        typeof update === "object" &&
        update !== null &&
        typeof (update as { targetPlayer?: unknown }).targetPlayer === "number" &&
        typeof (update as { targetActor?: unknown }).targetActor === "number" &&
        Array.isArray((update as { slots?: unknown }).slots)
      );
    }
    case "requestClass":
      return typeof (value as { id?: unknown }).id === "number";
    case "requestSpawn":
    case "clearPlacement":
    case "syncLoopState":
    case "disconnect":
      return true;
    default:
      return false;
  }
}

/** Optional local-only generation must never silently bypass lifetime checks as malformed metadata. */
function hasValidVehicleGeneration(state: unknown): boolean {
  if (state === null) return true;
  if (typeof state !== "object") return false;
  const generation = (state as { streamGeneration?: unknown }).streamGeneration;
  return generation === undefined || (typeof generation === "number" && Number.isSafeInteger(generation) && generation > 0);
}
