/**
 * Main-thread facade over the network worker (samp-worker.ts).
 *
 * Mirrors the SampSession surface a consumer like OpenSA's MpConnection needs
 * — status()/connect/disconnect, state pushes (local/vehicle/aim/bullet),
 * chat, onChat/onRemoteUpdate and the players/vehicles/localSeating snapshots
 * — while the whole client stack (and its timers) stays in the worker, out of
 * the background tab's throttled event loop (see protocol.ts for the why).
 *
 * The worker is created lazily on the first connect and reused across
 * connect/disconnect cycles (the worker host is a one-connection machine that
 * resets per connect); dispose() terminates it. Tests inject a fake worker
 * (Node has no Worker).
 */

import { DEFAULT_FIGHTING_STYLE } from "../client/session-events.js";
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
  LocalSeating,
  LocalTrailerState,
  LocalUnoccupiedVehicleState,
  LocalVehicleState,
  MapIconEvent,
  PlayerEffect,
  RemotePlayer,
  RemoteUpdate,
  RemoteVehicle,
  MenuEvent,
  SoundEvent,
  SpectateEvent,
  TextdrawClick,
  TextdrawEvent,
  TextdrawSelectEvent,
  TextLabelEvent,
  TrackedActor,
  TrackedCamera,
  TrackedMenu,
  TrackedSpectate,
  TrackedTextdrawSelect,
  VehicleEvent,
  WeaponSlotsUpdate,
  WorldStateEvent,
  WorldEvent,
} from "../client/samp-session.js";
import type {
  PlayerInit,
  RemoveBuildingForPlayer,
  SetCheckpoint,
  SetPlayerAttachedObject,
  SetPlayerMapIcon,
  SetRaceCheckpoint,
  ShowDialog,
  Vector4,
} from "../netcode/index.js";
import type { PlayerMarkersEvent, TrackedGangZone, TrackedPlayerMarker, SyncLoopState } from "../client/samp-session.js";
import { MessagePortTransport, type DatagramPort } from "../raknet/message-port-transport.js";
import { connectWebRTCTransport, type ConnectWebRTCTransportOptions, type WebRTCConnection } from "../raknet/webrtc-transport.js";
import { textLabelKey } from "../client/samp-session.js";
import type { PlayerShowTextLabel } from "../netcode/index.js";
import { expandActorBatch } from "./actor-coalescer.js";
import { DeliveryLagWindow, type DeliveryLag } from "./delivery-lag.js";
import {
  type ClassSpawn,
  type WorkerConnectOptions,
  type WorkerStatus,
} from "./protocol.js";

/**
 * Structural slice of the real Worker this facade uses (postMessage /
 * terminate / message events). The browser global satisfies it; tests fake it.
 */
export interface WorkerLike {
  postMessage(message: unknown, transfer?: readonly unknown[]): void;
  terminate(): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
}

/** The browser-only global; declared (not imported) so Node never needs it. */
declare const Worker: new (url: URL, options: { type: "module" }) => WorkerLike;

/** Build the real dedicated worker. Kept verbatim — bundlers detect this
 * `new Worker(new URL(..., import.meta.url))` pattern to emit the worker chunk. */
function createDefaultWorker(): WorkerLike {
  return new Worker(new URL("./samp-worker.ts", import.meta.url), { type: "module" });
}

export interface SampWorkerClientDeps {
  /** Builds the worker (default: the real browser Worker; tests inject a fake). */
  createWorker?: () => WorkerLike;
  connectWebRTC?: (options: ConnectWebRTCTransportOptions) => Promise<WebRTCConnection>;
  createMessageChannel?: () => { port1: DatagramPort; port2: DatagramPort };
}

const EMPTY_STATUS: WorkerStatus = { connection: "closed", detail: "", session: "", players: 0 };

/** Main-thread client for one worker-hosted SA-MP connection. */
export class SampWorkerClient {
  private readonly createWorker: () => WorkerLike;
  private readonly connectWebRTC: NonNullable<SampWorkerClientDeps["connectWebRTC"]>;
  private readonly createMessageChannel: NonNullable<SampWorkerClientDeps["createMessageChannel"]>;
  private generation = 0;
  private inputAvailable = true;
  private inputRevision = 0;
  private rtcAbort: AbortController | null = null;
  private rtcConnection: WebRTCConnection | null = null;
  private rtcPort: MessagePortTransport | null = null;
  private readonly retiringWorkers = new Set<() => void>();
  private worker: WorkerLike | null = null;
  private statusValue: WorkerStatus = { ...EMPTY_STATUS };
  private readonly closeCbs = new Set<() => void>();
  private readonly statusCbs = new Set<(status: WorkerStatus) => void>();
  private readonly chatCbs = new Set<(message: ChatMessage) => void>();
  private readonly remoteUpdateCbs = new Set<(update: RemoteUpdate) => void>();
  private readonly worldEventCbs = new Set<(event: WorldEvent) => void>();
  private readonly textdrawCbs = new Set<(event: TextdrawEvent) => void>();
  private readonly textdrawSelectCbs = new Set<(event: TextdrawSelectEvent) => void>();
  private readonly menuCbs = new Set<(event: MenuEvent) => void>();
  private readonly worldStateCbs = new Set<(state: WorldStateEvent) => void>();
  private readonly playersCbs = new Set<(players: RemotePlayer[]) => void>();
  private readonly dialogCbs = new Set<(dialog: ShowDialog | null) => void>();
  private readonly moneyCbs = new Set<(total: number) => void>();
  private readonly playerEffectCbs = new Set<(effect: PlayerEffect) => void>();
  private readonly classInfoCbs = new Set<(info: ClassInfo) => void>();
  private readonly textLabelCbs = new Set<(event: TextLabelEvent) => void>();
  private readonly gangZoneCbs = new Set<(event: GangZoneEvent) => void>();
  private readonly checkpointCbs = new Set<(event: CheckpointEvent) => void>();
  private readonly mapIconCbs = new Set<(event: MapIconEvent) => void>();
  /** M5-10 buses (gameText / sound / camera / deathMessage / chatBubble / animation / audioStream / spectate). */
  private readonly gameTextCbs = new Set<(event: GameTextEvent) => void>();
  private readonly soundCbs = new Set<(event: SoundEvent) => void>();
  private readonly cameraCbs = new Set<(event: CameraEvent) => void>();
  private readonly deathMessageCbs = new Set<(event: DeathMessageEvent) => void>();
  private readonly chatBubbleCbs = new Set<(event: ChatBubbleEvent) => void>();
  private readonly animationCbs = new Set<(event: AnimationEvent) => void>();
  /** Last sync-loop diagnostic the worker reported (also the no-worker fallback). */
  private syncLoopStateValue: SyncLoopState = { running: false, ticks: 0, lastTickAtMs: null, lastSendAtMs: null, serverHealthOverride: null, pushedHealth: undefined, localCacheHealth: undefined };
  private syncLoopStateWaiters: Array<(state: SyncLoopState) => void> = [];
  /** Worker→main delivery-lag samples (heartbeat probes; reset per connect). */
  private readonly deliveryLagValue = new DeliveryLagWindow();
  private readonly audioStreamCbs = new Set<(event: AudioStreamEvent) => void>();
  private readonly spectateCbs = new Set<(event: SpectateEvent) => void>();
  private readonly vehicleEventCbs = new Set<(event: VehicleEvent) => void>();
  private readonly actorCbs = new Set<(event: ActorEvent) => void>();
  /** M5-10 tracked state mirrored like the session's cameraOf()/spectatingOf(). */
  private readonly fightingStyles = new Map<number, number>();
  private cameraValue: TrackedCamera = emptyCamera();
  private spectateValue: TrackedSpectate = { enabled: false, target: null };
  /** M5-10 (half B) mirrors: actors by id, the RPC 43 list, RPC 113 slots by `playerId:index`. */
  private actorsValue = new Map<number, TrackedActor>();
  private removedBuildingsValue: RemoveBuildingForPlayer[] = [];
  private attachedObjectsValue = new Map<string, SetPlayerAttachedObject>();
  /** Snapshots mirrored from worker events (empty while offline). */
  private playersValue: RemotePlayer[] = [];
  private vehiclesValue = new Map<number, RemoteVehicle>();
  private seatingValue: LocalSeating | null = null;
  private dialogValue: ShowDialog | null = null;
  private textdrawSelectValue: TrackedTextdrawSelect | null = null;
  private menuValue: TrackedMenu | null = null;
  /** World-marker snapshots (M5-8), keyed like the session's stores. */
  private textLabelsValue = new Map<number, PlayerShowTextLabel>();
  private gangZonesValue = new Map<number, TrackedGangZone>();
  private playerMarkersValue = new Map<number, TrackedPlayerMarker>();
  private checkpointValue: SetCheckpoint | null = null;
  private raceCheckpointValue: SetRaceCheckpoint | null = null;
  private mapIconsValue = new Map<number, SetPlayerMapIcon>();
  /** Client-local corpse money drops (worker pool poll; empty while offline). */
  private deathDropsValue = new Map<number, DeathDrop>();
  /** The last class-selection reply (RPC 128 + requested id; null until the first). */
  private classInfoValue: ClassInfo | null = null;
  /** Manual class selection requested with the last connect (see SampSessionConfig). */
  private classSelectionMode = false;
  /** The running money total (RPC 18/20; 0 while offline/before the seed). */
  private moneyValue = 0;
  /**
   * Server-owned environment mirrored from worldState events (SA defaults
   * until the PlayerInit seed arrives — see SampSession's accessors).
   */
  private worldValues = { gravity: 0.008, interior: 0, weather: 0, worldTime: 0 };
  /** M5-10 environment mirrors (RPC 48 / 17 / 30 / 111; SA-MP defaults while offline). */
  private worldExtras = { virtualWorld: 0, worldBounds: defaultWorldBounds(), clockShown: false, widescreen: false };
  private initValue: PlayerInit | null = null;
  private classSpawnValue: ClassSpawn | null = null;

  constructor(deps: SampWorkerClientDeps = {}) {
    this.createWorker = deps.createWorker ?? createDefaultWorker;
    this.connectWebRTC = deps.connectWebRTC ?? connectWebRTCTransport;
    this.createMessageChannel = deps.createMessageChannel ?? (() => new MessageChannel() as unknown as { port1: DatagramPort; port2: DatagramPort });
  }

  /** Current status snapshot (updated by worker `state` messages; connect/disconnect also set it eagerly). */
  status(): WorkerStatus {
    return this.statusValue;
  }

  /** Runs at a connection boundary, including while rendering is suspended. */
  onClose(cb: () => void): () => void {
    this.closeCbs.add(cb);
    return () => { this.closeCbs.delete(cb); };
  }

  /** Every worker status push (including the final closed state) — mirrors the internal mirror. */
  onStatus(cb: (status: WorkerStatus) => void): () => void {
    this.statusCbs.add(cb);
    return () => { this.statusCbs.delete(cb); };
  }

  private closed(status: WorkerStatus): void {
    const active = this.statusValue.connection !== "closed";
    this.statusValue = status;
    this.poolsReset();
    if (active) for (const cb of this.closeCbs) cb();
  }

  /**
   * Start a connection (async in the worker; watch status()/events for the
   * outcome). Ignored while a connection is already connecting/online: the
   * worker host is a one-connection machine that silently drops a second
   * `connect`, so the facade gates on its own status instead of wiping its
   * mirrors and reporting a phantom "connecting" (disconnect first).
   */
  connect(options: WorkerConnectOptions): void {
    if (this.statusValue.connection !== "closed") {
      return;
    }
    this.poolsReset();
    this.deliveryLagValue.reset();
    this.classSelectionMode = options.classSelection === true;
    this.statusValue = { connection: "connecting", detail: "", session: "", players: 0 };
    const generation = ++this.generation;
    ++this.inputRevision;
    if (options.connectionType === "webrtc") {
      // Retire a previous WS worker before negotiation; queued old state/done cannot
      // overwrite this attempt while no new worker has been started yet.
      this.worker?.terminate();
      this.worker = null;
      // Native RTC exists on Window, not DedicatedWorker. Only datagrams cross this port;
      // RakNet reliability/keepalive and SAMP sync timers remain inside the worker.
      const abort = new AbortController();
      this.rtcAbort = abort;
      void this.openRTC(options, generation, abort).catch((error: unknown) => this.failRTC(generation, error));
    } else {
      try { this.ensureWorker().postMessage({ type: "connect", ...options }); this.publishInputAvailability(); }
      catch (error) { this.worker?.terminate(); this.worker = null; this.closed({ ...EMPTY_STATUS, detail: String(error) }); }
    }
  }

  private async openRTC(options: WorkerConnectOptions, generation: number, abort: AbortController): Promise<void> {
    const rtc = await this.connectWebRTC({
      signalUrl: options.url,
      target: `${options.host}:${options.port}`,
      signal: abort.signal,
      onClose: (reason) => this.failRTC(generation, new Error(reason)),
    });
    if (generation !== this.generation) { rtc.close(); return; }
    this.rtcConnection = rtc;
    const channel = this.createMessageChannel();
    const port = new MessagePortTransport(channel.port1);
    this.rtcPort = port;
    port.onReceive((bytes) => rtc.transport.send(bytes));
    // Worker transport teardown precedes its final status message. Let that status
    // retain a server-denial reason instead of racing it with a generic port close.
    rtc.transport.onReceive((bytes) => port.send(bytes));
    try {
      this.ensureWorker().postMessage({ type: "connect", ...options, transportPort: channel.port2 }, [channel.port2]);
      this.publishInputAvailability();
    } catch (error) {
      channel.port2.close();
      throw error;
    }
  }

  private closeRTC(): void {
    const abort = this.rtcAbort;
    this.rtcAbort = null;
    const rtc = this.rtcConnection;
    this.rtcConnection = null;
    this.rtcPort?.close();
    this.rtcPort = null;
    abort?.abort();
    rtc?.close();
  }

  private failRTC(generation: number, error: unknown): void {
    if (generation !== this.generation) return;
    ++this.generation;
    this.closeRTC();
    this.worker?.terminate();
    this.worker = null;
    this.closed({ ...EMPTY_STATUS, detail: error instanceof Error ? error.message : String(error) });
  }

  /** Detach the old worker immediately; keep its transport briefly for the RakNet bye. */
  private retireWorker(requestDisconnect = true): void {
    const worker = this.worker!;
    const abort = this.rtcAbort;
    const rtc = this.rtcConnection;
    const port = this.rtcPort;
    this.worker = null;
    this.rtcAbort = null;
    this.rtcConnection = null;
    this.rtcPort = null;
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      this.retiringWorkers.delete(finish);
      port?.close();
      abort?.abort();
      rtc?.close();
      worker.terminate();
    };
    const timer = setTimeout(finish, 1000);
    // At most four briefly retiring connections, even under repeated manual reconnects.
    if (this.retiringWorkers.size >= 4) this.retiringWorkers.values().next().value?.();
    this.retiringWorkers.add(finish);
    port?.onClose(finish);
    worker.addEventListener("message", ({ data }) => {
      if (data && typeof data === "object" && (data as { type?: unknown }).type === "done") finish();
    });
    if (requestDisconnect) {
      try { worker.postMessage({ type: "disconnect" }); } catch { finish(); }
    }
  }

  /** Graceful disconnect; the retired worker can never publish into a later session. */
  disconnect(): void {
    ++this.generation;
    if (this.worker) {
      this.retireWorker();
    } else {
      this.closeRTC();
    }
    this.closed({ connection: "closed", detail: "disconnected", session: "", players: 0 });
  }

  /** Terminate the worker for good (page teardown). */
  dispose(): void {
    ++this.generation;
    for (const finish of this.retiringWorkers) finish();
    this.closeRTC();
    this.worker?.terminate();
    this.worker = null;
    this.closed({ connection: "closed", detail: "disposed", session: "", players: 0 });
  }

  /** Send a chat line (RPC 101). */
  chat(text: string): void {
    this.worker?.postMessage({ type: "chat", text });
  }

  /**
   * Answer the dialog the server currently has open for us (RPC 62; the worker
   * derives the dialog ID from the open dialog — see SampSession.respondDialog).
   * No-op while no dialog is open.
   */
  respondDialog(response: number, listItem: number, text: string): void {
    this.worker?.postMessage({ type: "dialogResponse", response, listItem, text });
  }

  /** Persists even before a worker/connection exists; epochs never replay old input. */
  setInputAvailable(available: boolean): void {
    if (available === this.inputAvailable) return;
    this.inputAvailable = available;
    ++this.inputRevision;
    this.publishInputAvailability();
  }

  private publishInputAvailability(): void {
    this.worker?.postMessage({ type: "inputAvailability", available: this.inputAvailable, inputRevision: this.inputRevision });
  }

  /** The game loop pushes the local player pose; the worker sends it at the sync rate. */
  setLocalState(state: LocalPlayerState): void {
    this.worker?.postMessage({ type: "localState", state, inputRevision: this.inputRevision });
  }

  /** The driven vehicle's state while the local player drives (null = on foot). */
  setVehicleState(state: LocalVehicleState | null): void {
    this.worker?.postMessage({ type: "vehicleState", state, inputRevision: this.inputRevision });
  }

  /**
   * A driverless streamed car we simulate — packet 209 replaces foot sync
   * while it moves (the ex-driver takeover handoff; see
   * SampSession.setUnoccupiedVehicleState). Null stops the stream.
   */
  setUnoccupiedVehicleState(state: LocalUnoccupiedVehicleState | null): void {
    this.worker?.postMessage({ type: "unoccupiedState", state });
  }

  /** The linked trailer's state while we drive the cab (packet 210 rides with the 200). */
  setTrailerState(state: LocalTrailerState | null): void {
    this.worker?.postMessage({ type: "trailerState", state });
  }

  /** Drop a stale server placement override (the debug-teleport seam — see SampSession.clearServerPlacement). */
  clearServerPlacement(): void {
    this.worker?.postMessage({ type: "clearPlacement" });
  }

  /**
   * M5-10: our passenger seat while we ride one — packet 211 replaces foot
   * sync for as long as this is set (a 207 would un-seat us server-side; see
   * SampSession.setPassengerState). Push it per frame while seated as a
   * passenger; null = back on foot.
   */
  setPassengerState(state: LocalPassengerState | null): void {
    this.worker?.postMessage({ type: "passengerState", state, inputRevision: this.inputRevision });
  }

  reportVehiclePartDamage(vehicleId: number, streamGeneration: number, part: string, state: number, revision: number): void {
    this.worker?.postMessage({ type: "vehiclePartDamage", vehicleId, streamGeneration, part, state, revision });
  }

  /** M5-10: report our vehicle destroyed (RPC 136 VehicleDeath; see SampSession.reportVehicleDeath). */
  reportVehicleDeath(vehicleId: number): void {
    this.worker?.postMessage({ type: "vehicleDeath", vehicleId });
  }

  /** One aim sync packet (packet 203, per-aim — not a loop). */
  sendAimSync(state: LocalAimState): void {
    this.worker?.postMessage({ type: "aimSync", state, inputRevision: this.inputRevision });
  }

  /** One bullet sync packet per shot (packet 206). */
  sendBulletSync(shot: LocalBulletShot): void {
    this.worker?.postMessage({ type: "bulletSync", shot, inputRevision: this.inputRevision });
  }

  /** Report walking onto a server pickup (RPC 131; the client-mapped RPC 95 id). */
  sendPickUp(pickupId: number): void {
    this.worker?.postMessage({ type: "pickUp", pickupId });
  }

  /** Clear attribution in the worker before publishing an unattributed local death. */
  clearDeathAttribution(): void {
    this.worker?.postMessage({ type: "clearDeathAttribution" });
  }

  /** M5-10: report damage taken/given (RPC 115 OnPlayerGiveTakeDamage; see SampSession.reportDamage). */
  reportDamage(report: DamageReport): void {
    this.worker?.postMessage({ type: "reportDamage", report });
  }

  /** M5-10: announce the start of entering a vehicle (RPC 26 OnPlayerEnterVehicle). */
  sendEnterVehicle(vehicleId: number, passenger: boolean): void {
    this.worker?.postMessage({ type: "enterVehicle", vehicleId, passenger, inputRevision: this.inputRevision });
  }

  /** M5-10: announce the start of leaving a vehicle (RPC 154 OnPlayerExitVehicle). */
  sendExitVehicle(vehicleId: number): void {
    this.worker?.postMessage({ type: "exitVehicle", vehicleId, inputRevision: this.inputRevision });
  }

  /**
   * M5-10: our weapon slots + aim target (packet 204 PlayerWeaponsUpdate; the
   * session sends only on change, at most once per second — see
   * SampSession.setWeaponSlots). Push it whenever the inventory/target changes.
   */
  setWeaponSlots(update: WeaponSlotsUpdate): void {
    this.worker?.postMessage({ type: "setWeaponSlots", update });
  }

  /**
   * Request class `id` — manual class selection's ◀ ▶ cycle (the session gates
   * it pre-spawn like the server does; see SampSession.requestClass).
   */
  requestClass(id: number): void {
    this.worker?.postMessage({ type: "requestClass", id });
  }

  /**
   * Spawn on the selected class — manual class selection's ENTER (the session
   * gates it on classSelection state; see SampSession.requestSpawn).
   */
  requestSpawn(): void {
    this.worker?.postMessage({ type: "requestSpawn" });
  }

  /**
   * The session's throttle-immune sync loop diagnostic (one request/reply round
   * trip through the worker; resolves with the last known snapshot when no
   * live worker can answer).
   */
  syncLoopState(): Promise<SyncLoopState> {
    if (!this.worker) return Promise.resolve(this.syncLoopStateValue);
    const worker = this.worker;
    return new Promise((resolve) => {
      this.syncLoopStateWaiters.push(resolve);
      worker.postMessage({ type: "syncLoopState" });
    });
  }

  /**
   * Worker→main delivery lag (recent history from the heartbeat probes): how
   * far behind the main thread was when each probe arrived. Nulls before the
   * first probe of the connection.
   */
  deliveryLag(): DeliveryLag {
    return this.deliveryLagValue.snapshot();
  }

  /** Chat lines; returns an unsubscriber (works before/after connect — dispatch is live). */
  onChat(cb: (message: ChatMessage) => void): () => void {
    this.chatCbs.add(cb);
    return () => {
      this.chatCbs.delete(cb);
    };
  }

  /** Remote-player movement; returns an unsubscriber. */
  onRemoteUpdate(cb: (update: RemoteUpdate) => void): () => void {
    this.remoteUpdateCbs.add(cb);
    return () => {
      this.remoteUpdateCbs.delete(cb);
    };
  }

  /** Script-created world state (objects/pickups RPCs), relayed from the session. */
  onWorldEvent(cb: (event: WorldEvent) => void): () => void {
    this.worldEventCbs.add(cb);
    return () => {
      this.worldEventCbs.delete(cb);
    };
  }

  /**
   * Script-shown HUD textdraws (RPC 134 show / 135 hide / 105 setString — see
   * SampSession.onTextdraw), relayed from the session. Returns an unsubscriber.
   */
  onTextdraw(cb: (event: TextdrawEvent) => void): () => void {
    this.textdrawCbs.add(cb);
    return () => {
      this.textdrawCbs.delete(cb);
    };
  }

  /**
   * Textdraw selection mode (RPC 83 begin/end — see SampSession.onTextdrawSelect),
   * relayed from the session. Returns an unsubscriber.
   */
  onTextdrawSelect(cb: (event: TextdrawSelectEvent) => void): () => void {
    this.textdrawSelectCbs.add(cb);
    return () => {
      this.textdrawSelectCbs.delete(cb);
    };
  }

  /** The active textdraw selection (mirrored from worker events; null while not selecting / offline). */
  textdrawSelectOf(): TrackedTextdrawSelect | null {
    return this.textdrawSelectValue;
  }

  /** Click a selectable textdraw (the worker's session sends RPC 83 only while selecting a shown, selectable one). */
  clickTextdraw(click: TextdrawClick): void {
    this.worker?.postMessage({ type: "textdrawClick", playerTextDraw: click.playerTextDraw, textDrawId: click.textDrawId });
  }

  /** ESC out of selection mode (the worker's session sends INVALID_TEXTDRAW and answers with an `end` event). */
  cancelTextdrawSelect(): void {
    this.worker?.postMessage({ type: "textdrawCancel" });
  }

  /** Server menu lifecycle (RPC 76/77/78 + our own select / exit — see SampSession.onMenu). Returns an unsubscriber. */
  onMenu(cb: (event: MenuEvent) => void): () => void {
    this.menuCbs.add(cb);
    return () => {
      this.menuCbs.delete(cb);
    };
  }

  /** The open server menu (mirrored from worker events; null while none / offline). */
  menuOf(): TrackedMenu | null {
    return this.menuValue;
  }

  /** Select a row of the open menu (the worker's session sends RPC 132 only for an enabled, in-range row). */
  selectMenuRow(row: number, menuId: number): void {
    this.worker?.postMessage({ type: "menuSelect", row, menuId });
  }

  /** ESC out of the open menu (the worker's session sends RPC 140 once and answers with a `hide` event). */
  exitMenu(menuId: number): void {
    this.worker?.postMessage({ type: "menuExit", menuId });
  }

  /**
   * Server-owned environment changed (weather / world time / interior /
   * gravity / a server teleport — see SampSession.onWorldState): fires with
   * the applied value on both paths; PlayerInit seeds weather/worldTime/
   * gravity. Returns an unsubscriber.
   */
  onWorldState(cb: (state: WorldStateEvent) => void): () => void {
    this.worldStateCbs.add(cb);
    return () => {
      this.worldStateCbs.delete(cb);
    };
  }

  /** The server's weather as the raw SA weather id (SA default until the seed). */
  weatherOf(): number {
    return this.worldValues.weather;
  }

  /** The server's world time as minutes since midnight (0 until the seed). */
  worldTimeOf(): number {
    return this.worldValues.worldTime;
  }

  /** The interior the server says we are in (0 = outside world). */
  interiorOf(): number {
    return this.worldValues.interior;
  }

  /** The server's gravity (SA default 0.008 until the seed). */
  gravityOf(): number {
    return this.worldValues.gravity;
  }

  /**
   * Scoreboard rows (pool + ourselves, score/ping included); fires on
   * join/quit/skin/colour/score changes. Returns an unsubscriber.
   */
  onPlayers(cb: (players: RemotePlayer[]) => void): () => void {
    this.playersCbs.add(cb);
    return () => {
      this.playersCbs.delete(cb);
    };
  }

  /** Player pool snapshot (join/quit/skin/colour changes arrive as one event). */
  players(): readonly RemotePlayer[] {
    return this.playersValue;
  }

  /**
   * Dialog lifecycle (RPC 61 show/replace, close on ID -1 or our own
   * {@link respondDialog}): fires with the dialog while one is open, with null
   * whenever it closes. Works before/after connect — dispatch is live. Returns
   * an unsubscriber.
   */
  onDialog(cb: (dialog: ShowDialog | null) => void): () => void {
    this.dialogCbs.add(cb);
    return () => {
      this.dialogCbs.delete(cb);
    };
  }

  /** The dialog the server currently has open for us (null while none). */
  currentDialog(): ShowDialog | null {
    return this.dialogValue;
  }

  /**
   * Money changed (RPC 18 adds / RPC 20 zeroes — see SampSession.onMoney):
   * fires with the new total on every change and once with the starting 0
   * after PlayerInit. Works before/after connect — dispatch is live. Returns
   * an unsubscriber.
   */
  onMoney(cb: (total: number) => void): () => void {
    this.moneyCbs.add(cb);
    return () => {
      this.moneyCbs.delete(cb);
    };
  }

  /** The running money total (raw; 0 while offline — see SampSession.money). */
  moneyOf(): number {
    return this.moneyValue;
  }

  /** Last received style for a current player lifetime; state only, never a melee task. */
  fightingStyleOf(playerId: number): number | null {
    return this.fightingStyles.get(playerId) ?? null;
  }

  /**
   * A server-applied effect arrived (RPC 14 health / 66 armour / 22 weapon —
   * pickup rewards, scripted vitals): fires with the decoded value. Works
   * before/after connect — dispatch is live. Returns an unsubscriber.
   */
  onPlayerEffect(cb: (effect: PlayerEffect) => void): () => void {
    this.playerEffectCbs.add(cb);
    return () => {
      this.playerEffectCbs.delete(cb);
    };
  }

  /** SetDeathDropAmount from the welcome burst (0 before PlayerInit lands). */
  deathDropAmount(): number {
    return this.initValue?.SetDeathDropAmount ?? 0;
  }

  /**
   * Text-label lifecycle (RPC 36/58 — see SampSession.onTextLabel): fires with
   * the decoded event on both paths in both modes; dispatch is live. Returns an
   * unsubscriber.
   */
  onTextLabel(cb: (event: TextLabelEvent) => void): () => void {
    this.textLabelCbs.add(cb);
    return () => {
      this.textLabelCbs.delete(cb);
    };
  }

  /** Text labels currently shown to us (keyed by the RAW wire id; empty while offline). */
  textLabelsOf(): ReadonlyMap<number, PlayerShowTextLabel> {
    return this.textLabelsValue;
  }

  /**
   * Gang-zone lifecycle (RPC 108/120/121/85 — see SampSession.onGangZone);
   * dispatch is live. Returns an unsubscriber.
   */
  onGangZone(cb: (event: GangZoneEvent) => void): () => void {
    this.gangZoneCbs.add(cb);
    return () => {
      this.gangZoneCbs.delete(cb);
    };
  }

  /** Gang zones currently shown to us (with the flash state; empty while offline). */
  gangZonesOf(): ReadonlyMap<number, TrackedGangZone> {
    return this.gangZonesValue;
  }

  /**
   * Global player markers (packet 208 — see SampSession.playerMarkersOf): the
   * players the server marks for us with their integer world position. Empty
   * while offline and whenever the server's marker mode is not Global.
   */
  playerMarkersOf(): ReadonlyMap<number, TrackedPlayerMarker> {
    return this.playerMarkersValue;
  }

  /**
   * Checkpoint lifecycle (RPC 107/37/38/39 — see SampSession.onCheckpoint);
   * dispatch is live. Returns an unsubscriber.
   */
  onCheckpoint(cb: (event: CheckpointEvent) => void): () => void {
    this.checkpointCbs.add(cb);
    return () => {
      this.checkpointCbs.delete(cb);
    };
  }

  /** The checkpoint the server set for us (null when disabled). */
  checkpoint(): SetCheckpoint | null {
    return this.checkpointValue;
  }

  /** The race checkpoint (null when disabled). */
  raceCheckpoint(): SetRaceCheckpoint | null {
    return this.raceCheckpointValue;
  }

  /**
   * Map-icon lifecycle (RPC 56/144 — see SampSession.onMapIcon; radar deferred);
   * dispatch is live. Returns an unsubscriber.
   */
  onMapIcon(cb: (event: MapIconEvent) => void): () => void {
    this.mapIconCbs.add(cb);
    return () => {
      this.mapIconCbs.delete(cb);
    };
  }

  /** Map icons currently set for us (keyed by IconID; empty while offline). */
  mapIconsOf(): ReadonlyMap<number, SetPlayerMapIcon> {
    return this.mapIconsValue;
  }

  /** M5-10: RPC 73 GameText (see SampSession.onGameText); dispatch is live. Returns an unsubscriber. */
  onGameText(cb: (event: GameTextEvent) => void): () => void {
    this.gameTextCbs.add(cb);
    return () => {
      this.gameTextCbs.delete(cb);
    };
  }

  /** M5-10: RPC 16 PlayerPlaySound (see SampSession.onSound); dispatch is live. Returns an unsubscriber. */
  onSound(cb: (event: SoundEvent) => void): () => void {
    this.soundCbs.add(cb);
    return () => {
      this.soundCbs.delete(cb);
    };
  }

  /** M5-10: script camera (RPC 157/158/162/82/81 — see SampSession.onCamera); dispatch is live. Returns an unsubscriber. */
  onCamera(cb: (event: CameraEvent) => void): () => void {
    this.cameraCbs.add(cb);
    return () => {
      this.cameraCbs.delete(cb);
    };
  }

  /** The tracked script-camera state (every field null = behind the player; reset while offline). */
  cameraOf(): TrackedCamera {
    return this.cameraValue;
  }

  /** M5-10: RPC 55 SendDeathMessage (kill feed — see SampSession.onDeathMessage); dispatch is live. Returns an unsubscriber. */
  onDeathMessage(cb: (event: DeathMessageEvent) => void): () => void {
    this.deathMessageCbs.add(cb);
    return () => {
      this.deathMessageCbs.delete(cb);
    };
  }

  /** M5-10: RPC 59 SetPlayerChatBubble (see SampSession.onChatBubble); dispatch is live. Returns an unsubscriber. */
  onChatBubble(cb: (event: ChatBubbleEvent) => void): () => void {
    this.chatBubbleCbs.add(cb);
    return () => {
      this.chatBubbleCbs.delete(cb);
    };
  }

  /** M5-10: RPC 86 ApplyAnimation / 87 ClearAnimations (see SampSession.onAnimation); dispatch is live. Returns an unsubscriber. */
  onAnimation(cb: (event: AnimationEvent) => void): () => void {
    this.animationCbs.add(cb);
    return () => {
      this.animationCbs.delete(cb);
    };
  }

  /** M5-10: RPC 41 PlayAudioStream / 42 StopAudioStream (see SampSession.onAudioStream); dispatch is live. Returns an unsubscriber. */
  onAudioStream(cb: (event: AudioStreamEvent) => void): () => void {
    this.audioStreamCbs.add(cb);
    return () => {
      this.audioStreamCbs.delete(cb);
    };
  }

  /**
   * M5-10: spectate lifecycle (RPC 124/126/127 — see SampSession.onSpectate;
   * the worker streams packet 212 from the pushed local state while enabled,
   * so push the CAMERA position there). Dispatch is live. Returns an unsubscriber.
   */
  onSpectate(cb: (event: SpectateEvent) => void): () => void {
    this.spectateCbs.add(cb);
    return () => {
      this.spectateCbs.delete(cb);
    };
  }

  /** The tracked spectate state (enabled + the last 126/127 target; reset while offline). */
  spectatingOf(): TrackedSpectate {
    return this.spectateValue;
  }

  /**
   * M5-10: script vehicle state (RPC 147/159/160/91/24/123/106/136/65/57 —
   * see SampSession.onVehicleEvent); the `vehiclesOf()` entry is patched by
   * the worker's next snapshot too. Dispatch is live. Returns an unsubscriber.
   */
  onVehicleEvent(cb: (event: VehicleEvent) => void): () => void {
    this.vehicleEventCbs.add(cb);
    return () => {
      this.vehicleEventCbs.delete(cb);
    };
  }

  /** M5-10: script actors (RPC 171-178 — see SampSession.onActor); dispatch is live. Returns an unsubscriber. */
  onActor(cb: (event: ActorEvent) => void): () => void {
    this.actorCbs.add(cb);
    return () => {
      this.actorCbs.delete(cb);
    };
  }

  /** M5-10: script actors currently shown (keyed by ActorID; position/angle/health/animation kept current; empty while offline). */
  actorsOf(): ReadonlyMap<number, TrackedActor> {
    return this.actorsValue;
  }

  /** M5-10: every RPC 43 RemoveBuildingForPlayer received this connection (arrival order; empty while offline). */
  removedBuildingsOf(): readonly RemoveBuildingForPlayer[] {
    return this.removedBuildingsValue;
  }

  /** M5-10: RPC 113 attached objects keyed `playerId:index` (Create=false removes; empty while offline). */
  attachedObjectsOf(): ReadonlyMap<string, SetPlayerAttachedObject> {
    return this.attachedObjectsValue;
  }

  /**
   * M5-10: the RPC 130 denial reason by name once the server refused the
   * last connect ("version mismatch", "bad name or name in use", …; see
   * `DENIAL_REASON`), null otherwise. `status().detail` carries the same as
   * `server denied: <reason>`. Cleared by the next connect.
   */
  deniedReasonOf(): string | null {
    return this.statusValue.denied ?? null;
  }

  /** M5-10: RPC 48 SetPlayerVirtualWorld (0.3.DL recipients only — 0 for us unless the server sends it). */
  virtualWorldOf(): number {
    return this.worldExtras.virtualWorld;
  }

  /** M5-10: RPC 17 SetWorldBounds as {x: xMax, y: xMin, z: yMax, w: yMin} (±20000 default). */
  worldBoundsOf(): Vector4 {
    return this.worldExtras.worldBounds;
  }

  /** M5-10: RPC 30 TogglePlayerClock — HUD clock shown. */
  clockShownOf(): boolean {
    return this.worldExtras.clockShown;
  }

  /** M5-10: RPC 111 ToggleWidescreen. */
  widescreenOf(): boolean {
    return this.worldExtras.widescreen;
  }

  /** Client-local corpse money drops on the ground (empty while offline). */
  deathDropsOf(): ReadonlyMap<number, DeathDrop> {
    return this.deathDropsValue;
  }

  /**
   * Class-selection replies (every RPC 128, decoded verbatim + the requested
   * class id — see SampSession.onClassInfo): fires on both paths in both modes;
   * works before/after connect (dispatch is live). Returns an unsubscriber.
   */
  onClassInfo(cb: (info: ClassInfo) => void): () => void {
    this.classInfoCbs.add(cb);
    return () => {
      this.classInfoCbs.delete(cb);
    };
  }

  /** The last class-selection reply (null until the first response lands). */
  classInfoOf(): ClassInfo | null {
    return this.classInfoValue;
  }

  /**
   * Whether the manual class-selection screen is active right now (mode on +
   * session state classSelection — see SampSession.isSelectingClass). The
   * status snapshots carry the session state, so this tracks the spawn live.
   */
  isSelectingClass(): boolean {
    return this.classSelectionMode && this.statusValue.session === "classSelection";
  }

  /** Server vehicles currently streamed in (RPC 164/165 pool, patched by the M5-10 script RPCs — see RemoteVehicle). */
  vehiclesOf(): ReadonlyMap<number, RemoteVehicle> {
    return this.vehiclesValue;
  }

  /** Server-forced local seating (RPC 70/71); null while on foot. */
  localSeatingOf(): LocalSeating | null {
    return this.seatingValue;
  }

  /** The RPC 139 welcome burst (null until it arrives). */
  init(): PlayerInit | null {
    return this.initValue;
  }

  /** The class-selection spawn point (null until the response arrives). */
  classSpawn(): ClassSpawn | null {
    return this.classSpawnValue;
  }

  private ensureWorker(): WorkerLike {
    if (this.worker === null) {
      const worker = this.createWorker();
      worker.addEventListener("message", (event) => { if (worker === this.worker) this.receive(event.data); });
      this.worker = worker;
    }
    return this.worker;
  }

  private poolsReset(): void {
    this.fightingStyles.clear();
    this.playersValue = [];
    this.vehiclesValue = new Map();
    this.seatingValue = null;
    this.dialogValue = null; // dropped silently — a close status event follows
    if (this.textdrawSelectValue !== null) {
      this.textdrawSelectValue = null;
      for (const cb of this.textdrawSelectCbs) cb({ type: "end" });
    }
    if (this.menuValue !== null) {
      this.menuValue = null;
      for (const cb of this.menuCbs) cb({ type: "hide" });
    }
    this.classInfoValue = null;
    this.textLabelsValue = new Map();
    this.gangZonesValue = new Map();
    this.playerMarkersValue = new Map();
    this.checkpointValue = null;
    this.raceCheckpointValue = null;
    this.mapIconsValue = new Map();
    this.deathDropsValue = new Map();
    this.moneyValue = 0;
    this.worldValues = { gravity: 0.008, interior: 0, weather: 0, worldTime: 0 };
    this.worldExtras = { virtualWorld: 0, worldBounds: defaultWorldBounds(), clockShown: false, widescreen: false };
    this.cameraValue = emptyCamera();
    this.spectateValue = { enabled: false, target: null };
    this.actorsValue = new Map();
    this.removedBuildingsValue = [];
    this.attachedObjectsValue = new Map();
    this.initValue = null;
    this.classSpawnValue = null;
  }

  /** Apply one worker->main message (payloads already validated shapes from our own worker). */
  private receive(data: unknown): void {
    if (typeof data !== "object" || data === null) return;
    const message = data as { type?: unknown };
    if (message.type === "state") {
      const state = (data as { state: WorkerStatus }).state;
      if (state.connection === "closed") {
        ++this.generation;
        if (this.rtcAbort) {
          const worker = this.worker;
          this.worker = null;
          this.closeRTC();
          worker?.terminate();
        } else if (this.worker) {
          this.retireWorker(false);
        }
        this.closed(state);
      } else {
        this.statusValue = state;
      }
      for (const cb of this.statusCbs) cb(state);
      return;
    }
    if (message.type === "probe") {
      // Backpressure instrumentation: never a subscriber fan-out.
      const sentUtc = (data as { sentUtc?: unknown }).sentUtc;
      if (typeof sentUtc === "number") this.deliveryLagValue.note(Date.now(), sentUtc);
      return;
    }
    if (message.type !== "event") return;
    const { name, payload } = data as { name: unknown; payload: unknown };
    switch (name) {
      case "chat":
        for (const cb of this.chatCbs) cb(payload as ChatMessage);
        return;
      case "remoteUpdate": {
        const update = payload as RemoteUpdate;
        if (update.type === "streamIn") this.fightingStyles.set(update.playerId, update.data.FightingStyle);
        else if (update.type === "streamOut") this.fightingStyles.delete(update.playerId);
        for (const cb of this.remoteUpdateCbs) cb(update);
        return;
      }
      case "worldEvent": {
        const event = payload as WorldEvent;
        // M5-10 mirrors: the RPC 43 list and the RPC 113 slots (Create=false removes).
        if (event.type === "removeBuilding") {
          this.removedBuildingsValue.push(event.data);
        } else if (event.type === "attachedObject") {
          const key = `${event.data.PlayerID}:${event.data.Index}`;
          if (event.data.Create) this.attachedObjectsValue.set(key, event.data);
          else this.attachedObjectsValue.delete(key);
        }
        for (const cb of this.worldEventCbs) cb(event);
        return;
      }
      case "textdraw":
        for (const cb of this.textdrawCbs) cb(payload as TextdrawEvent);
        return;
      case "playerMarkers": {
        // Mirror of SampSession.playerMarkersOf: a sync is the full picture, a remove is a PlayerQuit.
        const event = payload as PlayerMarkersEvent;
        if (event.type === "sync") {
          const next = new Map<number, TrackedPlayerMarker>();
          for (const entry of event.data.Players) {
            if (entry.streamMarker) next.set(entry.id, { x: entry.x, y: entry.y, z: entry.z });
          }
          this.playerMarkersValue = next;
        } else {
          this.playerMarkersValue.delete(event.playerId);
        }
        return;
      }
      case "textdrawSelect": {
        const event = payload as TextdrawSelectEvent;
        this.textdrawSelectValue = event.type === "begin" ? { hoverColour: event.hoverColour } : null;
        for (const cb of this.textdrawSelectCbs) cb(event);
        return;
      }
      case "menu": {
        const event = payload as MenuEvent;
        this.menuValue = event.type === "show" ? event.menu : null;
        for (const cb of this.menuCbs) cb(event);
        return;
      }
      case "worldState": {
        const state = payload as WorldStateEvent;
        // Mirror the scalar values (position overrides carry no lasting value).
        if (state.kind === "weather") this.worldValues.weather = state.weather;
        else if (state.kind === "worldTime") this.worldValues.worldTime = state.minutes;
        else if (state.kind === "interior") this.worldValues.interior = state.interior;
        else if (state.kind === "gravity") this.worldValues.gravity = state.gravity;
        else if (state.kind === "virtualWorld") this.worldExtras.virtualWorld = state.worldId;
        else if (state.kind === "worldBounds") this.worldExtras.worldBounds = { ...state.bounds };
        else if (state.kind === "clock") this.worldExtras.clockShown = state.shown;
        else if (state.kind === "widescreen") this.worldExtras.widescreen = state.enabled;
        for (const cb of this.worldStateCbs) cb(state);
        return;
      }
      case "players": {
        const players = payload as RemotePlayer[];
        this.playersValue = players;
        for (const cb of this.playersCbs) cb(players);
        return;
      }
      case "vehicles": {
        const vehicles = new Map<number, RemoteVehicle>();
        for (const vehicle of payload as RemoteVehicle[]) vehicles.set(vehicle.VehicleID, vehicle);
        this.vehiclesValue = vehicles;
        return;
      }
      case "vehicleEvent":
        for (const cb of this.vehicleEventCbs) cb(payload as VehicleEvent);
        return;
      case "actorBatch":
        for (const event of expandActorBatch(payload)) this.receive({ type: "event", name: "actor", payload: event });
        return;
      case "actor": {
        // Track like the session: 171 (re)creates, 172 removes, the rest patch the record.
        const event = payload as ActorEvent;
        if (event.type === "show") {
          this.actorsValue.set(event.data.ActorID, { ...event.data, Animation: null });
        } else if (event.type === "hide") {
          this.actorsValue.delete(event.data.ActorID);
        } else {
          const actor = this.actorsValue.get(event.data.ActorID);
          if (actor !== undefined) {
            if (event.type === "animation") actor.Animation = { ...event.data.Anim };
            else if (event.type === "clearAnimations") actor.Animation = null;
            else if (event.type === "facingAngle") actor.Angle = event.data.Angle;
            else if (event.type === "position") actor.Position = { ...event.data.Pos };
            else if (event.type === "health") actor.Health = event.data.Health;
          }
        }
        for (const cb of this.actorCbs) cb(event);
        return;
      }
      case "localSeating":
        this.seatingValue = payload as LocalSeating | null;
        return;
      case "dialog": {
        const dialog = payload as ShowDialog | null;
        this.dialogValue = dialog;
        for (const cb of this.dialogCbs) cb(dialog);
        return;
      }
      case "money": {
        const total = payload as number;
        this.moneyValue = total;
        for (const cb of this.moneyCbs) cb(total);
        return;
      }
      case "playerEffect": {
        const effect = payload as PlayerEffect;
        if (effect.kind === "fightingStyle") {
          if (effect.style === null) this.fightingStyles.delete(effect.playerId);
          else this.fightingStyles.set(effect.playerId, effect.style);
        }
        for (const cb of this.playerEffectCbs) cb(effect);
        return;
      }
      case "classInfo": {
        const info = payload as ClassInfo;
        this.classInfoValue = info;
        for (const cb of this.classInfoCbs) cb(info);
        return;
      }
      case "textLabel": {
        const event = payload as TextLabelEvent;
        if (event.type === "show") {
          this.textLabelsValue.set(textLabelKey(event.data), event.data);
        } else {
          this.textLabelsValue.delete(textLabelKey(event.data));
        }
        for (const cb of this.textLabelCbs) cb(event);
        return;
      }
      case "gangZone": {
        const event = payload as GangZoneEvent;
        if (event.type === "show") {
          this.gangZonesValue.set(event.data.ID, { ...event.data, FlashColor: null });
        } else if (event.type === "hide") {
          this.gangZonesValue.delete(event.data.ID);
        } else if (event.type === "flash") {
          const zone = this.gangZonesValue.get(event.data.ID);
          if (zone !== undefined) {
            zone.FlashColor = event.data.Col;
          }
        } else if (event.type === "stopFlash") {
          const zone = this.gangZonesValue.get(event.data.ID);
          if (zone !== undefined) {
            zone.FlashColor = null;
          }
        }
        for (const cb of this.gangZoneCbs) cb(event);
        return;
      }
      case "checkpoint": {
        const event = payload as CheckpointEvent;
        if (event.type === "set") {
          this.checkpointValue = event.data;
        } else if (event.type === "disable") {
          this.checkpointValue = null;
        } else if (event.type === "setRace") {
          this.raceCheckpointValue = event.data;
        } else {
          this.raceCheckpointValue = null;
        }
        for (const cb of this.checkpointCbs) cb(event);
        return;
      }
      case "mapIcon": {
        const event = payload as MapIconEvent;
        if (event.type === "set") {
          this.mapIconsValue.set(event.data.IconID, event.data);
        } else {
          this.mapIconsValue.delete(event.data.IconID);
        }
        for (const cb of this.mapIconCbs) cb(event);
        return;
      }
      case "deathDrops": {
        // Wholesale replace — the worker posts the whole small list on change.
        const drops = new Map<number, DeathDrop>();
        for (const drop of payload as DeathDrop[]) drops.set(drop.id, drop);
        this.deathDropsValue = drops;
        return;
      }
      case "gameText":
        for (const cb of this.gameTextCbs) cb(payload as GameTextEvent);
        return;
      case "sound":
        for (const cb of this.soundCbs) cb(payload as SoundEvent);
        return;
      case "camera": {
        // Track like the session: 162 releases everything, 82 lands per axis (PosSet).
        const event = payload as CameraEvent;
        if (event.type === "position") this.cameraValue.position = event.data;
        else if (event.type === "lookAt") this.cameraValue.lookAt = event.data;
        else if (event.type === "behindPlayer") this.cameraValue = emptyCamera();
        else if (event.type === "interpolate") {
          if (event.data.PosSet) this.cameraValue.interpolatePosition = event.data;
          else this.cameraValue.interpolateLookAt = event.data;
        } else if (event.type === "attachToObject") this.cameraValue.attachedObject = event.data.ObjectID;
        for (const cb of this.cameraCbs) cb(event);
        return;
      }
      case "deathMessage":
        for (const cb of this.deathMessageCbs) cb(payload as DeathMessageEvent);
        return;
      case "chatBubble":
        for (const cb of this.chatBubbleCbs) cb(payload as ChatBubbleEvent);
        return;
      case "syncLoopState": {
        this.syncLoopStateValue = payload as SyncLoopState;
        const waiters = this.syncLoopStateWaiters;
        this.syncLoopStateWaiters = [];
        for (const waiter of waiters) waiter(this.syncLoopStateValue);
        return;
      }
      case "animation":
        for (const cb of this.animationCbs) cb(payload as AnimationEvent);
        return;
      case "audioStream":
        for (const cb of this.audioStreamCbs) cb(payload as AudioStreamEvent);
        return;
      case "spectate": {
        const event = payload as SpectateEvent;
        if (event.type === "toggle") {
          this.spectateValue = { enabled: event.enabled, target: null };
        } else if (event.type === "player") {
          this.spectateValue = {
            enabled: true,
            target: { kind: "player", playerId: event.data.PlayerID, mode: event.data.SpecCamMode },
          };
        } else {
          this.spectateValue = {
            enabled: true,
            target: { kind: "vehicle", vehicleId: event.data.VehicleID, mode: event.data.SpecCamMode },
          };
        }
        for (const cb of this.spectateCbs) cb(event);
        return;
      }
      case "init":
        this.initValue = payload as PlayerInit;
        if (!this.fightingStyles.has(this.initValue.PlayerID))
          this.fightingStyles.set(this.initValue.PlayerID, DEFAULT_FIGHTING_STYLE);
        return;
      case "classSpawn":
        this.classSpawnValue = payload as ClassSpawn;
        return;
      default:
        return;
    }
  }
}

/** The "behind the player" script-camera state (mirror of the session's). */
function emptyCamera(): TrackedCamera {
  return { position: null, lookAt: null, interpolatePosition: null, interpolateLookAt: null, attachedObject: null };
}

/** SA-MP default world bounds {xMax, xMin, yMax, yMin}. */
function defaultWorldBounds(): Vector4 {
  return { x: 20000, y: -20000, z: 20000, w: -20000 };
}
