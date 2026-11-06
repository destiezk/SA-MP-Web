import type { TextEncoding } from '@samp-web/client/cp1251.js';
import type {
  PlayerShowTextLabel,
  SetCheckpoint,
  SetPlayerMapIcon,
  SetRaceCheckpoint,
  ShowDialog,
} from '@samp-web/netcode/index.js';
import type { Transport } from '@samp-web/raknet/transport.js';

import { RakNetWire } from '@samp-web/client/raknet-wire.js';
import {
  type ActorEvent,
  type AnimationEvent,
  type AudioStreamEvent,
  type BoardEntry,
  type CameraEvent,
  type ChatBubbleEvent,
  type ChatMessage,
  type CheckpointEvent,
  type ClassInfo,
  type DamageReport,
  type DeathDrop,
  type DeathMessageEvent,
  type GameTextEvent,
  type GangZoneEvent,
  type LocalAimState,
  type LocalBulletShot,
  type LocalPassengerState,
  type LocalPlayerState,
  type LocalSeating,
  type LocalTrailerState,
  type LocalUnoccupiedVehicleState,
  type LocalVehicleState,
  type MapIconEvent,
  type MenuEvent,
  type PlayerEffect,
  type RemoteUpdate,
  type RemoteVehicle,
  SampSession,
  type SoundEvent,
  type SpectateEvent,
  type TextdrawClick,
  type TextdrawEvent,
  type TextdrawSelectEvent,
  type TextLabelEvent,
  type TrackedActor,
  type TrackedCamera,
  type TrackedGangZone,
  type TrackedMenu,
  type TrackedPlayerMarker,
  type TrackedSpectate,
  type TrackedTextdrawSelect,
  type VehicleEvent,
  type WeaponSlotsUpdate,
  type WorldEvent,
  type WorldStateEvent,
} from '@samp-web/client/samp-session.js';
import { bridgeTransportUrl, createSignalRoom } from '@samp-web/raknet/bridge-url.js';
import { RakNetClient } from '@samp-web/raknet/client.js';
import { WebSocketTransport } from '@samp-web/raknet/websocket-transport.js';
import { SampWorkerClient } from '@samp-web/worker/samp-client.js';
import type { DeliveryLag } from '@samp-web/worker/delivery-lag.js';
import { classifyClose, isRetryableClose } from '@samp-web/worker/close-classification.js';
import type { SyncLoopState } from '@samp-web/client/samp-session.js';

import { textLossNotice, type TextLossSource } from './text-loss-notice';

/** Default local bridge (scripts/mp-bridge.ts) relaying to the game server over UDP. */
export const DEFAULT_BRIDGE_URL = 'ws://127.0.0.1:8765';

/** Connection lifecycle for the UI status line. */
export type MpConnectionState = 'closed' | 'connecting' | 'online';

export interface MpConnectOptions {
  /** Bridge websocket base URL (default {@link DEFAULT_BRIDGE_URL}); `?target=` is appended. */
  bridgeUrl?: string;
  /**
   * Manual class selection (default false = auto class 0 + auto spawn — see
   * SampSessionConfig.classSelection): with true, the player cycles classes
   * ({@link requestClass}) and spawns explicitly ({@link requestSpawn}).
   */
  classSelection?: boolean;
  /** Datagram path to the bridge (default WebSocket); both modes keep session timers in the worker. */
  connectionType?: 'webrtc' | 'websocket';
  host: string;
  name: string;
  port: number;
  /** Wire text encoding for session strings (default 'auto'; see samp-web cp1251.ts). */
  textEncoding?: TextEncoding;
  /** Injectable transport (tests pass a mock or UDP); overrides the bridge URL. */
  transport?: Transport;
}

/** Polled status snapshot for the connect UI. */
export interface MpStatus {
  connection: MpConnectionState;
  /** Last error / close reason, if any. */
  detail: string;
  /** Connected players known to the session (everyone visible in the pool). */
  players: number;
  /** Raw SAMP session state ('' while offline) — init/classSelection/spawned/... */
  session: string;
}

/** The slice of `Window` the page-teardown hook needs (tests pass a fake). */
export interface PageHideTarget {
  addEventListener(type: 'pagehide', listener: (event: Event) => void): void;
  removeEventListener(type: 'pagehide', listener: (event: Event) => void): void;
}

/**
 * Owns the samp-web stack for one multiplayer session: RakNet client over an
 * injectable transport + the SAMP session machine. The game layer pushes the
 * local player state each frame (`setLocalState`) and consumes remote updates
 * and chat via `onRemoteUpdate` / `onChat`. UI polls {@link status}.
 */
export class MpConnection {
  /** The SAMP session (null until the RakNet handshake completed). */
  session: null | SampSession = null;
  private inputAvailable = true;
  private sessionActive = false;
  private readonly sessionEndCbs = new Set<() => void>();
  private readonly chatCbs = new Set<(message: ChatMessage) => void>();
  private detachListeners: (() => void) | null = null;
  private detail = '';
  private raknet: null | RakNetClient = null;
  private readonly remoteUpdateCbs = new Set<(update: RemoteUpdate) => void>();
  private readonly worldEventCbs = new Set<(event: WorldEvent) => void>();
  private readonly worldStateCbs = new Set<(state: WorldStateEvent) => void>();
  private readonly textdrawCbs = new Set<(event: TextdrawEvent) => void>();
  private readonly textdrawSelectCbs = new Set<(event: TextdrawSelectEvent) => void>();
  private readonly menuCbs = new Set<(event: MenuEvent) => void>();
  private readonly playersCbs = new Set<(players: BoardEntry[]) => void>();
  private readonly dialogCbs = new Set<(dialog: null | ShowDialog) => void>();
  private readonly moneyCbs = new Set<(total: number) => void>();
  private readonly playerEffectCbs = new Set<(effect: PlayerEffect) => void>();
  private readonly classInfoCbs = new Set<(info: ClassInfo) => void>();
  private readonly textLabelCbs = new Set<(event: TextLabelEvent) => void>();
  private readonly gangZoneCbs = new Set<(event: GangZoneEvent) => void>();
  private readonly checkpointCbs = new Set<(event: CheckpointEvent) => void>();
  private readonly mapIconCbs = new Set<(event: MapIconEvent) => void>();
  private readonly gameTextCbs = new Set<(event: GameTextEvent) => void>();
  private readonly soundCbs = new Set<(event: SoundEvent) => void>();
  private readonly cameraCbs = new Set<(event: CameraEvent) => void>();
  private readonly deathMessageCbs = new Set<(event: DeathMessageEvent) => void>();
  private readonly chatBubbleCbs = new Set<(event: ChatBubbleEvent) => void>();
  private readonly animationCbs = new Set<(event: AnimationEvent) => void>();
  private readonly audioStreamCbs = new Set<(event: AudioStreamEvent) => void>();
  private readonly spectateCbs = new Set<(event: SpectateEvent) => void>();
  private readonly vehicleEventCbs = new Set<(event: VehicleEvent) => void>();
  private readonly actorCbs = new Set<(event: ActorEvent) => void>();

  private state: MpConnectionState = 'closed';

  /** The object {@link status} last returned (identity is stable until a field changes). */
  private shownStatus: MpStatus | null = null;

  /**
   * Browser worker host for the network stack (null on the direct path — Node
   * and tests). Created on the first worker connect and reused afterwards.
   */
  private worker: null | SampWorkerClient = null;

  /** Live lifecycle state — the worker path reads the facade's status snapshot. */
  private get connectionState(): MpConnectionState {
    return this.worker?.status().connection ?? this.state;
  }

  /** Bumped by every disconnect; async continuations from older generations are no-ops. */
  private generation = 0;

  /** Bounded auto-reconnect for transport drops (tunable in tests; 0 attempts disables). */
  autoReconnect = { baseMs: 2_000, maxAttempts: 3 };
  private lastConnectOptions: MpConnectOptions | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** The previous close was a retryable transport drop — a following "bad name" denial is our own zombie slot, not a squatter. */
  private lastTransportDrop = false;

  /** The text encoding of the current/last connect (what typed text is encoded with). */
  private textEncoding: TextEncoding = 'auto';

  /** Ordered session teardown, independent of status polling or render frames. */
  onSessionEnd(cb: () => void): () => void {
    this.sessionEndCbs.add(cb);

    return (): void => {
      this.sessionEndCbs.delete(cb);
    };
  }

  private endSession(): void {
    if (!this.sessionActive) return;
    this.sessionActive = false;
    for (const cb of this.sessionEndCbs) cb();
  }

  /**
   * Bounded auto-reconnect for TRANSPORT-level drops (RakNet silence, WebRTC
   * drops, bridge loss): the previous connection's options are re-run after an
   * exponential backoff. Never retries RPC 130 denials — EXCEPT the measured
   * zombie-name race (gate 2026-10-29): a "bad name or name in use" denial
   * right after OUR OWN transport-drop retry means the server still holds the
   * dead slot; it releases within its own timeout, so the schedule continues
   * (still capped). Graceful kicks, our own disconnects and unknown reasons
   * never retry. Reaching 'spawned' resets the budget (the worker onStatus
   * hook), so the cap is per drop-sequence, not per page lifetime.
   */
  private scheduleAutoReconnect(): void {
    const options = this.lastConnectOptions;
    if (options === null || this.reconnectAttempts >= this.autoReconnect.maxAttempts) return;
    const worker = this.worker;
    const kind = classifyClose({
      detail: worker?.status().detail ?? this.detail,
      denied: worker?.deniedReasonOf() ?? undefined,
    });
    const zombieDenial = kind === 'denied' && this.lastTransportDrop && this.reconnectAttempts > 0;
    if (!isRetryableClose(kind) && !zombieDenial) return;
    // A zombie denial keeps the chain alive (consecutive denials are the same
    // parked slot releasing); a spawned reset or a manual disconnect ends it.
    this.lastTransportDrop = isRetryableClose(kind) || zombieDenial;
    this.reconnectAttempts += 1;
    const delay = this.autoReconnect.baseMs * 2 ** (this.reconnectAttempts - 1);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      // A newer manual action (connect/disconnect) supersedes the policy.
      if (this.connectionState !== 'closed') return;
      void this.connect(options);
    }, delay);
  }

  /** Send a chat line (RPC 101). */
  chat(message: string): void {
    this.announceTextLoss(message, 'chat');
    if (this.worker !== null) {
      this.worker.chat(message);

      return;
    }
    this.session?.chat(message);
  }

  /**
   * Answer the dialog the server currently has open for us (RPC 62 — the dialog
   * ID is derived from the open dialog server-side bookkeeping). `response`: 1 =
   * first/left button (Enter), 0 = second/right (Escape); `listItem`: the
   * selected row for LIST/TABLIST styles, else -1; `text`: the input text
   * (INPUT/PASSWORD) or the selected row's text (LIST/TABLIST). No-op while no
   * dialog is open.
   */
  respondDialog(response: number, listItem: number, text: string): void {
    if (listItem < 0) {
      // List answers return the selected row's own bytes (SampSession.listRowWireText): nothing was typed, nothing is lost.
      this.announceTextLoss(text, 'dialog');
    }
    if (this.worker !== null) {
      this.worker.respondDialog(response, listItem, text);

      return;
    }
    this.session?.respondDialog(response, listItem, text);
  }

  /**
   * One aim sync packet (203) — the caller paces this at the session's WeaponRate while the
   * player aims (the worker facade is per-call too; the session gates on `spawned`).
   */
  sendAimSync(state: LocalAimState): void {
    if (this.worker !== null) {
      this.worker.sendAimSync(state);

      return;
    }
    this.session?.sendAimSync(state);
  }

  /** One bullet sync packet (206) per fired round; hitType 1 requires the target's SA-MP player id. */
  sendBulletSync(shot: LocalBulletShot): void {
    if (this.worker !== null) {
      this.worker.sendBulletSync(shot);

      return;
    }
    this.session?.sendBulletSync(shot);
  }

  /**
   * Report walking onto a server pickup (RPC 131 OnPlayerPickUpPickup). The id
   * MUST be the client-mapped one the session's `pickupCreate` world events
   * carry (open.mp maps it back through `fromClientID`; pool ids are dropped).
   */
  sendPickUp(pickupId: number): void {
    if (this.worker !== null) {
      this.worker.sendPickUp(pickupId);

      return;
    }
    this.session?.sendPickUp(pickupId);
  }

  /** Clear stale hit attribution without reporting damage before an unattributed death. */
  clearDeathAttribution(): void {
    if (this.worker !== null) {
      this.worker.clearDeathAttribution();
      return;
    }
    this.session?.clearDeathAttribution();
  }

  /**
   * Report damage taken/given (RPC 115 OnPlayerGiveTakeDamage — M5-10): the
   * server fires OnPlayerTakeDamage / OnPlayerGiveDamage for the gamemode (kill
   * stats, damage informers). See SampSession.reportDamage for the gates.
   */
  reportDamage(report: DamageReport): void {
    if (this.worker !== null) {
      this.worker.reportDamage(report);

      return;
    }
    this.session?.reportDamage(report);
  }

  reportVehiclePartDamage(vehicleId: number, streamGeneration: number, part: string, state: number, revision: number): void {
    if (this.worker !== null) {
      this.worker.reportVehiclePartDamage(vehicleId, streamGeneration, part, state, revision);
      return;
    }
    this.session?.reportVehiclePartDamage(vehicleId, streamGeneration, part, state, revision);
  }

  /** Announce the START of entering a server vehicle (RPC 26 → OnPlayerEnterVehicle + EnterVehicle broadcast). */
  sendEnterVehicle(vehicleId: number, passenger: boolean): void {
    if (this.worker !== null) {
      this.worker.sendEnterVehicle(vehicleId, passenger);

      return;
    }
    this.session?.sendEnterVehicle(vehicleId, passenger);
  }

  /** Announce the START of leaving a server vehicle (RPC 154 → OnPlayerExitVehicle + ExitVehicle broadcast). */
  sendExitVehicle(vehicleId: number): void {
    if (this.worker !== null) {
      this.worker.sendExitVehicle(vehicleId);

      return;
    }
    this.session?.sendExitVehicle(vehicleId);
  }

  /**
   * Request class `id` — the class-selection panel's ◀ ▶ cycle (the session
   * gates it pre-spawn exactly like the server does; see
   * SampSession.requestClass).
   */
  requestClass(id: number): void {
    if (this.worker !== null) {
      this.worker.requestClass(id);

      return;
    }
    this.session?.requestClass(id);
  }

  /**
   * Spawn on the selected class — the panel's SHIFT/ENTER (RPC 129 via
   * SampSession.requestSpawn; only meaningful while a class is selected).
   */
  requestSpawn(): void {
    if (this.worker !== null) {
      this.worker.requestSpawn();

      return;
    }
    this.session?.requestSpawn();
  }

  /** The driven vehicle's state while the local player drives (null = on foot). */
  setVehicleState(state: LocalVehicleState | null): void {
    if (this.worker !== null) {
      this.worker.setVehicleState(state);

      return;
    }
    this.session?.setVehicleState(state);
  }

  /**
   * A driverless streamed car we simulate — packet 209 accompanies on-foot sync
   * while it moves (the ex-driver takeover handoff; see
   * SampSession.setUnoccupiedVehicleState). Null stops the stream.
   */
  setUnoccupiedVehicleState(state: LocalUnoccupiedVehicleState | null): void {
    if (this.worker !== null) {
      this.worker.setUnoccupiedVehicleState(state);

      return;
    }
    this.session?.setUnoccupiedVehicleState(state);
  }

  /** The linked trailer's state while we drive the cab (packet 210 rides with the 200). */
  setTrailerState(state: LocalTrailerState | null): void {
    if (this.worker !== null) {
      this.worker.setTrailerState(state);

      return;
    }
    this.session?.setTrailerState(state);
  }

  /**
   * Drop a stale server placement override (RPC 12/13 position + RPC 19
   * rotation) — the debug-teleport seam: a client-authoritative relocation
   * must not keep forcing the outgoing foot sync to the old scripted spot.
   * See SampSession.clearServerPlacement.
   */
  clearServerPlacement(): void {
    if (this.worker !== null) {
      this.worker.clearServerPlacement();

      return;
    }
    this.session?.clearServerPlacement();
  }

  /** Server vehicles currently streamed in (RPC 164/165 pool). */
  vehiclesOf(): ReadonlyMap<number, RemoteVehicle> {
    if (this.worker !== null) {
      return this.worker.vehiclesOf();
    }

    return this.session?.vehicles ?? new Map<number, RemoteVehicle>();
  }

  /**
   * The scoreboard rows (remote pool + ourselves, last-known score/ping from
   * RPC 155); empty while offline. Poll-style snapshot — pair with
   * {@link onPlayers} for change pushes.
   */
  playersOf(): BoardEntry[] {
    if (this.worker !== null) {
      return [...this.worker.players()];
    }

    return this.session?.playerBoard() ?? [];
  }

  /** Server-owned fighting style for this player lifetime; no attack/animation behavior. */
  fightingStyleOf(playerId: number): null | number {
    if (this.worker !== null) return this.worker.fightingStyleOf(playerId);

    return this.session?.fightingStyleOf(playerId) ?? null;
  }

  /** PlayerInit global nametag permission; RPC80 can only further hide individual tags. */
  nameTagsEnabled(): boolean {
    if (this.worker !== null) return this.worker.init()?.ShowNameTags ?? true;

    return this.session?.init?.ShowNameTags ?? true;
  }

  /**
   * PlayerInit nametag draw radius (RPC 139 `SetNameTagDrawDistance`; vanilla default 70) —
   * the client-side distance cull samples this (samp-web/docs/NATIVE_EVIDENCE.md#nametag-native-2026-10-29 R1).
   */
  nameTagDrawDistance(): number {
    if (this.worker !== null) return this.worker.init()?.SetNameTagDrawDistance ?? 70;

    return this.session?.init?.SetNameTagDrawDistance ?? 70;
  }

  /** PlayerInit line-of-sight rule (RPC 139 `DisableNameTagLOS` inverted; vanilla = LOS on, R2). */
  nameTagLosEnabled(): boolean {
    if (this.worker !== null) return this.worker.init()?.DisableNameTagLOS !== true;

    return this.session?.init?.DisableNameTagLOS !== true;
  }

  /**
   * The worker session's throttle-immune sync loop diagnostic (worker path;
   * the direct path has no loop wrapper and resolves with a stopped snapshot).
   */
  syncLoopState(): Promise<SyncLoopState> {
    if (this.worker !== null) return this.worker.syncLoopState();

    return Promise.resolve({ running: false, ticks: 0, lastTickAtMs: null, lastSendAtMs: null, serverHealthOverride: null, pushedHealth: undefined, localCacheHealth: undefined });
  }

  /**
   * Worker→main delivery lag (recent history from the worker's heartbeat
   * probes) — the backpressure instrumentation surface; zeroed history (null
   * last/max) before the first probe or on the direct path.
   */
  deliveryLag(): DeliveryLag {
    if (this.worker !== null) return this.worker.deliveryLag();

    return { lastMs: null, maxMs: null, samples: 0 };
  }

  /** Our SA-MP player id (null before the RPC 139 welcome burst lands). */
  localPlayerId(): null | number {
    if (this.worker !== null) {
      return this.worker.init()?.PlayerID ?? null;
    }

    return this.session?.init?.PlayerID ?? null;
  }

  /** Server-forced local seating (RPC 70/71); null while on foot. */
  localSeatingOf(): LocalSeating | null {
    if (this.worker !== null) {
      return this.worker.localSeatingOf();
    }

    return this.session?.localSeating ?? null;
  }

  /** The dialog the server currently has open for us (RPC 61; null while none). */
  currentDialog(): null | ShowDialog {
    if (this.worker !== null) {
      return this.worker.currentDialog();
    }

    return this.session?.currentDialog() ?? null;
  }

  /**
   * The running money total (raw — may go negative; the view clamps at 0 like
   * the vanilla HUD). Starts 0 and changes only via RPC 18 GivePlayerMoney
   * (adds, negative works) / RPC 20 ResetPlayerMoney (zeroes); 0 while offline.
   */
  moneyOf(): number {
    if (this.worker !== null) {
      return this.worker.moneyOf();
    }

    return this.session?.money() ?? 0;
  }

  /**
   * Money changed: fires with the new total on every RPC 18/20 change and once
   * with the starting 0 after the welcome burst (the seed — see
   * SampSession.onMoney). Works before/after connect on both the worker and
   * direct paths. Returns an unsubscriber.
   */
  onMoney(cb: (total: number) => void): () => void {
    this.moneyCbs.add(cb);
    this.attachListeners();

    return () => {
      this.moneyCbs.delete(cb);
    };
  }

  /**
   * A server-applied effect arrived (RPC 14 SetPlayerHealth / 66
   * SetPlayerArmour / 22 GivePlayerWeapon — pickup rewards, scripted vitals).
   * Fires with the decoded value on both the worker and direct paths; works
   * before/after connect (dispatch is live). Returns an unsubscriber.
   */
  onPlayerEffect(cb: (effect: PlayerEffect) => void): () => void {
    this.playerEffectCbs.add(cb);
    this.attachListeners();

    return () => {
      this.playerEffectCbs.delete(cb);
    };
  }

  /**
   * SetDeathDropAmount from the RPC 139 welcome burst: how much money a corpse
   * drops on death (0 = none). Tracked for the upcoming corpse-drop mechanic;
   * 0 while offline.
   */
  deathDropAmount(): number {
    if (this.worker !== null) {
      return this.worker.deathDropAmount();
    }

    return this.session?.deathDropAmount() ?? 0;
  }

  /**
   * The class-selection spawn point (RPC 128 response; static per class). The
   * respawn flow re-uses it as the local spawn position — the server sends no
   * position on respawn (the vanilla client re-uses its class spawn too).
   */
  classSpawnOf(): null | { model: number; position: { x: number; y: number; z: number }; zAngle: number } {
    if (this.worker !== null) {
      return this.worker.classSpawn();
    }

    return this.session?.classSpawn ?? null;
  }

  /**
   * The last class-selection reply (RPC 128 decoded verbatim + the requested
   * class id — see SampSession.currentClassInfo): skin/team/spawn/weapons of
   * the class the panel is showing. Null until the first response lands (the
   * session's own class-0 request after PlayerInit seeds it).
   */
  classInfoOf(): ClassInfo | null {
    if (this.worker !== null) {
      return this.worker.classInfoOf();
    }

    return this.session?.currentClassInfo() ?? null;
  }

  /**
   * Class-selection replies (every RPC 128 + the requested class id — see
   * SampSession.onClassInfo): fires on both paths in both modes; works
   * before/after connect (dispatch is live). Returns an unsubscriber.
   */
  onClassInfo(cb: (info: ClassInfo) => void): () => void {
    this.classInfoCbs.add(cb);
    this.attachListeners();

    return () => {
      this.classInfoCbs.delete(cb);
    };
  }

  /**
   * Whether the manual class-selection screen is active right now (mode on +
   * session in classSelection): the panel's visibility bit. Flips false the
   * moment the spawn completes — a server-forced spawn changes the session
   * state and hides the panel (status-driven). Always false in auto mode.
   */
  isSelectingClass(): boolean {
    if (this.worker !== null) {
      return this.worker.isSelectingClass();
    }

    return this.session?.isSelectingClass() ?? false;
  }

  /**
   * The server's class count (PlayerInit.SetSpawnInfoCount — open.mp fills it
   * straight from the classes component's pool, core_impl.hpp playerInit; 0
   * before the welcome burst lands). The panel's ◀ ▶ wrap bound; a server with
   * no classes at all falls back to the vanilla 320-slot pool cycle.
   */
  classCount(): number {
    if (this.worker !== null) {
      return this.worker.init()?.SetSpawnInfoCount ?? 0;
    }

    return this.session?.init?.SetSpawnInfoCount ?? 0;
  }

  /**
   * Text labels currently shown to us (RPC 36; keyed by the RAW wire id — the
   * session splits the global/per-player namespaces through it). Empty while
   * offline. Pair with {@link onTextLabel} for lifecycle pushes.
   */
  textLabelsOf(): ReadonlyMap<number, PlayerShowTextLabel> {
    if (this.worker !== null) {
      return this.worker.textLabelsOf();
    }

    return this.session?.textLabelsOf() ?? new Map<number, PlayerShowTextLabel>();
  }

  /**
   * Text-label lifecycle (RPC 36 show / 58 hide — see SampSession.onTextLabel):
   * decoded payloads pushed verbatim on both paths. Returns an unsubscriber.
   */
  onTextLabel(cb: (event: TextLabelEvent) => void): () => void {
    this.textLabelCbs.add(cb);
    this.attachListeners();

    return () => {
      this.textLabelCbs.delete(cb);
    };
  }

  /** Gang zones currently shown to us (RPC 108 + flash state; empty while offline). */
  gangZonesOf(): ReadonlyMap<number, TrackedGangZone> {
    if (this.worker !== null) {
      return this.worker.gangZonesOf();
    }

    return this.session?.gangZonesOf() ?? new Map<number, TrackedGangZone>();
  }

  /**
   * PlayerInit.ShowPlayerMarkers (null before the welcome burst): the server's marker
   * mode, 0 off / 1 global / 2 streamed (Pawn PLAYER_MARKERS_MODE_*). Read by the radar.
   */
  playerMarkerMode(): null | number {
    if (this.worker !== null) {
      return this.worker.init()?.ShowPlayerMarkers ?? null;
    }

    return this.session?.init?.ShowPlayerMarkers ?? null;
  }

  /**
   * Packet 208 global player markers (id -> integer world position; see
   * SampSession.playerMarkersOf). Empty offline and unless the server's mode is global.
   */
  playerMarkersOf(): ReadonlyMap<number, TrackedPlayerMarker> {
    if (this.worker !== null) {
      return this.worker.playerMarkersOf();
    }

    return this.session?.playerMarkersOf() ?? new Map<number, TrackedPlayerMarker>();
  }

  /** PlayerInit.ServerName (empty before the welcome burst / offline) — the scoreboard header. */
  serverName(): string {
    if (this.worker !== null) {
      return this.worker.init()?.ServerName ?? '';
    }

    return this.session?.init?.ServerName ?? '';
  }

  /**
   * Gang-zone lifecycle (RPC 108 show / 120 hide / 121 flash / 85 stop-flash —
   * see SampSession.onGangZone): fires on both paths. Returns an unsubscriber.
   */
  onGangZone(cb: (event: GangZoneEvent) => void): () => void {
    this.gangZoneCbs.add(cb);
    this.attachListeners();

    return () => {
      this.gangZoneCbs.delete(cb);
    };
  }

  /** The checkpoint the server set for us (RPC 107; `size` is the RADIUS; null when disabled). */
  checkpointOf(): null | SetCheckpoint {
    if (this.worker !== null) {
      return this.worker.checkpoint();
    }

    return this.session?.checkpoint() ?? null;
  }

  /** The race checkpoint (RPC 38; null when disabled). */
  raceCheckpointOf(): null | SetRaceCheckpoint {
    if (this.worker !== null) {
      return this.worker.raceCheckpoint();
    }

    return this.session?.raceCheckpoint() ?? null;
  }

  /**
   * Checkpoint lifecycle (RPC 107/37/38/39 — see SampSession.onCheckpoint).
   * Entry detection is SERVER-side (open.mp polls our synced position against
   * the radius), so nothing else is needed for OnPlayerEnterCheckpoint to
   * fire. Returns an unsubscriber.
   */
  onCheckpoint(cb: (event: CheckpointEvent) => void): () => void {
    this.checkpointCbs.add(cb);
    this.attachListeners();

    return () => {
      this.checkpointCbs.delete(cb);
    };
  }

  /**
   * Map icons currently set for us (RPC 56, keyed by IconID). Rendering is
   * deferred until a radar exists (O3) — tracked + exposed typed only.
   */
  mapIconsOf(): ReadonlyMap<number, SetPlayerMapIcon> {
    if (this.worker !== null) {
      return this.worker.mapIconsOf();
    }

    return this.session?.mapIconsOf() ?? new Map<number, SetPlayerMapIcon>();
  }

  /**
   * Map-icon lifecycle (RPC 56 set / 144 remove — see SampSession.onMapIcon).
   * Returns an unsubscriber.
   */
  onMapIcon(cb: (event: MapIconEvent) => void): () => void {
    this.mapIconCbs.add(cb);
    this.attachListeners();

    return () => {
      this.mapIconCbs.delete(cb);
    };
  }

  /** M5-10 script UI/camera/audio buses (see session-events.ts); each returns an unsubscriber. */
  onGameText(cb: (event: GameTextEvent) => void): () => void {
    return this.subscribe(this.gameTextCbs, cb);
  }

  onSound(cb: (event: SoundEvent) => void): () => void {
    return this.subscribe(this.soundCbs, cb);
  }

  onCamera(cb: (event: CameraEvent) => void): () => void {
    return this.subscribe(this.cameraCbs, cb);
  }

  /** The tracked script camera (null fields = behind the player). */
  cameraOf(): TrackedCamera {
    if (this.worker !== null) {
      return this.worker.cameraOf();
    }

    return (
      this.session?.cameraOf() ?? {
        attachedObject: null,
        interpolateLookAt: null,
        interpolatePosition: null,
        lookAt: null,
        position: null,
      }
    );
  }

  onDeathMessage(cb: (event: DeathMessageEvent) => void): () => void {
    return this.subscribe(this.deathMessageCbs, cb);
  }

  onChatBubble(cb: (event: ChatBubbleEvent) => void): () => void {
    return this.subscribe(this.chatBubbleCbs, cb);
  }

  onAnimation(cb: (event: AnimationEvent) => void): () => void {
    return this.subscribe(this.animationCbs, cb);
  }

  onAudioStream(cb: (event: AudioStreamEvent) => void): () => void {
    return this.subscribe(this.audioStreamCbs, cb);
  }

  onSpectate(cb: (event: SpectateEvent) => void): () => void {
    return this.subscribe(this.spectateCbs, cb);
  }

  /** The tracked spectate state (packet 212 replaces foot sync while enabled). */
  spectatingOf(): TrackedSpectate {
    if (this.worker !== null) {
      return this.worker.spectatingOf();
    }

    return this.session?.spectatingOf() ?? { enabled: false, target: null };
  }

  /** RPC 30 TogglePlayerClock (true until a server hides it). */
  clockShownOf(): boolean {
    if (this.worker !== null) {
      return this.worker.clockShownOf();
    }

    return this.session?.clockShown() ?? true;
  }

  /**
   * Passenger sync (packet 211 — M5-10 S2): while the server seats us as a passenger the host
   * pushes this per frame and the session streams 211 INSTEAD of foot sync (a 207 would flip
   * the server state to OnFoot and un-seat us). Null on exit.
   */
  setPassengerState(state: LocalPassengerState | null): void {
    if (this.worker !== null) {
      this.worker.setPassengerState(state);

      return;
    }
    this.session?.setPassengerState(state);
  }

  /** RPC 136 VehicleDeath (client→server): the driver reports the wreck — OnVehicleDeath needs it. */
  reportVehicleDeath(vehicleId: number): void {
    if (this.worker !== null) {
      this.worker.reportVehicleDeath(vehicleId);

      return;
    }
    this.session?.reportVehicleDeath(vehicleId);
  }

  /** Script-driven vehicle state (RPC 147/159/160/91/24/123/106/136/65/57 — see session-events.ts). */
  onVehicleEvent(cb: (event: VehicleEvent) => void): () => void {
    return this.subscribe(this.vehicleEventCbs, cb);
  }

  /** Script actors (RPC 171-178). */
  onActor(cb: (event: ActorEvent) => void): () => void {
    return this.subscribe(this.actorCbs, cb);
  }

  /** Actors currently shown to us (RPC 171 records, patched by 175/176/178/173). */
  actorsOf(): ReadonlyMap<number, TrackedActor> {
    if (this.worker !== null) {
      return this.worker.actorsOf();
    }

    return this.session?.actorsOf() ?? new Map<number, TrackedActor>();
  }

  /** The RPC 130 denial reason of the last connect ("version mismatch", "bad name or name in use", …; null when none). */
  deniedReasonOf(): null | string {
    if (this.worker !== null) {
      return this.worker.deniedReasonOf();
    }

    return this.session?.deniedReasonName() ?? null;
  }

  /** Our weapon slots for packet 204 (sent on change, ≤ 1 Hz — see SampSession.setWeaponSlots). */
  setWeaponSlots(update: WeaponSlotsUpdate): void {
    if (this.worker !== null) {
      this.worker.setWeaponSlots(update);

      return;
    }
    this.session?.setWeaponSlots(update);
  }

  /** Register in a live subscriber set (both paths fan out through it) and attach the direct path. */
  private subscribe<T>(set: Set<(value: T) => void>, cb: (value: T) => void): () => void {
    set.add(cb);
    this.attachListeners();

    return (): void => {
      set.delete(cb);
    };
  }

  /**
   * Client-local corpse money drops on the ground (the vanilla death-drop
   * mechanic — see SampSession.deathDropsOf): poll per frame like pickups;
   * claiming reports through {@link onMoney} (packet 205).
   */
  deathDropsOf(): ReadonlyMap<number, DeathDrop> {
    if (this.worker !== null) {
      return this.worker.deathDropsOf();
    }

    return this.session?.deathDropsOf() ?? new Map<number, DeathDrop>();
  }

  /**
   * The session encodes typed text and turns characters its code page lacks into "?". Say so in the chat log,
   * so the user sees it (a local line, nothing is sent for it). Offline there is nothing to warn about.
   */
  private announceTextLoss(text: string, source: TextLossSource): void {
    if (this.worker === null && this.session === null) {
      return;
    }
    const notice = textLossNotice(text, this.textEncoding, source);
    if (notice !== null) {
      for (const cb of this.chatCbs) cb(notice);
    }
  }

  /** Validate bridge mode before creating resources; injected transports keep their own setup. */
  private prepareConnect(options: MpConnectOptions): boolean {
    if (options.transport !== undefined) {
      this.worker?.dispose();
      this.worker = null;

      return true;
    }
    try {
      bridgeTransportUrl(options.bridgeUrl ?? DEFAULT_BRIDGE_URL, 'websocket', `${options.host}:${options.port}`);
    } catch (error) {
      this.worker?.dispose();
      this.worker = null;
      this.state = 'closed';
      this.detail = error instanceof Error ? error.message : String(error);

      return false;
    }
    if (options.connectionType === 'webrtc' && typeof Worker === 'undefined') {
      this.state = 'closed';
      this.detail = 'WebRTC multiplayer requires a dedicated Worker';

      return false;
    }

    return true;
  }

  private async openBridgeTransport(options: MpConnectOptions, stale: () => boolean): Promise<null | Transport> {
    const ws = new WebSocketTransport(
      bridgeTransportUrl(options.bridgeUrl ?? DEFAULT_BRIDGE_URL, 'websocket', `${options.host}:${options.port}`),
    );
    try {
      await ws.opened;

      return ws;
    } catch (error) {
      ws.close();
      if (!stale()) {
        this.state = 'closed';
        this.detail = `bridge unreachable (${error instanceof Error ? error.message : String(error)})`;
        this.endSession();
      }

      return null;
    }
  }

  async connect(options: MpConnectOptions): Promise<void> {
    if (this.connectionState !== 'closed') {
      return;
    }
    this.textEncoding = options.textEncoding ?? 'auto';
    this.lastConnectOptions = options;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    // Generation token: every async continuation and close callback from a
    // superseded connection is a no-op (the reconnect "closed by user" race —
    // a dropped connection's deferred teardown poisons the next attempt).
    const generation = ++this.generation;
    const stale = (): boolean => generation !== this.generation;
    this.state = 'connecting';
    this.sessionActive = true;
    this.detail = '';
    if (!this.prepareConnect(options)) {
      this.endSession();
      return;
    }
    if (options.transport === undefined && typeof Worker !== 'undefined') {
      // Browser: host the whole stack in a dedicated worker — background-tab
      // timer throttling (down to ~1/min after 5 min hidden) would otherwise
      // stall the keepalive/reliability/sync loops until the server drops the
      // silent peer. The worker carries its own generation guard.
      try {
        this.connectViaWorker(options);
      } catch (error) {
        this.worker?.dispose();
        this.worker = null;
        this.state = 'closed';
        this.detail = error instanceof Error ? error.message : String(error);
        this.endSession();
      }

      return;
    }
    const transport = options.transport ?? (await this.openBridgeTransport(options, stale));
    if (transport === null) {
      return;
    }
    const raknet = new RakNetClient(transport);
    if (stale()) {
      raknet.close();

      return;
    }
    this.raknet = raknet; // visible to disconnect() while the handshake is still running
    raknet.onClose((reason) => {
      if (stale()) {
        return; // a newer connection owns the state now
      }
      this.detail = reason;
      if (this.state === 'online') {
        // Server dropped us mid-game: tear the session down so the next
        // connect starts from a clean slate.
        this.detachListeners?.();
        this.detachListeners = null;
        this.session?.stop();
        this.session = null;
        this.raknet = null;
        this.state = 'closed';
        this.endSession();
      }
    });
    try {
      // The connect token seeds the SAMP challenge (token ^ 4057).
      const info = await raknet.connect(options.host, options.port);
      if (stale()) {
        raknet.close();

        return;
      }
      const session = new SampSession(new RakNetWire(raknet), {
        acceptedHitAttribution: true,
        classSelection: options.classSelection,
        name: options.name,
        textEncoding: options.textEncoding,
        token: info.token,
      });
      session.setInputAvailable(this.inputAvailable);
      this.session = session;
      this.state = 'online';
      this.attachListeners();
      session.start();
    } catch (error) {
      raknet.close(); // no-op when the failure WAS the teardown
      if (stale()) {
        return;
      }
      this.session = null;
      this.raknet = null;
      this.state = 'closed';
      this.detail = error instanceof Error ? error.message : String(error);
      this.endSession();
    }
  }

  disconnect(): void {
    this.generation++; // invalidate every in-flight continuation and callback
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempts = 0; // a user disconnect resets the auto-reconnect budget
    this.lastTransportDrop = false;
    this.detachListeners?.();
    this.detachListeners = null;
    this.session?.stop();
    this.session = null;
    this.raknet?.close();
    this.raknet = null;
    this.worker?.disconnect(); // kept for reuse; the worker host resets per connect
    this.state = 'closed';
    this.detail = 'disconnected';
    this.endSession();
  }

  /**
   * Page teardown (`pagehide`): free the server slot with the SAME graceful bye the Disconnect
   * button sends. A tab that dies sends no RakNet disconnect on its own — the bridge just closes
   * the UDP socket — so the server would keep the old slot for its player_timeout and a quick
   * reload with the same nickname could be denied "bad name or name in use". The chain is
   * synchronous up to the worker `postMessage`; the worker then writes the bye datagram to its
   * WebSocket within the same task (RakNetClient.close flushes immediately).
   */
  releaseOnPageHide(): void {
    if (this.connectionState === 'closed' && this.reconnectTimer === null) {
      return;
    }
    this.disconnect();
  }

  /** Worker-client factory seam (tests override; the browser always wants the real client). */
  protected createWorkerClient(): SampWorkerClient {
    return new SampWorkerClient();
  }

  /** Start a connection through the worker facade (browser path — see {@link connect}). */
  private connectViaWorker(options: MpConnectOptions): void {
    let worker = this.worker;
    if (worker === null) {
      worker = this.createWorkerClient();
      worker.onClose(() => {
        this.endSession();
        this.scheduleAutoReconnect();
      });
      // A session that reaches spawned resets the auto-reconnect budget (the
      // attempts cap is per drop-sequence, not per page lifetime).
      worker.onStatus((status) => {
        if (status.session === 'spawned') {
          this.reconnectAttempts = 0;
          this.lastTransportDrop = false;
        }
      });
      // Fan out to the live subscriber sets, so registrations before AND after
      // the first connect all receive events (the direct path re-attaches per
      // connect instead; both see the same Sets).
      worker.onChat((message) => {
        for (const cb of this.chatCbs) cb(message);
      });
      worker.onRemoteUpdate((update) => {
        for (const cb of this.remoteUpdateCbs) cb(update);
      });
      worker.onWorldEvent((event) => {
        for (const cb of this.worldEventCbs) cb(event);
      });
      worker.onWorldState((state) => {
        for (const cb of this.worldStateCbs) cb(state);
      });
      worker.onTextdraw((event) => {
        for (const cb of this.textdrawCbs) cb(event);
      });
      worker.onTextdrawSelect((event) => {
        for (const cb of this.textdrawSelectCbs) cb(event);
      });
      worker.onMenu((event) => {
        for (const cb of this.menuCbs) cb(event);
      });
      worker.onPlayers((players) => {
        for (const cb of this.playersCbs) cb([...players]);
      });
      worker.onDialog((dialog) => {
        for (const cb of this.dialogCbs) cb(dialog);
      });
      worker.onMoney((total) => {
        for (const cb of this.moneyCbs) cb(total);
      });
      worker.onPlayerEffect((effect) => {
        for (const cb of this.playerEffectCbs) cb(effect);
      });
      worker.onClassInfo((info) => {
        for (const cb of this.classInfoCbs) cb(info);
      });
      worker.onTextLabel((event) => {
        for (const cb of this.textLabelCbs) cb(event);
      });
      worker.onGangZone((event) => {
        for (const cb of this.gangZoneCbs) cb(event);
      });
      worker.onCheckpoint((event) => {
        for (const cb of this.checkpointCbs) cb(event);
      });
      worker.onMapIcon((event) => {
        for (const cb of this.mapIconCbs) cb(event);
      });
      worker.onGameText((event) => {
        for (const cb of this.gameTextCbs) cb(event);
      });
      worker.onSound((event) => {
        for (const cb of this.soundCbs) cb(event);
      });
      worker.onCamera((event) => {
        for (const cb of this.cameraCbs) cb(event);
      });
      worker.onDeathMessage((event) => {
        for (const cb of this.deathMessageCbs) cb(event);
      });
      worker.onChatBubble((event) => {
        for (const cb of this.chatBubbleCbs) cb(event);
      });
      worker.onAnimation((event) => {
        for (const cb of this.animationCbs) cb(event);
      });
      worker.onAudioStream((event) => {
        for (const cb of this.audioStreamCbs) cb(event);
      });
      worker.onSpectate((event) => {
        for (const cb of this.spectateCbs) cb(event);
      });
      worker.onVehicleEvent((event) => {
        for (const cb of this.vehicleEventCbs) cb(event);
      });
      worker.onActor((event) => {
        for (const cb of this.actorCbs) cb(event);
      });
      this.worker = worker;
    }
    worker.setInputAvailable(this.inputAvailable);
    worker.connect({
      acceptedHitAttribution: true,
      classSelection: options.classSelection,
      connectionType: options.connectionType,
      host: options.host,
      name: options.name,
      port: options.port,
      textEncoding: options.textEncoding,
      url: bridgeTransportUrl(
        options.bridgeUrl ?? DEFAULT_BRIDGE_URL,
        options.connectionType ?? 'websocket',
        options.connectionType === 'webrtc' ? createSignalRoom() : `${options.host}:${options.port}`,
      ),
    });
  }

  /** Chat lines (server messages + other players); see SampSession.onChat. Returns an unsubscriber. */
  onChat(cb: (message: ChatMessage) => void): () => void {
    this.chatCbs.add(cb);
    this.attachListeners();

    return () => {
      this.chatCbs.delete(cb);
    };
  }

  /** Remote-player movement; see SampSession.onRemoteUpdate. Returns an unsubscriber. */
  onRemoteUpdate(cb: (update: RemoteUpdate) => void): () => void {
    this.remoteUpdateCbs.add(cb);
    this.attachListeners();

    return () => {
      this.remoteUpdateCbs.delete(cb);
    };
  }

  /** Script-created world state (objects/pickups RPCs). Returns an unsubscriber. */
  onWorldEvent(cb: (event: WorldEvent) => void): () => void {
    this.worldEventCbs.add(cb);
    this.attachListeners();

    return () => {
      this.worldEventCbs.delete(cb);
    };
  }

  /**
   * Server-owned environment changed (weather / world time / interior /
   * gravity / a server teleport — see SampSession.onWorldState): fires with
   * the applied value on both the worker and direct paths; the RPC 139
   * welcome burst seeds weather/worldTime/gravity. Returns an unsubscriber.
   */
  onWorldState(cb: (state: WorldStateEvent) => void): () => void {
    this.worldStateCbs.add(cb);
    this.attachListeners();

    return () => {
      this.worldStateCbs.delete(cb);
    };
  }

  /** The server's weather as the raw SA weather id (0-45; 0 while offline). */
  weather(): number {
    if (this.worker !== null) {
      return this.worker.weatherOf();
    }

    return this.session?.weather() ?? 0;
  }

  /** The server's world time as minutes since midnight (0 while offline). */
  worldTime(): number {
    if (this.worker !== null) {
      return this.worker.worldTimeOf();
    }

    return this.session?.worldTime() ?? 0;
  }

  /** The interior the server says we are in (0 = outside world; 0 while offline). */
  interior(): number {
    if (this.worker !== null) {
      return this.worker.interiorOf();
    }

    return this.session?.interior() ?? 0;
  }

  /**
   * Script-shown HUD textdraws (RPC 134 show / 135 hide / 105 setString — see
   * SampSession.onTextdraw): decoded payloads pushed verbatim. Works
   * before/after connect on both the worker and direct paths. Returns an
   * unsubscriber.
   */
  onTextdraw(cb: (event: TextdrawEvent) => void): () => void {
    this.textdrawCbs.add(cb);
    this.attachListeners();

    return () => {
      this.textdrawCbs.delete(cb);
    };
  }

  /**
   * Textdraw selection mode (RPC 83 begin with the hover colour / end — see
   * SampSession.onTextdrawSelect). Also fires when our own cancel ends it.
   * Returns an unsubscriber.
   */
  onTextdrawSelect(cb: (event: TextdrawSelectEvent) => void): () => void {
    this.textdrawSelectCbs.add(cb);
    this.attachListeners();

    return () => {
      this.textdrawSelectCbs.delete(cb);
    };
  }

  /** The active textdraw selection (hover colour), or null while not selecting. */
  textdrawSelectOf(): null | TrackedTextdrawSelect {
    if (this.worker !== null) {
      return this.worker.textdrawSelectOf();
    }

    return this.session?.textdrawSelectOf() ?? null;
  }

  /** Click a selectable textdraw (client RPC 83); the session sends only while selecting a shown, selectable one. */
  clickTextdraw(click: TextdrawClick): void {
    if (this.worker !== null) {
      this.worker.clickTextdraw(click);

      return;
    }
    this.session?.clickTextdraw(click);
  }

  /** ESC out of textdraw selection (client RPC 83 with INVALID_TEXTDRAW). */
  cancelTextdrawSelect(): void {
    if (this.worker !== null) {
      this.worker.cancelTextdrawSelect();

      return;
    }
    this.session?.cancelTextdrawSelect();
  }

  /**
   * Server menu lifecycle (RPC 76/77/78: `show` with the full menu, `hide` on a server hide,
   * our own select / exit or a connection reset — see SampSession.onMenu). Returns an unsubscriber.
   */
  onMenu(cb: (event: MenuEvent) => void): () => void {
    this.menuCbs.add(cb);
    this.attachListeners();

    return () => {
      this.menuCbs.delete(cb);
    };
  }

  /** The menu the server is showing us (RPC 77), or null. */
  menuOf(): null | TrackedMenu {
    if (this.worker !== null) {
      return this.worker.menuOf();
    }

    return this.session?.activeMenuOf() ?? null;
  }

  /** Select a row of menu `menuId` (client RPC 132); the session sends only for the active menu, an enabled in-range row. */
  selectMenuRow(row: number, menuId: number): void {
    if (this.worker !== null) {
      this.worker.selectMenuRow(row, menuId);

      return;
    }
    this.session?.selectMenuRow(row, menuId);
  }

  /** ESC out of menu `menuId` (client RPC 140), once per shown menu; dropped when it is no longer active. */
  exitMenu(menuId: number): void {
    if (this.worker !== null) {
      this.worker.exitMenu(menuId);

      return;
    }
    this.session?.exitMenu(menuId);
  }

  /**
   * Scoreboard rows changed (join/quit/skin/colour/score — see
   * SampSession.playerBoard); the callback receives the fresh snapshot. Works
   * before/after connect on both the worker and direct paths. Returns an
   * unsubscriber.
   */
  onPlayers(cb: (players: BoardEntry[]) => void): () => void {
    this.playersCbs.add(cb);
    this.attachListeners();

    return () => {
      this.playersCbs.delete(cb);
    };
  }

  /**
   * Dialog lifecycle (RPC 61 show/replace — see SampSession.onDialog): fires
   * with the dialog while one is open, with null whenever it closes (server
   * ID -1 hide or our own {@link respondDialog}). Works before/after connect
   * on both the worker and direct paths. Returns an unsubscriber.
   */
  onDialog(cb: (dialog: null | ShowDialog) => void): () => void {
    this.dialogCbs.add(cb);
    this.attachListeners();

    return () => {
      this.dialogCbs.delete(cb);
    };
  }

  /** Renderer lifecycle input boundary; persists while disconnected and across new sessions. */
  setInputAvailable(available: boolean): void {
    this.inputAvailable = available;
    this.worker?.setInputAvailable(available);
    this.session?.setInputAvailable(available);
  }

  /** The game loop pushes the local player pose; the session sends it at its sync rate. */
  setLocalState(state: LocalPlayerState): void {
    if (this.worker !== null) {
      this.worker.setLocalState(state);

      return;
    }
    this.session?.setLocalState(state);
  }

  /**
   * The polled status. The SAME frozen object comes back while nothing changed (the app polls this dozens of times per
   * frame and `useMpConnect` hands it to `setState` every 300 ms: a fresh object each call re-rendered the whole
   * connect/chat panel at 3.3 Hz and allocated about 56 B per call), and a new one as soon as any field differs.
   */
  status(): MpStatus {
    if (this.worker !== null) {
      const status = this.worker.status();

      return this.statusOf(status.connection, status.detail, status.players, status.session);
    }

    return this.statusOf(
      this.state,
      this.detail,
      this.session?.players.size ?? 0,
      this.session === null ? '' : this.session.state,
    );
  }

  private statusOf(connection: MpConnectionState, detail: string, players: number, session: string): MpStatus {
    const shown = this.shownStatus;
    if (
      shown !== null &&
      shown.connection === connection &&
      shown.detail === detail &&
      shown.players === players &&
      shown.session === session
    ) {
      return shown;
    }
    this.shownStatus = Object.freeze({ connection, detail, players, session });

    return this.shownStatus;
  }

  /** (Re)wire every registered subscriber onto the live session (call after (re)connect). */
  private attachListeners(): void {
    if (this.session === null) {
      return;
    }
    this.detachListeners?.();
    this.detachListeners = null;
    const session = this.session;
    const offs: (() => void)[] = [];
    for (const cb of this.remoteUpdateCbs) offs.push(this.session.onRemoteUpdate(cb));
    for (const cb of this.worldEventCbs) offs.push(this.session.onWorldEvent(cb));
    for (const cb of this.worldStateCbs) offs.push(this.session.onWorldState(cb));
    for (const cb of this.textdrawCbs) offs.push(this.session.onTextdraw(cb));
    for (const cb of this.textdrawSelectCbs) offs.push(this.session.onTextdrawSelect(cb));
    for (const cb of this.menuCbs) offs.push(session.onMenu(cb));
    for (const cb of this.chatCbs) offs.push(this.session.onChat(cb));
    for (const cb of this.dialogCbs) offs.push(this.session.onDialog(cb));
    for (const cb of this.moneyCbs) offs.push(this.session.onMoney(cb));
    for (const cb of this.playerEffectCbs) offs.push(session.onPlayerEffect(cb));
    for (const cb of this.classInfoCbs) offs.push(session.onClassInfo(cb));
    for (const cb of this.textLabelCbs) offs.push(session.onTextLabel(cb));
    for (const cb of this.gangZoneCbs) offs.push(session.onGangZone(cb));
    for (const cb of this.checkpointCbs) offs.push(session.onCheckpoint(cb));
    for (const cb of this.mapIconCbs) offs.push(session.onMapIcon(cb));
    for (const cb of this.gameTextCbs) offs.push(session.onGameText(cb));
    for (const cb of this.soundCbs) offs.push(session.onSound(cb));
    for (const cb of this.cameraCbs) offs.push(session.onCamera(cb));
    for (const cb of this.deathMessageCbs) offs.push(session.onDeathMessage(cb));
    for (const cb of this.chatBubbleCbs) offs.push(session.onChatBubble(cb));
    for (const cb of this.animationCbs) offs.push(session.onAnimation(cb));
    for (const cb of this.audioStreamCbs) offs.push(session.onAudioStream(cb));
    for (const cb of this.spectateCbs) offs.push(session.onSpectate(cb));
    for (const cb of this.vehicleEventCbs) offs.push(session.onVehicleEvent(cb));
    for (const cb of this.actorCbs) offs.push(session.onActor(cb));
    // Board snapshots, not deltas: the session fires after its pools update.
    // One subscription fanning out through the live set — unsubscribing
    // onPlayers must work without re-attaching (mirrors the worker path).
    offs.push(
      session.onBoardUpdate(() => {
        for (const cb of this.playersCbs) cb(session.playerBoard());
      }),
    );
    this.detachListeners = (): void => {
      for (const off of offs) off();
    };
  }
}

/**
 * Release the server slot when the page dies (reload, tab close, navigation). A `persisted`
 * pagehide (bfcache) keeps the session: the page may come back, and the worker's RakNet liveness
 * path already closes a stale session on its first tick after a restore. Returns the remover.
 */
export function releaseSlotOnPageHide(
  target: PageHideTarget,
  connection: Pick<MpConnection, 'releaseOnPageHide'>,
): () => void {
  const onPageHide = (event: Event): void => {
    if ((event as Event & { readonly persisted?: boolean }).persisted === true) {
      return;
    }
    connection.releaseOnPageHide();
  };
  target.addEventListener('pagehide', onPageHide);

  return (): void => {
    target.removeEventListener('pagehide', onPageHide);
  };
}
