/**
 * SAMP-layer session state machine (transport-agnostic).
 *
 * Sits on a `SampWire` (implemented over the RakNet client by the adapter):
 * RPCs and user packets in both directions. Drives the 0.3.7-R5 client flow
 * documented in docs/CONNECT_FLOW.md:
 *
 *   RakNet connected -> PlayerConnect(25) -> PlayerInit(139) welcome burst
 *   -> PlayerRequestClass(128) -> response -> PlayerRequestSpawn(129)
 *   -> response -> PlayerSpawn(52) -> on-foot sync loop (packet 207).
 *
 * Vehicles (M3): while `setVehicleState` reports the local player driving,
 * the loop sends packet 200 at InCarRate instead (RPC 26/154 announce the
 * seat changes); RPC 164/165/70/71 keep a live `vehicles` pool + seating.
 *
 * Outgoing client->server bodies are composed here with the shared BitStream
 * (the ported codecs intentionally ship no `encode` for client-only structs —
 * see netcode Appendix B); their field order mirrors the codecs' `decode`.
 *
 * QUATERNION RULE (M5-10, settled by the live `/angle` oracle): every
 * quaternion on the SESSION API — `LocalPlayerState.rotation`, the vehicle /
 * trailer / unoccupied states pushed in, and the `Rotation` / `Quat` / basis
 * rows of every RemoteUpdate emitted out — is the STANDARD (renderer, active
 * rotation) form. The WIRE carries the GTA form = its CONJUGATE. The session
 * converts at the boundary and nowhere else: {@link toWireQuat} on every send,
 * {@link fromWireQuat} / {@link fromWireBasis} on every relayed packet. The
 * mp-sync parsers and the netcode codecs stay verbatim wire parsers.
 */
import { neutralizeCachedInput } from "../worker/cached-input-neutralization.js";
import { BitStream, colourToRGBA, type Colour } from "../netcode/bitstream.js";
import { ObjectMaterialType, type ObjectMaterialData } from "../netcode/common.js";
import {
  encodeClientCheckReply,
  handleClientCheckBody,
  type ClientCheckSkipReason,
  type ClientCheckStats,
} from "./client-check.js";
import { fromWireString, type TextEncoding, toCp1251Bytes, toWireString } from "./cp1251.js";
import { PortRateLoop, defaultLoopChannel, type PortLoopChannel } from "./port-rate-loop.js";
import {
  GLOBAL_TEXTDRAW_POOL_SIZE,
  INVALID_TEXTDRAW,
  MAX_MENU_ITEMS,
  OrderingChannel,
  PACKET,
  RPC,
  TEXT_LABEL_POOL_SIZE,
} from "../netcode/ids.js";
import type {
  AttachObjectToPlayer,
  CreateExplosion,
  PlayerInit,
  PlayerInitMenu,
  PlayerRequestClassResponse,
  PlayerStreamIn,
  RemoveBuildingForPlayer,
  SCMEvent,
  SetPlayerAttachedObject,
  SetPlayerObjectMaterial,
  SetSpawnInfo,
  ShowActorForPlayer,
  StreamInVehicle,
  Vector4,
  VehicleParams,
} from "../netcode/index.js";
import type {
  ActorEvent,
  AnimationEvent,
  AudioStreamEvent,
  CameraEvent,
  ChatBubbleEvent,
  DamageReport,
  DeathMessageEvent,
  GameTextEvent,
  MenuEvent,
  PlayerMarkersEvent,
  SoundEvent,
  SpectateEvent,
  TextdrawClick,
  TextdrawSelectEvent,
  TrackedActor,
  TrackedCamera,
  TrackedMenu,
  TrackedPlayerMarker,
  TrackedSpectate,
  TrackedTextdrawSelect,
  VehicleEvent,
  WeaponSlotsUpdate,
} from "./session-events.js";
import { DEFAULT_FIGHTING_STYLE, denialReasonName, INVALID_MENU_ID } from "./session-events.js";

export * from "./session-events.js";
import {
  ApplyActorAnimationForPlayerCodec,
  ApplyPlayerAnimationCodec,
  AttachCameraToObjectCodec,
  AttachObjectToPlayerCodec,
  AttachTrailerCodec,
  ClearActorAnimationsForPlayerCodec,
  CreateExplosionCodec,
  EnterVehicleCodec,
  ExitVehicleCodec,
  HideActorForPlayerCodec,
  LinkVehicleToInteriorCodec,
  RemoveBuildingForPlayerCodec,
  RemoveVehicleComponentCodec,
  SetActorFacingAngleForPlayerCodec,
  SetActorHealthForPlayerCodec,
  SetActorPosForPlayerCodec,
  SetPlayerAttachedObjectCodec,
  SetPlayerObjectMaterialCodec,
  SetVehicleDamageStatusCodec,
  SetVehicleHealthCodec,
  SetVehicleParamsCodec,
  SetVehiclePlateCodec,
  SetVehiclePositionCodec,
  SetVehicleVelocityCodec,
  SetVehicleZAngleCodec,
  ShowActorForPlayerCodec,
  VehicleDeathCodec,
  ClearPlayerTasksCodec,
  CreateObjectCodec,
  DestroyObjectCodec,
  DetachTrailerCodec,
  FlashGangZoneCodec,
  GivePlayerMoneyCodec,
  GivePlayerWeaponCodec,
  HideGangZoneCodec,
  InterpolateCameraCodec,
  MoveObjectCodec,
  OnPlayerDialogResponseCodec,
  OnPlayerInteriorChangeCodec,
  PlayAudioStreamForPlayerCodec,
  PlayerBeginTextDrawSelectCodec,
  PlayerChatMessageCodec,
  PlayerCreatePickupCodec,
  PlayerDeathCodec,
  PlayerDestroyPickupCodec,
  PlayerFootSyncCodec,
  PlayerHideTextDrawCodec,
  PlayerHideTextLabelCodec,
  PlayerHideMenuCodec,
  PlayerInitCodec,
  PlayerInitMenuCodec,
  PlayerJoinCodec,
  PlayerMarkersSyncCodec,
  PlayerPlaySoundCodec,
  PlayerQuitCodec,
  PlayerShowMenuCodec,
  PlayerRequestClassResponseCodec,
  PlayerRequestSpawnResponseCodec,
  PlayerShowTextDrawCodec,
  PlayerShowTextLabelCodec,
  PlayerSpectatePlayerCodec,
  PlayerSpectateVehicleCodec,
  PlayerStatsSyncCodec,
  PlayerStreamInCodec,
  PlayerTextDrawSetStringCodec,
  PutPlayerInVehicleCodec,
  RemovePlayerMapIconCodec,
  SendClientMessageCodec,
  SendDeathMessageCodec,
  SendGameTextCodec,
  SendPlayerScoresAndPingsCodec,
  SetCheckpointCodec,
  SetObjectPositionCodec,
  SetObjectRotationCodec,
  SetPlayerAmmoCodec,
  SetPlayerArmedWeaponCodec,
  SetPlayerArmourCodec,
  SetPlayerCameraLookAtCodec,
  SetPlayerCameraPositionCodec,
  SetPlayerChatBubbleCodec,
  SetPlayerColorCodec,
  SetPlayerDrunkLevelCodec,
  SetPlayerFacingAngleCodec,
  SetPlayerFightingStyleCodec,
  SetPlayerGravityCodec,
  SetPlayerHealthCodec,
  SetPlayerInteriorCodec,
  SetPlayerMapIconCodec,
  SetPlayerNameCodec,
  SetPlayerPositionCodec,
  SetPlayerPositionFindZCodec,
  SetPlayerSkillLevelCodec,
  SetPlayerSkinCodec,
  SetPlayerTeamCodec,
  SetPlayerTimeCodec,
  SetPlayerSpecialActionCodec,
  SetPlayerVelocityCodec,
  SetPlayerVirtualWorldCodec,
  SetPlayerWantedLevelCodec,
  SetPlayerWeatherCodec,
  SetPlayerWorldTimeCodec,
  SetRaceCheckpointCodec,
  SetSpawnInfoCodec,
  SetWorldBoundsCodec,
  ShowDialogCodec,
  ShowGangZoneCodec,
  ShowPlayerNameTagForPlayerCodec,
  StopFlashGangZoneCodec,
  StopObjectCodec,
  StreamInVehicleCodec,
  StreamOutVehicleCodec,
  TogglePlayerClockCodec,
  TogglePlayerControllableCodec,
  TogglePlayerSpectatingCodec,
  ToggleWidescreenCodec,
} from "../netcode/index.js";
import type {
  CreateObject,
  DestroyObject,
  FlashGangZone,
  HideGangZone,
  MoveObject,
  PlayerCreatePickup,
  PlayerDestroyPickup,
  PlayerHideTextDraw,
  PlayerHideTextLabel,
  PlayerShowTextDraw,
  PlayerShowTextLabel,
  PlayerTextDrawSetString,
  RemovePlayerMapIcon,
  SetCheckpoint,
  SetObjectPosition,
  SetObjectRotation,
  SetPlayerMapIcon,
  SetRaceCheckpoint,
  ShowDialog,
  ShowGangZone,
  StopFlashGangZone,
  StopObject,
} from "../netcode/index.js";
import type { RemoteFootSync } from "../mp-sync/incoming-foot.js";
import { parseIncomingFootSync } from "../mp-sync/incoming-foot.js";
import type { IncomingBulletSync } from "../mp-sync/incoming-bullet.js";
import { parseIncomingBulletSync } from "../mp-sync/incoming-bullet.js";
import type { RemoteVehicleSync } from "../mp-sync/incoming-vehicle.js";
import { parseIncomingVehicleSync } from "../mp-sync/incoming-vehicle.js";
import type { RemotePassengerSync } from "../mp-sync/incoming-passenger.js";
import { parseIncomingPassengerSync } from "../mp-sync/incoming-passenger.js";
import type { RemoteUnoccupiedSync } from "../mp-sync/incoming-unoccupied.js";
import { parseIncomingUnoccupiedSync } from "../mp-sync/incoming-unoccupied.js";
import type { RemoteTrailerSync } from "../mp-sync/incoming-trailer.js";
import { parseIncomingTrailerSync } from "../mp-sync/incoming-trailer.js";
import type { RemoteAimSync } from "../mp-sync/incoming-aim.js";
import { parseIncomingAimSync } from "../mp-sync/incoming-aim.js";

/** Wire the session runs over; implemented by the RakNet adapter. */
export interface SampWire {
  /** Send an RPC (envelope + id handled by the implementation). */
  sendRpc(rpcId: number, body: Uint8Array, reliability?: "reliable" | "reliableOrdered"): void;
  /** Send a user packet (`[packetId][body]`, id byte prepended by the implementation). */
  sendPacket(packetId: number, body: Uint8Array): void;
  /** Subscribe to incoming RPCs (id byte already stripped). */
  onRpc(cb: (rpcId: number, body: Uint8Array) => void): void;
  /** Subscribe to incoming user packets (id byte already stripped). */
  onPacket(cb: (packetId: number, body: Uint8Array) => void): void;
}

/** Diagnostic snapshot of the throttle-immune sync loop (see {@link SampSession.syncLoopState}). */
export type SyncLoopState = {
  /** The loop is armed (a live chain of port fires exists). */
  running: boolean;
  /** Port fires since the last start / teardown. */
  ticks: number;
  /** Clock value of the last port fire (ms), null before the first. */
  lastTickAtMs: number | null;
  /** Clock value of the last pass that actually sent a packet (ms), null before the first. */
  lastSendAtMs: number | null;
  /** The server-sent health still riding the outgoing sync (RPC 14), null when none. */
  serverHealthOverride: number | null;
  /** The last health the game pushed (undefined before the first push). */
  pushedHealth: number | undefined;
  /** The cached foot state's health (undefined = no cache; the fallback then reports 100). */
  localCacheHealth: number | undefined;
};

export interface SampSessionConfig {
  /** Nickname (max 24 bytes). */
  name: string;
  /** Wire text encoding for every string both ways (default "auto"; see cp1251.ts). */
  textEncoding?: TextEncoding;
  /** Token from RakNet ID_CONNECTION_REQUEST_ACCEPTED; challenge = token ^ 4057. */
  token: number;
  /** Client version bits (0.3.7 = 4057, 0.3.DL = 4062). */
  version?: number;
  versionString?: string;
  /**
   * Scoreboard poll cadence in ms (default {@link SCORE_POLL_MS} — the vanilla
   * client's ~3 s). Tests shrink it; the server rate-limits to one reply / 3 s
   * anyway (player_pool.hpp PlayerRequestScoresAndPingsRPCHandler).
   */
  scoresPollMs?: number;
  /**
   * Manual class selection (default false = today's exact AUTO behavior: class 0
   * is requested after PlayerInit and RPC 129 follows the first 128 response).
   * With `true` the session still requests class 0 after PlayerInit (so the
   * panel has data) but WAITS: every RPC 128 response is emitted on
   * {@link SampSession.onClassInfo} and spawning happens only when the game
   * calls {@link SampSession.requestSpawn} ({@link SampSession.requestClass}
   * cycles classes meanwhile). Wire truth (open.mp classes_main.cpp): both the
   * class request and the spawn request are dropped once the server sees us
   * spawned, so the manual methods are pre-spawn only — matching vanilla.
   */
  classSelection?: boolean;
  /** Game validates incoming hits; only positive taking reports establish killer attribution. Legacy default: relay targets do. */
  acceptedHitAttribution?: boolean;
  /**
   * Auto-mode retry cadence in ms after a DENIED spawn (RPC 129 reply Allow 0
   * — public gamemodes deny routinely before login; default
   * {@link SPAWN_RETRY_MS}, the first retry comes after half of it). Tests
   * shrink it. Manual mode never retries by itself (the panel's ENTER does).
   */
  spawnRetryMs?: number;
  /** WASTED fade before the self-initiated respawn request (default {@link WASTED_RESPAWN_MS}); tests/proofs shrink it. */
  wastedRespawnMs?: number;
  /**
   * Test seam for the throttle-immune sync loops (see {@link PortRateLoop}):
   * builds ONE fresh ping-pong channel per loop (sync / aim / scores). Default:
   * a real MessageChannel. Tests inject pumpable fakes — no real timers.
   */
  makeLoopChannel?: () => PortLoopChannel;
  /** Test seam: the loop clock (default performance.now) — pair with a fake channel for deterministic pumping. */
  loopClock?: () => number;
}

/** Local player state pushed by the game loop each frame. */
export interface LocalPlayerState {
  position: { x: number; y: number; z: number };
  /** Heading as a quaternion; identity means facing +Z with zAngle 0. */
  rotation?: { x: number; y: number; z: number; w: number };
  leftRight?: number;
  upDown?: number;
  keys?: number;
  health?: number;
  armour?: number;
  weapon?: number;
  specialAction?: number;
  velocity?: { x: number; y: number; z: number };
  /**
   * The 207 foot-sync tail pair (AnimationID/AnimationFlags): the wire id of the
   * melee clip the local rig is currently presenting (opensa-main
   * `animation-index.ts` `idOfClip`; PED:FIGHTA_1/2/3 = 1136/1137/1138,
   * KNIFE:KNIFE_1/2/3 = 749/750/751). Zeros when unset — byte-for-byte the
   * historical behaviour. OPEN 4 (samp-web/docs/HISTORY.md#melee-animid-2026-10-29): we emit the id
   * of the clip WE ourselves play, never an invented one (flags stay 0).
   */
  animationId?: number;
  animationFlags?: number;
}

/**
 * Local vehicle state pushed by the game loop while the local player DRIVES
 * (packet 200 replaces the on-foot packet 207 for as long as this is set).
 */
export interface LocalVehicleState {
  /** Client-local RPC164 lifetime; never encoded. Omit only for legacy callers. */
  streamGeneration?: number;
  /** Server vehicle id (from RPC 164 StreamInVehicle — must be one the server streamed to us). */
  vehicleId: number;
  position: { x: number; y: number; z: number };
  /** Body orientation as a quaternion (raw 4 floats go on the wire). */
  rotation?: { x: number; y: number; z: number; w: number };
  velocity?: { x: number; y: number; z: number };
  /** Vehicle health as f32 (1000 = pristine; <= 0 kills it server-side). */
  health?: number;
  /** Steering keys (u16 analog: left 0xff80, right 0x0080, none 0). */
  leftRight?: number;
  /** Steering up/down axis (implemented bike lean): up 0xff80, down 0x0080, none 0. Acceleration/braking use keys. */
  upDown?: number;
  /** Bitmask keys (fire/action/...) while driving. */
  keys?: number;
  /** Driver's own health/armour (raw bytes client->server). */
  playerHealth?: number;
  playerArmour?: number;
  /** Low 6 bits weapon id, high 2 bits additional key. */
  weapon?: number;
  siren?: number;
  landingGear?: number;
  trailerId?: number;
  hydraThrustAngle?: number;
}

export interface RemotePlayer {
  id: number;
  name: string;
  isNpc: boolean;
  color?: number;
  /** Last streamed skin (RPC 32 PlayerStreamIn / RPC 153 SetPlayerSkin), for ped model resolution. */
  skin?: number;
  /** Last-known score (RPC 155; undefined until the first response). */
  score?: number;
  /** Last-known ping in ms (RPC 155; undefined until the first response). */
  ping?: number;
  /**
   * M5-10: team (RPC 69 SetPlayerTeam, also seeded by RPC 32 PlayerStreamIn's
   * Team byte; 255 = NO_TEAM). Our own team lands in {@link SampSession.selfTeam}.
   */
  team?: number;
  /** M5-10: RPC 80 ShowPlayerNameTagForPlayer hid this remote's nametag for us. */
  nametagHidden?: boolean;
}

/**
 * One scoreboard row — everything the UI needs. The same shape as a pool
 * {@link RemotePlayer} (score/ping included); the local player is synthesized
 * (the server never sends PlayerJoin for ourselves) via
 * {@link SampSession.playerBoard}.
 */
export type BoardEntry = RemotePlayer;

/**
 * A server vehicle currently streamed in for us (RPC 164 StreamInVehicle),
 * PATCHED in place by the later script RPCs so late consumers see the current
 * values (M5-10): 147 `Health`, 159 `Position`, 160 `Angle`, 65 `Interior`,
 * 106 the four damage words, 57 `Mods` (the removed component zeroed), 96 SCMEvent
 * SetPaintjob `Paintjob` (stream-in encoding) and AddComponent `ModsAdded`, plus
 * the two fields the stream-in has no slot for — 123 `Plate` and 24 `Params`
 * (undefined until the script sets them; open.mp sends both right after 164
 * when they are non-default — vehicle.cpp streamInForClient).
 */
export type RemoteVehicle = StreamInVehicle & {
  /**
   * Component ids added by RPC 96 AddComponent since this stream-in, in arrival order (re-adding an id moves it to
   * the end; RPC 57 removes it). `Mods` stays the 14-slot wire snapshot: the slot table lives in the open.mp SDK
   * (absent here), so a live add is not forced into a guessed `Mods` slot. A re-stream replaces the row, and
   * open.mp re-sends the slots beyond the RPC 164 array (bullbars) as AddComponent right after it.
   */
  ModsAdded?: number[];
  Plate?: string;
  Params?: VehicleParams;
  /** Client-local RPC164 lifetime; never serialized into a wire codec. */
  StreamGeneration?: number;
};

/** Server-forced local seating: RPC 70 PutPlayerInVehicle (null again on RPC 71). */
export interface LocalSeating {
  seat: number;
  vehicleId: number;
}

/**
 * One class-selection reply (RPC 128 PlayerRequestClassResponse) relayed
 * verbatim from the frozen codec, plus `classId` — the id the request carried
 * (the wire response echoes nothing, so the session pairs them itself). Team,
 * skin, spawn, angle, weapons and ammo all come straight off the wire; the
 * server fills them from the selected class AFTER the script's
 * OnPlayerRequestClass ran (classes_main.cpp re-reads skin/team), and
 * `Selectable` 0 means the script DENIED the class (open.mp zeroes the weapons
 * then — the vanilla client refuses to spawn on such a class).
 */
export type ClassInfo = PlayerRequestClassResponse & { classId: number };

/**
 * Script world markers (M5-8), relayed verbatim off the frozen codecs — like
 * {@link TextdrawEvent}, player-scoped UI/world state on dedicated buses. Wire
 * truth (open.mp sources):
 *
 * - Text labels — RPC 36 PlayerShowTextLabel / 58 PlayerHideTextLabel
 *   (textlabels.hpp streamIn/OutForClient). The wire id namespace is split:
 *   raw ids >= {@link TEXT_LABEL_POOL_SIZE} are PER-PLAYER labels (the codec
 *   normalizes to `PlayerTextLabel` + a pool-relative id — store keys use the
 *   RAW id so both namespaces coexist). ATTACHED labels carry the attach ids
 *   (0xFFFF = none) and their `Position` IS the offset (attachToPlayer/Vehicle
 *   assign `pos = offset` server-side) — the client renders attach-target
 *   position + offset itself. Text is huffman-compressed on the wire.
 * - Gang zones — RPC 108 show / 120 hide / 121 flash / 85 stop-flash
 *   (gangzone.hpp showForClient: the `ID` is a CLIENT-mapped id like pickups,
 *   reserved per player). Colours ride the wire ABGR-packed; the codec
 *   normalizes to RGBA. Flashing is a CLIENT-side alternation the server only
 *   starts/stops (it sends the flash colour once).
 * - Checkpoints — RPC 107 set / 37 disable / 38 race-set / 39 race-disable
 *   (checkpoint.hpp: `size` is the RADIUS). ENTRY DETECTION IS SERVER-SIDE:
 *   the checkpoints component polls `player.getPosition()` (our foot sync)
 *   against the radius each tick and dispatches OnPlayerEnter/LeaveCheckpoint
 *   itself — the client reports NOTHING, so merely keeping foot sync flowing
 *   (it does) makes the callbacks fire.
 * - Map icons — RPC 56 set / 144 remove (core.hpp): radar pins; rendering is
 *   deferred until a radar exists (O3) — tracked + exposed only.
 */
export type TextLabelEvent =
  | { type: "show"; data: PlayerShowTextLabel }
  | { type: "hide"; data: PlayerHideTextLabel };

/** A tracked gang zone: the show RPC plus the flash state (121 sets, 85 clears). */
export interface TrackedGangZone {
  ID: number;
  Min: { x: number; y: number };
  Max: { x: number; y: number };
  Col: Colour;
  FlashColor: Colour | null;
}

export type GangZoneEvent =
  | { type: "show"; data: ShowGangZone }
  | { type: "hide"; data: HideGangZone }
  | { type: "flash"; data: FlashGangZone }
  | { type: "stopFlash"; data: StopFlashGangZone };

/** One checkpoint at a time per kind — the store keeps the last of each. */
export type CheckpointEvent =
  | { type: "set"; data: SetCheckpoint }
  | { type: "disable" }
  | { type: "setRace"; data: SetRaceCheckpoint }
  | { type: "disableRace" };

export type MapIconEvent =
  | { type: "set"; data: SetPlayerMapIcon }
  | { type: "remove"; data: RemovePlayerMapIcon };

/**
 * A CLIENT-LOCAL corpse money drop — the vanilla death-drop mechanic, which
 * open.mp leaves entirely to clients (SetDeathDropAmount only seeds PlayerInit;
 * the server creates NO pickup on death, player_pool.hpp PlayerDeathRPCHandler).
 * Each client that sees the RPC 166 death of another player spawns a local drop
 * at the victim's last synced position; walking onto it adds the amount to our
 * own (client-authoritative) money — the packet 205 push is exactly how the
 * server learns (money is ours to report, player_pool.hpp stats handler).
 */
export interface DeathDrop {
  /** Local id (drop counter) — not a server id. */
  id: number;
  /** The player whose corpse dropped it (RPC 166 PlayerID). */
  playerId: number;
  position: { x: number; y: number; z: number };
  amount: number;
}

/** One remote-player state update (server->client sync packets 200/203/206/207/211). */
export type RemoteUpdate =
  | { type: "foot"; playerId: number; data: RemoteFootSync }
  | { type: "vehicle"; playerId: number; data: RemoteVehicleSync }
  /** A remote rides as a passenger, relayed (packet 211) — playerId is the passenger, data.VehicleID the car. */
  | { type: "passenger"; playerId: number; data: RemotePassengerSync }
  /**
   * A driverless server vehicle moved, relayed (packet 209) — playerId is the
   * player whose client SIMULATES the car (the relay prefix), data.VehicleID
   * the car. The server only relays what a client pushed: motion of an
   * unoccupied car always originates at the nearest player's client.
   */
  | { type: "unoccupied"; playerId: number; data: RemoteUnoccupiedSync }
  /**
   * A trailer's pose from the cab driver's client, relayed (packet 210) —
   * playerId is the driver, data.VehicleID the TRAILER.
   */
  | { type: "trailer"; playerId: number; data: RemoteTrailerSync }
  /** A relayed shot whose target is US (packet 206, hitType 1, hitId = our id) — the victim half of combat. */
  | { type: "incomingBullet"; playerId: number; data: IncomingBulletSync; receivedAtMs?: number }
  /**
   * A server-accepted vehicle shot routed to our current, streamed driver
   * vehicle. This grants no damage by itself: the game must validate geometry,
   * receipt age and current ownership before changing the native vehicle.
   */
  | { type: "incomingVehicleBullet"; playerId: number; vehicleId: number; data: IncomingBulletSync; receivedAtMs: number }
  /** Another player's aim sync, relayed (packet 203) — playerId is the aimer. */
  | { type: "aim"; playerId: number; data: RemoteAimSync }
  /** EVERY relayed shot (packet 206), including ones targeting us — tracers/fX for the renderer. */
  | { type: "remoteBullet"; playerId: number; data: IncomingBulletSync }
  /** Another player died (RPC 166 broadcast; the victim itself never receives it). */
  | { type: "death"; playerId: number }
  /**
   * M5-10: a remote entered our stream range (RPC 32 PlayerStreamIn, verbatim —
   * Team/Skin/Pos/Angle/Col/FightingStyle/SkillLevel). The renderer spawns the
   * ped AT this pose right away instead of waiting for its first sync packet.
   */
  | { type: "streamIn"; playerId: number; data: PlayerStreamIn }
  /** M5-10: a remote left our stream range (RPC 163 PlayerStreamOut) — dispose its entity at once. */
  | { type: "streamOut"; playerId: number }
  /** M5-10: a remote started entering a vehicle (RPC 26 EnterVehicle broadcast). */
  | { type: "enterVehicle"; playerId: number; data: { vehicleId: number; passenger: boolean } }
  /** M5-10: a remote started leaving a vehicle (RPC 154 ExitVehicle broadcast). */
  | { type: "exitVehicle"; playerId: number; data: { vehicleId: number } };

/**
 * Script-created server world state, relayed verbatim from the frozen codecs —
 * objects (RPC 44 create, 47 destroy, 99 move, 122 stop, 45/46 set position/rotation)
 * and pickups (95 create, 63 destroy). Not player-scoped, so they ride their own
 * bus ({@link SampSession.onWorldEvent}) instead of RemoteUpdate.
 */
export type WorldEvent =
  | { type: "objectCreate"; data: CreateObject }
  | { type: "objectDestroy"; data: DestroyObject }
  | { type: "objectMove"; data: MoveObject }
  | { type: "objectStop"; data: StopObject }
  | { type: "objectSetPosition"; data: SetObjectPosition }
  | { type: "objectSetRotation"; data: SetObjectRotation }
  | { type: "pickupCreate"; data: PlayerCreatePickup }
  | { type: "pickupDestroy"; data: PlayerDestroyPickup }
  /** A trailer got linked to a cab (RPC 148 AttachTrailer, script- or driver-initiated). */
  | { type: "trailerAttach"; data: { cabId: number; trailerId: number } }
  /** The cab's trailer got unlinked (RPC 149 DetachTrailer, keyed by the CAB id). */
  | { type: "trailerDetach"; data: { cabId: number } }
  /** M5-10: RPC 79 CreateExplosion {vec, type, radius} — FX + audio at the position. */
  | { type: "explosion"; data: CreateExplosion }
  /** M5-10: RPC 43 RemoveBuildingForPlayer — renderer seam (tracked in `removedBuildingsOf()`). */
  | { type: "removeBuilding"; data: RemoveBuildingForPlayer }
  /** M5-10: RPC 84 SetPlayerObjectMaterial — tracked (texture override seam). */
  | { type: "objectMaterial"; data: SetPlayerObjectMaterial }
  /** M5-10: RPC 75 AttachObjectToPlayer — tracked (bones = O2). */
  | { type: "attachObjectToPlayer"; data: AttachObjectToPlayer }
  /** M5-10: RPC 113 SetPlayerAttachedObject — tracked in `attachedObjectsOf()` (bones = O2). */
  | { type: "attachedObject"; data: SetPlayerAttachedObject }
  /** RPC83 PROBE (temporary, 2026-10-31): one entry per `clickTextdraw` call — the RPC 83
   *  send decision with the wire id, or why the click was dropped. Consumed by the
   *  renderer's `window.__opensaMp.rpc83()` diagnostic; see
   *  samp-web/docs/HISTORY.md#rp-registration-runs-2026-10-30 §RPC 83 delivery probe. */
  | { type: "textdrawClickResult"; data: TextdrawClickProbe };

/** RPC83 PROBE (temporary, 2026-10-31): the `clickTextdraw` outcome record. */
export interface TextdrawClickProbe {
  at: number;
  playerTextDraw: boolean;
  textDrawId: number;
  /** The u16 actually written to RPC 83 (2048 + id for a player textdraw); null when nothing was sent. */
  rawId: number | null;
  sent: boolean;
  reason: "notSelectable" | "notSelecting" | null;
}

/**
 * Script-shown HUD textdraws, relayed verbatim from the frozen codecs — RPC 134
 * PlayerShowTextDraw (create/show; re-sent ids replace), RPC 135
 * PlayerHideTextDraw, RPC 105 PlayerTextDrawSetString. Like dialogs (and unlike
 * {@link WorldEvent}'s world state), these are PLAYER-scoped UI sent only to us,
 * so they ride their own bus ({@link SampSession.onTextdraw}) — the dialog
 * precedent. The decoded field names mirror openSA's textdraw renderer types
 * one-to-one, so the consumer relays straight into its store without remapping.
 */
export type TextdrawEvent =
  | { type: "show"; data: PlayerShowTextDraw }
  | { type: "hide"; data: PlayerHideTextDraw }
  | { type: "setString"; data: PlayerTextDrawSetString };

/**
 * Server-owned world/environment state, applied at PlayerInit (the welcome
 * burst carries SetWeather/SetWorldTime/SetGravity — core_impl.hpp playerInit)
 * and on the live RPCs. One bus because these are all "the environment the
 * server says we're in", like {@link SampSession.onTextdraw} for player-scoped
 * UI. Wire truth (open.mp sources):
 *
 * - weather — RPC 152 SetPlayerWeather {WeatherID u8}. SA weather id (0-45;
 *   0-22 are the timecyc weathers EXTRASUNNY_LA…EXTRACOLOURS_2 — gta-reversed
 *   eWeatherType.h; the global SetWeather broadcasts the SAME RPC to everyone,
 *   per-player setWeather sends it to one — player_impl.hpp).
 * - worldTime — minutes since midnight (the game clock's unit). RPC 94
 *   SetPlayerWorldTime {Time u8 HOURS} → hour*60 (core_impl.hpp setWorldTime
 *   does `time %= 24` then broadcasts); RPC 29 SetPlayerTime {Hour, Minute}
 *   carries the minutes too (player_impl.hpp setTime). PlayerInit's
 *   SetWorldTime is hours. NOT SendGameTimeUpdate (RPC 60) — that is the
 *   server's epoch-ms wall clock, still ignored.
 * - interior — RPC 156 SetPlayerInterior {Interior u8}; emit the selected area,
 *   then acknowledge real changes with RPC 118 so the server updates its interior.
 * - gravity — PlayerInit.SetGravity + RPC 146 SetPlayerGravity {Gravity f32}.
 *   Tracked; no consumer yet (the physics seam is documented in canvas-host).
 * - position — RPC 12 SetPlayerPosition / 13 SetPlayerPositionFindZ {Pos vec3}:
 *   the server moved US. The local position is client-authoritative on the
 *   wire, so the new position rides the outgoing foot sync (mirroring the RPC
 *   14/66 vitals override) until the game's own push lands ON it —
 *   {@link SampSession.setLocalState} clears the override then.
 */
export type WorldStateEvent =
  | { kind: "weather"; weather: number }
  | { kind: "worldTime"; minutes: number }
  | { kind: "interior"; interior: number }
  | { kind: "gravity"; gravity: number }
  | { kind: "position"; position: { x: number; y: number; z: number } }
  /** M5-10: RPC 48 SetPlayerVirtualWorld (tracked; streaming is server-side). */
  | { kind: "virtualWorld"; worldId: number }
  /** M5-10: RPC 17 SetWorldBounds {coords: xMax, xMin, yMax, yMin}. */
  | { kind: "worldBounds"; bounds: Vector4 }
  /** M5-10: RPC 30 TogglePlayerClock — HUD clock visibility. */
  | { kind: "clock"; shown: boolean }
  /** M5-10: RPC 111 ToggleWidescreen (tracked). */
  | { kind: "widescreen"; enabled: boolean };

/**
 * A pickup currently spawned for us (RPC 95). The `PickupID` is the CLIENT-mapped
 * id open.mp assigns per player (`IPlayerPickupData::reserveClientID`) — it is
 * what RPC 131 OnPlayerPickUpPickup must echo back, NOT the script's pool id.
 */
export type TrackedPickup = PlayerCreatePickup;

/**
 * Server-applied local effect (RPC 14 SetPlayerHealth, RPC 66 SetPlayerArmour,
 * RPC 22 GivePlayerWeapon — pickup rewards and scripted vitals). Health/armour
 * additionally ride the outgoing foot sync as overrides until the game pushes
 * its own changed value (see {@link SampSession.onPlayerEffect}).
 */
export type PlayerEffect =
  /** A fresh accepted life, ordered before its subsequent script effects; never requires a render frame. */
  | { kind: "spawn"; life: number }
  | { kind: "health"; health: number }
  | { kind: "armour"; armour: number }
  /** RPC34 updates one weapon skill for the named local or remote player. */
  | { kind: "skillLevel"; playerId: number; skillType: number; level: number }
  /** RPC89 raw style; null retires a remote stream/player lifetime. State only. */
  | { kind: "fightingStyle"; playerId: number; style: number | null }
  | { kind: "weapon"; weapon: number; ammo: number }
  /**
   * The script set OUR special action (RPC 88 SetPlayerSpecialAction {Action
   * u8}; SA-MP ids: 5-8 dances, 10 hands-up, 11 cellphone, 12 sitting, 20-23
   * drinks/smoke, 24 cuffed, 68 …). Remote players' actions ride their foot
   * sync's SpecialAction byte instead.
   */
  | { kind: "specialAction"; action: number }
  /** M5-10: RPC 15 TogglePlayerControllable — freeze movement/camera input while false (chat stays). */
  | { kind: "controllable"; enabled: boolean }
  | { kind: "removeFromVehicle"; vehicleId: number | null; streamGeneration?: number }
  /** M5-10: RPC 19 SetPlayerFacingAngle (degrees, SA heading) — rides the outgoing 207 until the game pushes it. */
  | { kind: "facingAngle"; angle: number }
  /** M5-10: RPC 90 SetPlayerVelocity — apply to the local body. */
  | { kind: "velocity"; velocity: { x: number; y: number; z: number } }
  /** M5-10: RPC 145 SetPlayerAmmo. */
  | { kind: "ammo"; weapon: number; ammo: number }
  /** M5-10: RPC 67 SetPlayerArmedWeapon (0 = fists). */
  | { kind: "armedWeapon"; weapon: number }
  /** M5-10: RPC 21 ResetPlayerWeapons — clear the inventory. */
  | { kind: "resetWeapons" }
  /** M5-10: RPC 133 SetPlayerWantedLevel — HUD stars. */
  | { kind: "wantedLevel"; level: number }
  /** M5-10: RPC 35 SetPlayerDrunkLevel — rides packet 205's DrunkLevel from now on. */
  | { kind: "drunkLevel"; level: number }
  /** M5-10: RPC 68 SetSpawnInfo — replaces the class spawn (model/position/angle) for the next respawn. */
  | { kind: "spawnInfo"; data: SetSpawnInfo }
  /** M5-10: RPC 74 ForcePlayerClassSelection — the next respawn goes through class selection. */
  | { kind: "forceClassSelection" }
  /** M5-10: RPC 80 ShowPlayerNameTagForPlayer — toggle that remote's nametag. */
  | { kind: "nameTag"; playerId: number; show: boolean };

/** One chat line for the UI (RPC 93 server message or RPC 101 player chat). */
export interface ChatMessage {
  /** 0xRRGGBBAA. */
  color: number;
  text: string;
}

export type SessionState =
  | "idle"
  | "connecting"
  | "init"
  | "classSelection"
  | "spawnRequested"
  | "spawned"
  | "wasted"
  | "denied";

/** How long the WASTED fade holds before the client re-requests spawn (vanilla is ~3 s + click). */
const WASTED_RESPAWN_MS = 3500;
/**
 * A server teleport (RPC 12/13) is consumed once the game pushes a position
 * within this radius of it — until then the override rides the foot sync.
 */
const SERVER_POSITION_EPSILON = 2;
/**
 * Scoreboard request cadence (RPC 155, empty body). The vanilla client asks
 * every ~3 s while in-game; the server caches the reply per 3 s window.
 */
const SCORE_POLL_MS = 3000;
/**
 * Planar radius at which walking onto a corpse money drop claims it (SA's own
 * pickup bubble is ~1.5 m; vertical gate is a separate constant).
 */
const DEATH_DROP_RADIUS = 1.5;
/** A drop only claims when the feet are within this of its z (other floors don't count). */
const DEATH_DROP_Z = 2.5;
/** No killer to report (INVALID_PLAYER_ID). */
export const NO_KILLER = 0xffff;
/** No aim target for packet 204 (INVALID_PLAYER_ID / INVALID_ACTOR_ID). */
export const NO_TARGET = 0xffff;
/**
 * A scripted facing angle (RPC 19) is consumed once the game pushes a heading
 * within this many DEGREES of it — until then the rotation override rides the
 * foot sync (the RPC 12/13 position precedent).
 */
const SERVER_FACING_EPSILON_DEG = 10;
/** Packet 204 PlayerWeaponsUpdate cadence cap: at most one send per second (vanilla ~1 Hz). */
const WEAPONS_UPDATE_MIN_MS = 1000;
/** Sync packets are unreliable; periodically refresh unchanged slot state. */
const WEAPONS_UPDATE_REFRESH_MS = 5000;
/** open.mp MAX_WEAPON_SLOTS — the 204 reader rejects the whole packet on a slot >= this. */
const MAX_WEAPON_SLOTS = 13;
/** SA-MP default world bounds {xMax, xMin, yMax, yMin} (SetPlayerWorldBounds' wire order). */
const DEFAULT_WORLD_BOUNDS: Vector4 = { x: 20000, y: -20000, z: 20000, w: -20000 };
/** Auto-mode spawn retry cadence after a denied RPC 129 (the first retry comes after half). */
const SPAWN_RETRY_MS = 2000;
/** Give up re-requesting after this many denials in a row (a minute at the default cadence). */
const SPAWN_RETRY_MAX = 30;
/** The session log keeps the last N lines (the worker runs for hours — unbounded growth otherwise). */
const LOG_RING_SIZE = 500;
/** Client-local corpse drops expire after this (nobody claims a minute-old drop) and the list is capped. */
const DEATH_DROP_TTL_MS = 60_000;
const DEATH_DROP_MAX = 32;

/** `string[]` whose push keeps only the last {@link LOG_RING_SIZE} lines (every call site stays `log.push`). */
class RingLog extends Array<string> {
  override push(...items: string[]): number {
    super.push(...items);
    if (this.length > LOG_RING_SIZE) {
      this.splice(0, this.length - LOG_RING_SIZE);
    }
    return this.length;
  }
}

/** Generate a Key (gpci-style serial): hex string divisible by 1001. */
/** Pool-qualified key of a textdraw slot (global and per-player pools share slot numbers). */
function textdrawKey(playerTextDraw: boolean, textDrawId: number): string {
  return `${playerTextDraw ? "p" : "g"}${textDrawId}`;
}

function generateKey(): string {
  const random = BigInt(Math.floor(Math.random() * 0xffffff)) << 64n | 0x1234abcd5678n;
  return (random * 1001n).toString(16).toUpperCase();
}

/** Compose the PlayerConnect RPC body (docs/CONNECT_FLOW.md §2). */
export function encodePlayerConnect(config: SampSessionConfig): Uint8Array {
  const bs = new BitStream();
  bs.writeU32(config.version ?? 4057);
  // "Modded" byte — vanilla 0.3.7 servers expect 1 here and deny with RPC 130
  // reason 3 ("bad mod") on 0 (M6, live-proven against a 0.3.7-R2 server: the
  // handshake + RPC flow passed with 1). RakSAMP's vanilla-compatible client
  // writes byteMod = 1; open.mp (core.hpp PlayerConnect) carries the field but
  // never gates on it, so the local server behaviour is unchanged.
  bs.writeU8(1);
  bs.writeDynStr8(toWireString(config.name, config.textEncoding ?? "auto").slice(0, 24)); // wire-encoded bytes (cp1251.ts)
  bs.writeU32((config.token ^ (config.version ?? 4057)) >>> 0);
  bs.writeDynStr8(generateKey());
  bs.writeDynStr8(config.versionString ?? "0.3.7-R5");
  // 0.3.7-R5 stops here — no OmpVersion extension.
  return bs.toBytes();
}

/** Compose the on-foot sync packet body (client->server form, packet 207). */
export function encodeFootSync(state: LocalPlayerState): Uint8Array {
  const bs = new BitStream();
  const r = state.rotation ?? { x: 0, y: 0, z: 0, w: 1 };
  const v = state.velocity ?? { x: 0, y: 0, z: 0 };
  bs.writeU16(state.leftRight ?? 0);
  bs.writeU16(state.upDown ?? 0);
  bs.writeU16(state.keys ?? 0);
  bs.writeVec3(state.position);
  // Client->server foot-sync forms are the RAW ones: 4 floats for the
  // quaternion in glm MEMORY order — **w, x, y, z** (open.mp forces
  // GLM_FORCE_QUAT_DATA_WXYZ; readGTAQuat is a memcpy) — and 2 bytes for
  // health/armour (the compressed forms are server->client only — see
  // bitstream.ts header notes). The quaternion goes out as the GTA-convention
  // CONJUGATE of the renderer's rotation (see {@link toWireQuat}).
  bs.writeRawQuat(toWireQuat(r));
  bs.writeU8(Math.min(100, Math.trunc(state.health ?? 100)));
  bs.writeU8(Math.min(100, Math.trunc(state.armour ?? 0)));
  bs.writeU8(state.weapon ?? 0); // low 6 bits weapon, high 2 additional key
  bs.writeU8(state.specialAction ?? 0);
  bs.writeVec3(v);
  bs.writeVec3({ x: 0, y: 0, z: 0 }); // surfing offset
  bs.writeU16(0); // surfing id
  bs.writeU16(state.animationId ?? 0); // animation id (the local rig's live melee clip; 0 when none)
  bs.writeU16(state.animationFlags ?? 0); // animation flags (unevidenced for client melee — stays 0)
  return bs.toBytes();
}

/**
 * Compose the driver vehicle-sync packet body (client->server form, packet 200).
 * Field order mirrors `PlayerVehicleSyncCodec.decode` 1:1 (the server's read):
 * the RAW client->server quaternion (w, x, y, z — glm memory order), raw
 * velocity, f32 vehicle health and two raw player health/armour bytes (the
 * compressed forms are server->client only).
 */
export function encodeVehicleSync(state: LocalVehicleState): Uint8Array {
  const bs = new BitStream();
  const r = state.rotation ?? { x: 0, y: 0, z: 0, w: 1 };
  const v = state.velocity ?? { x: 0, y: 0, z: 0 };
  bs.writeU16(state.vehicleId);
  bs.writeU16(state.leftRight ?? 0);
  bs.writeU16(state.upDown ?? 0);
  bs.writeU16(state.keys ?? 0);
  bs.writeRawQuat(toWireQuat(r));
  bs.writeVec3(state.position);
  bs.writeVec3(v);
  bs.writeF32(state.health ?? 1000);
  bs.writeU8(Math.min(100, Math.trunc(state.playerHealth ?? 100)));
  bs.writeU8(Math.min(100, Math.trunc(state.playerArmour ?? 0)));
  bs.writeU8(state.weapon ?? 0); // low 6 bits weapon, high 2 additional key
  bs.writeU8(state.siren ?? 0);
  bs.writeU8(state.landingGear ?? 0);
  bs.writeU16(state.trailerId ?? 0);
  bs.writeU32(state.hydraThrustAngle ?? 0);
  return bs.toBytes();
}

/**
 * A driverless vehicle we simulate locally (packet 209 at the sync cadence).
 * The vanilla model: the player who last interacted / is NEAREST keeps
 * simulating a driverless streamed car and pushes its state; the server
 * relays to the car's other streamers (and enforces the nearest-player rule
 * for SeatID 0, player_pool.hpp + vehicle.cpp updateFromUnoccupied).
 */
export interface LocalUnoccupiedVehicleState {
  /** Client-local RPC164 lifetime; never encoded. Omit only for legacy callers. */
  streamGeneration?: number;
  /** Server vehicle id (must be streamed in for us + driverless). */
  vehicleId: number;
  position: { x: number; y: number; z: number };
  /** Body orientation as a quaternion — the wire wants basis columns (see below). */
  rotation?: { x: number; y: number; z: number; w: number };
  velocity: { x: number; y: number; z: number };
  /** Radians/s; the server rejects |axis| > 1 (clamped here). */
  angularVelocity?: { x: number; y: number; z: number };
  health?: number;
  /** Nonzero only when a PASSENGER pushes the car they ride (their seat). */
  seatId?: number;
}

/**
 * The linked trailer's state while WE drive the cab (packet 210, additional to
 * the cab's own 200). The server links cab↔trailer from the driver's 200
 * `TrailerID` field or a script AttachTrailerToVehicle (RPC 148 tells
 * everyone), then expects the DRIVER's client to stream the trailer.
 */
export interface LocalTrailerState {
  /** Client-local RPC164 lifetime; never encoded. Omit only for legacy callers. */
  streamGeneration?: number;
  /** The TRAILER's server vehicle id. */
  vehicleId: number;
  position: { x: number; y: number; z: number };
  rotation?: { x: number; y: number; z: number; w: number };
  velocity?: { x: number; y: number; z: number };
  turnVelocity?: { x: number; y: number; z: number };
}

/** Unit-clamp one axis of an angular velocity (the server rejects |v| > 1). */
function clampAxis(value: number): number {
  return Math.max(-1, Math.min(1, value));
}

/**
 * Compose the unoccupied-sync packet body (client->server form — no player
 * prefix; the wire id byte is prepended by the wire layer). The orientation
 * rides as TWO ORTHONORMAL BASIS ROWS of the rotation matrix (Roll = row 0,
 * Rotation = row 1): the server rebuilds quat(transpose(mat3(Roll, Rotation,
 * cross))) — with the rows as the relayed basis columns, that transpose
 * recovers the ORIGINAL orientation — and rejects inputs with |len-1| >= 1e-6
 * or |dot| >= 1e-6, so the pair is derived from the quaternion and
 * re-orthonormalized here.
 */
export function encodeUnoccupiedSync(state: LocalUnoccupiedVehicleState): Uint8Array {
  // The GTA-convention quaternion (the conjugate — {@link toWireQuat}) like
  // every other outgoing rotation, so the 209 basis agrees with 207/200/210:
  // its matrix rows are the COLUMNS of the renderer's rotation matrix.
  const r = toWireQuat(state.rotation ?? { x: 0, y: 0, z: 0, w: 1 });
  // Basis rows of the rotation matrix (quat -> rows 0, 1; Z = cross).
  const roll = quatAxis(r, 0); // world X axis
  const rotation = quatAxis(r, 1); // world Y axis
  // Re-orthonormalize BOTH (the server rejects |len-1| >= 1e-6 and |dot| >=
  // 1e-6 — float32 quat components alone miss that tolerance by ~20x): a unit
  // f64 vector written as f32 stays within ~1e-7.
  const rollLen = Math.hypot(roll.x, roll.y, roll.z) || 1;
  roll.x /= rollLen;
  roll.y /= rollLen;
  roll.z /= rollLen;
  const dot = roll.x * rotation.x + roll.y * rotation.y + roll.z * rotation.z;
  rotation.x -= roll.x * dot;
  rotation.y -= roll.y * dot;
  rotation.z -= roll.z * dot;
  const rotationLen = Math.hypot(rotation.x, rotation.y, rotation.z) || 1;
  const bs = new BitStream();
  bs.writeU16(state.vehicleId);
  bs.writeU8(state.seatId ?? 0);
  bs.writeVec3({ x: roll.x, y: roll.y, z: roll.z });
  bs.writeVec3({ x: rotation.x / rotationLen, y: rotation.y / rotationLen, z: rotation.z / rotationLen });
  bs.writeVec3(state.position);
  bs.writeVec3(state.velocity);
  const av = state.angularVelocity ?? { x: 0, y: 0, z: 0 };
  bs.writeVec3({ x: clampAxis(av.x), y: clampAxis(av.y), z: clampAxis(av.z) });
  bs.writeF32(state.health ?? 1000);
  return bs.toBytes();
}

/**
 * The renderer's rotation as the wire carries it — the CONJUGATE (inverse
 * rotation). WIRE TRUTH (live oracle, rpc-proof-a `/angle`, 2026-10-16):
 * a `quatFromZAngle(90)` sent raw (w,x,y,z) read back from the server as
 * GetPlayerFacingAngle 270.0; the conjugate reads 90.0. GTA stores the ped /
 * vehicle orientation with the opposite rotation sense to the active
 * (renderer) quaternion, and open.mp's GTAQuat::ToEuler + every vanilla client
 * expect that form — so every quaternion that leaves this client (207/200/210
 * raw, 209 basis) is conjugated here. Mirror rule for the other direction:
 * quaternions that ARRIVE (remote foot/vehicle/trailer/unoccupied syncs) are
 * in the same GTA form, i.e. the conjugate of what the renderer should apply.
 */
export function toWireQuat(q: { x: number; y: number; z: number; w: number }): { x: number; y: number; z: number; w: number } {
  return { x: -q.x, y: -q.y, z: -q.z, w: q.w };
}

/**
 * A quaternion as it ARRIVES on the wire (relayed 207/200/210 — the GTA form,
 * see {@link toWireQuat}) back to the standard renderer form: the conjugate
 * again (the conversion is an involution). Applied where the RemoteUpdate is
 * emitted, so the session API speaks standard quaternions in both directions.
 */
export function fromWireQuat(q: { x: number; y: number; z: number; w: number }): { x: number; y: number; z: number; w: number } {
  return { x: -q.x, y: -q.y, z: -q.z, w: q.w };
}

/**
 * The relayed packet-209 orientation basis (`Roll`, `Rotation` — the first
 * two ROWS of the GTA-form rotation matrix, which {@link encodeUnoccupiedSync}
 * writes from the conjugate = the COLUMNS of the standard matrix) converted so
 * that the renderer's unchanged reconstruction `quat(transpose(mat3(roll,
 * rotation, roll x rotation)))` yields the STANDARD quaternion: emit the rows
 * of the transposed matrix (third wire row = roll x rotation).
 */
export function fromWireBasis(
  roll: { x: number; y: number; z: number },
  rotation: { x: number; y: number; z: number },
): { roll: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number } } {
  const cross = {
    x: roll.y * rotation.z - roll.z * rotation.y,
    y: roll.z * rotation.x - roll.x * rotation.z,
    z: roll.x * rotation.y - roll.y * rotation.x,
  };
  return {
    roll: { x: roll.x, y: rotation.x, z: cross.x },
    rotation: { x: roll.y, y: rotation.y, z: cross.y },
  };
}

/** The rotated local axis `index` (0 = X, 1 = Y) of a quaternion. */
function quatAxis(q: { w: number; x: number; y: number; z: number }, index: 0 | 1): { x: number; y: number; z: number } {
  const { w, x, y, z } = q;
  const m = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
  ];
  const row = m[index]!;

  return { x: row[0]!, y: row[1]!, z: row[2]! };
}

/**
 * Compose the trailer-sync packet body (client->server form, no player
 * prefix): u16 VehicleID, vec3 Position, raw Quat (w, x, y, z — the server
 * rebuilds `glm::quat(Quat[0], Quat[1], Quat[2], Quat[3])`, the (w,x,y,z)
 * ctor), vec3 Velocity, vec3 TurnVelocity (each turn axis |v| <= 1, clamped
 * here).
 */
export function encodeTrailerSync(state: LocalTrailerState): Uint8Array {
  const r = state.rotation ?? { x: 0, y: 0, z: 0, w: 1 };
  const v = state.velocity ?? { x: 0, y: 0, z: 0 };
  const t = state.turnVelocity ?? { x: 0, y: 0, z: 0 };
  const bs = new BitStream();
  bs.writeU16(state.vehicleId);
  bs.writeVec3(state.position);
  bs.writeRawQuat(toWireQuat(r));
  bs.writeVec3(v);
  bs.writeVec3({ x: clampAxis(t.x), y: clampAxis(t.y), z: clampAxis(t.z) });
  return bs.toBytes();
}

/**
 * The seat we ride as a PASSENGER (packet 211 at InCarRate, REPLACING foot
 * sync like driving does — M5-10). REQUIRED while seated: open.mp's foot
 * handler sets PlayerState_OnFoot unconditionally, so a 207 from a seated
 * passenger un-seats us server-side (the script sees PASSENGER -> ONFOOT and
 * every other client sees us standing beside the car). The server accepts
 * only seats 1..N of the model (`vehicle.cpp updateFromPassengerSync`; seat 0
 * = the driver's, rejected by `player_pool.hpp PlayerPassengerSyncHandler`).
 */
export interface LocalPassengerState {
  /** Client-local RPC164 lifetime; never encoded. Omit only for legacy callers. */
  streamGeneration?: number;
  /** Server vehicle id (must be streamed in for us). */
  vehicleId: number;
  /** SA-MP seat index 1..N (never 0 — drivers stream packet 200). */
  seat: number;
  /** Our position (the seat's world position — the server copies the car's). */
  position: { x: number; y: number; z: number };
  /** Drive-by aiming out of the window (bit 6 of the wire union). */
  driveBy?: boolean;
  /** Cuffed special action (bit 7). */
  cuffed?: boolean;
  /** SA weapon id in hand (6 bits — the server drops the packet for ids without a slot). */
  weapon?: number;
  /** 0-3 (1 = YES, 2 = NO, 3 = CTRL_BACK on the server's key view). */
  additionalKey?: number;
  health?: number;
  armour?: number;
  leftRight?: number;
  upDown?: number;
  keys?: number;
}

/**
 * The packet 211 `DriveBySeatAdditionalKeyWeapon` union (SDK vehicles.hpp
 * `VehiclePassengerSyncPacket`, bitfields low to high): bits 0-5 SeatID, bit 6
 * DriveBy, bit 7 Cuffed, bits 8-13 WeaponID, bits 14-15 AdditionalKey — the
 * exact inverse of `mp-sync/incoming-passenger.ts` `passengerSeatId` /
 * `passengerDriveBy`.
 */
export function packPassengerUnion(state: Pick<LocalPassengerState, "seat" | "driveBy" | "cuffed" | "weapon" | "additionalKey">): number {
  return (
    ((state.seat & 0x3f) |
      ((state.driveBy ? 1 : 0) << 6) |
      ((state.cuffed ? 1 : 0) << 7) |
      (((state.weapon ?? 0) & 0x3f) << 8) |
      (((state.additionalKey ?? 0) & 0x3) << 14)) &
    0xffff
  );
}

/**
 * Compose the passenger-sync packet body (client->server form, packet 211).
 * Field order = open.mp vehicle.hpp `PlayerPassengerSync::read` (the frozen
 * codec's decode): `u16 VehicleID, u16 DriveBySeatAdditionalKeyWeapon, u8
 * health, u8 armour` (two RAW bytes — `readCompressedPercentPair` on the
 * client->server leg reads two bytes; the nibble-packed form is the server's
 * write), `u16 LeftRight, u16 UpDown, u16 Keys, vec3 Position` (`readPosVEC3`
 * = three raw floats + the sanity range).
 */
export function encodePassengerSync(state: LocalPassengerState): Uint8Array {
  const bs = new BitStream();
  bs.writeU16(state.vehicleId);
  bs.writeU16(packPassengerUnion(state));
  bs.writeU8(Math.max(0, Math.min(100, Math.trunc(state.health ?? 100))));
  bs.writeU8(Math.max(0, Math.min(100, Math.trunc(state.armour ?? 0))));
  bs.writeU16(state.leftRight ?? 0);
  bs.writeU16(state.upDown ?? 0);
  bs.writeU16(state.keys ?? 0);
  bs.writeVec3(state.position);
  return bs.toBytes();
}

/**
 * RPC 136 VehicleDeath body (client->server: `u16 VehicleID` — the frozen
 * codec's decode IS the server's read, vehicles_impl.hpp VehicleDeathHandler).
 * The vanilla client reports its exploded vehicle this way; the server marks
 * it dead and fires OnVehicleDeath once nobody occupies it, then respawns it.
 */
export function encodeVehicleDeath(vehicleId: number): Uint8Array {
  const bs = new BitStream();
  bs.writeU16(vehicleId);
  return bs.toBytes();
}

/**
 * Local aim/weapon task state pushed while aiming or reloading (packet 203 at
 * WeaponRate; `null` stops the aim loop). All vectors are GTA Z-up.
 */
export interface LocalAimState {
  /** SA camera mode (eCamMode): 4 = follow ped, 53 = weapon aim, 7 = sniper. */
  camMode: number;
  /** Normalized camera look direction. */
  camFront: { x: number; y: number; z: number };
  /** Camera position. */
  camPos: { x: number; y: number; z: number };
  /** Z height the aim converges at (the vanilla client's aim-lock Z). */
  aimZ: number;
  /** Low 6 bits camera zoom; high 2 bits: 0 no bullets, 1 last bullet, 2 more bullets, 3 reload. */
  zoomWeaponState: number;
  /** Aspect ratio x100 as u8 (16:9 -> 178, 4:3 -> 133). */
  aspectRatio: number;
}

/**
 * One fired round (packet 206, sent per shot — never on a timer). All vectors
 * are GTA Z-up.
 */
export interface LocalBulletShot {
  /** PlayerBulletHitType: 0 = none/world, 1 = player, 2 = vehicle, 3 = object. */
  hitType: number;
  /** Hit player/vehicle/object server id (0 when hitType = 0). */
  hitId: number;
  /** Muzzle position. */
  origin: { x: number; y: number; z: number };
  /** Where the ray landed (for hitType 0: a point along the ray). */
  hitPos: { x: number; y: number; z: number };
  /**
   * Vanilla semantics: hitType 0 = the normalized shot direction; hitType 1 =
   * the hit point offset from the target entity's native GTA root translation
   * (its entity position, not an AABB or geometric center); others = zero.
   */
  offset: { x: number; y: number; z: number };
  /** SA-MP weapon id (22 pistol, 24 deagle, 29 MP5 …). */
  weapon: number;
}

/**
 * Compose the aim sync packet body (client->server form, packet 203). Field
 * order mirrors `PlayerAimSyncCodec.decode` 1:1 (the server's read):
 * u8 camMode, vec3 camFront, vec3 camPos, f32 aimZ, u8 zoom/wepState, u8 aspect.
 */
export function encodeAimSync(state: LocalAimState): Uint8Array {
  const bs = new BitStream();
  bs.writeU8(state.camMode);
  bs.writeVec3(state.camFront);
  bs.writeVec3(state.camPos);
  bs.writeF32(state.aimZ);
  bs.writeU8(state.zoomWeaponState);
  bs.writeU8(state.aspectRatio);
  return bs.toBytes();
}

/**
 * Compose the bullet sync packet body (client->server form, packet 206). Field
 * order mirrors `PlayerBulletSyncCodec.decode` 1:1 (the server's read):
 * u8 hitType, u16 hitId, vec3 origin, vec3 hitPos, vec3 offset, u8 weapon.
 */
export function encodeBulletSync(shot: LocalBulletShot): Uint8Array {
  const bs = new BitStream();
  bs.writeU8(shot.hitType);
  bs.writeU16(shot.hitId);
  bs.writeVec3(shot.origin);
  bs.writeVec3(shot.hitPos);
  bs.writeVec3(shot.offset);
  bs.writeU8(shot.weapon);
  return bs.toBytes();
}

/**
 * RPC 115 OnPlayerGiveTakeDamage body (client->server; the frozen codec ships
 * the server's read only): `bit Taking, u16 PlayerID, f32 Damage, u32 WeaponID,
 * u32 Bodypart` — open.mp core.hpp `OnPlayerGiveTakeDamage::read`.
 */
export function encodeGiveTakeDamage(report: DamageReport): Uint8Array {
  const bs = new BitStream();
  bs.writeBit(report.taking);
  bs.writeU16(report.playerId);
  bs.writeF32(report.damage);
  bs.writeU32(report.weaponId);
  bs.writeU32(report.bodypart);
  return bs.toBytes();
}

/** RPC 26 OnPlayerEnterVehicle body (client->server): `u16 VehicleID, u8 Passenger`. */
export function encodeEnterVehicle(vehicleId: number, passenger: boolean): Uint8Array {
  const bs = new BitStream();
  bs.writeU16(vehicleId);
  bs.writeU8(passenger ? 1 : 0);
  return bs.toBytes();
}

/** RPC 154 OnPlayerExitVehicle body (client->server): `u16 VehicleID`. */
export function encodeExitVehicle(vehicleId: number): Uint8Array {
  const bs = new BitStream();
  bs.writeU16(vehicleId);
  return bs.toBytes();
}

/**
 * Packet 204 PlayerWeaponsUpdate body (client->server; the frozen codec ships
 * the server's read only): `u16 TargetPlayer, u16 TargetActor, [u8 slot, u8
 * id, u16 ammo]*` — open.mp core.hpp `PlayerWeaponsUpdate::read` loops while
 * bytes remain (<= MAX_WEAPON_SLOTS entries) and REJECTS the whole packet on a
 * slot >= 13, so out-of-range slots are dropped here and the list is capped.
 * 0xFFFF = no target ({@link NO_TARGET}).
 */
export function encodeWeaponsUpdate(update: WeaponSlotsUpdate): Uint8Array {
  const bs = new BitStream();
  bs.writeU16(update.targetPlayer);
  bs.writeU16(update.targetActor);
  const slots = update.slots.filter((entry) => entry.slot >= 0 && entry.slot < MAX_WEAPON_SLOTS).slice(0, MAX_WEAPON_SLOTS);
  for (const entry of slots) {
    bs.writeU8(entry.slot);
    bs.writeU8(entry.id);
    bs.writeU16(entry.ammo);
  }
  return bs.toBytes();
}

/**
 * Packet 212 PlayerSpectatorSync body (client->server form, PLAIN fields —
 * core.hpp `PlayerSpectatorSync::read`: `u16 LeftRight, u16 UpDown, u16 Keys,
 * vec3 Position` where the position read is `readPosVEC3` = three raw floats
 * plus the |x|,|y| < 20000 / -1000 < z < 200000 sanity range; the bit-flagged
 * compressed form is the SERVER's write only). Sent INSTEAD of 207/200 while
 * spectating (the 207 handler would flip the server state back to OnFoot).
 */
export function encodeSpectatorSync(state: LocalPlayerState): Uint8Array {
  const bs = new BitStream();
  bs.writeU16(state.leftRight ?? 0);
  bs.writeU16(state.upDown ?? 0);
  bs.writeU16(state.keys ?? 0);
  bs.writeVec3(state.position);
  return bs.toBytes();
}

export class SampSession {
  state: SessionState = "idle";
  /** Filled from RPC 139. */
  init: PlayerInit | null = null;
  /**
   * Filled from the class-selection response (RPC 128) and REPLACED by RPC 68
   * SetSpawnInfo (M5-10) — the next respawn's skin/position/heading, which the
   * fallback foot state streams until the game's first push. `zAngle` is in
   * DEGREES — the wire unit of every SA-MP heading (PlayerRequestClassResponse
   * ZAngle 269.14 for the derby's 269.1425, StreamInVehicle Angle 324.5 —
   * verified live); {@link quatFromZAngle} converts.
   */
  classSpawn: { model: number; position: { x: number; y: number; z: number }; zAngle: number } | null = null;
  players = new Map<number, RemotePlayer>();
  /** Server vehicles currently streamed in for us (RPC 164/165 StreamIn/OutVehicle). */
  vehicles = new Map<number, RemoteVehicle>();
  private vehicleStreamGeneration = 0;
  /** Server-forced local seating (RPC 70 PutPlayerInVehicle / RPC 71 remove). */
  localSeating: LocalSeating | null = null;
  lastDeniedReason: number | null = null;
  /** Every state change, for console debugging (ring-buffered: the last {@link LOG_RING_SIZE} lines). */
  log: string[] = new RingLog();
  /** Auto-mode retry after a denied spawn (see {@link SampSessionConfig.spawnRetryMs}). */
  private spawnRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private spawnRetries = 0;
  private life = 0;
  /** Our own skin (RPC 153 SetPlayerSkin for OUR id — not pooled; undefined until the script sets one). */
  private selfSkinValue: number | undefined;
  /** Creation time of each client-local death drop (the TTL / cap bookkeeping). */
  private readonly deathDropCreatedAt = new Map<number, number>();

  /**
   * The throttle-immune send loops (port ping-pong self-scheduling, see
   * {@link PortRateLoop}): the browser gate proved the old setInterval
   * instances freeze when the OWNING PAGE hides (the outgoing sync stream
   * stopped dead — samp-web/docs/NATIVE_EVIDENCE.md#melee-victim-native-2026-10-27), while
   * MessageChannel fires survive. Cadence math is unchanged.
   */
  private readonly syncLoop: PortRateLoop;
  private readonly aimLoop: PortRateLoop;
  private localState: LocalPlayerState | null = null;
  /** Non-null while the player aims: packet 203 flows at WeaponRate. */
  private aimState: LocalAimState | null = null;
  /** Availability belongs to the input source, not a connection/life; stop/start preserves it. */
  private inputAvailable = true;
  private lastAimState: LocalAimState | null = null;
  /** Non-null while the local player drives: packet 200 replaces packet 207. */
  private vehicleState: LocalVehicleState | null = null;
  private pendingVehiclePartDamage: Array<{ vehicleId: number; streamGeneration: number; part: string; state: number; revision: number }> = [];
  /** One-shot announcements awaiting their matching ordinary state transition. */
  private explicitVehicleEnter: { vehicleId: number; passenger: boolean } | null = null;
  private explicitVehicleExit: number | null = null;
  /** RPC71 revocation outlives the renderer's asynchronous leave animation. */
  private readonly revokedVehicleStreams = new Set<number>();
  /** Non-null while we simulate a driverless streamed car: packet 209 replaces packet 207. */
  private unoccupiedState: LocalUnoccupiedVehicleState | null = null;
  /** Non-null while we drive a cab with a linked trailer: packet 210 rides WITH the cab's 200. */
  private trailerState: LocalTrailerState | null = null;
  /** Non-null while we ride as a PASSENGER: packet 211 replaces packet 207 (M5-10, see {@link setPassengerState}). */
  private passengerState: LocalPassengerState | null = null;
  // --- M5-10 (session half B): vehicle events, actors, world additions ---
  private vehicleEventCbs: Array<(event: VehicleEvent) => void> = [];
  private actorCbs: Array<(event: ActorEvent) => void> = [];
  /** Script actors shown to us (RPC 171; 172 removes), keyed by ActorID. */
  private readonly actorsValue = new Map<number, TrackedActor>();
  /** Every RPC 43 RemoveBuildingForPlayer received (the renderer's removal list — never replayed by the server). */
  private readonly removedBuildingsValue: RemoveBuildingForPlayer[] = [];
  /** RPC 84 per `objectId:materialId`; dropped with the object (RPC 47). */
  private readonly objectMaterialsValue = new Map<string, SetPlayerObjectMaterial>();
  /** RPC 75 per ObjectID (an object riding a player); dropped with the object (RPC 47). */
  private readonly objectAttachmentsValue = new Map<number, AttachObjectToPlayer>();
  /** RPC 113 per `playerId:index` (Create=true); removed on Create=false and on the player's quit. */
  private readonly attachedObjectsValue = new Map<string, SetPlayerAttachedObject>();
  /** Cab id -> linked trailer id (RPC 148 attach / 149 detach). */
  private readonly trailerLinksValue = new Map<number, number>();
  /** Our script-forced special action (RPC 88; 0 = none). */
  private specialActionValue = 0;
  /**
   * RPC 53 attribution: last accepted positive taking report in game-validation
   * mode, otherwise the legacy last relayed shot that targeted us.
   */
  private lastDamage: { shooterId: number; weapon: number } | null = null;
  /** Health-based death latch: armed once a living (>0) health is pushed after spawn. */
  private deathArmed = false;
  private deathTimer: ReturnType<typeof setTimeout> | null = null;
  private remoteUpdateCbs: Array<(update: RemoteUpdate) => void> = [];
  private worldEventCbs: Array<(event: WorldEvent) => void> = [];
  private textdrawCbs: Array<(event: TextdrawEvent) => void> = [];
  /** Keys ({@link textdrawKey}) of the shown textdraws whose RPC 134 carried the Selectable flag. */
  private readonly selectableTextdraws = new Set<string>();
  private textdrawSelectValue: TrackedTextdrawSelect | null = null;
  private textdrawSelectCbs: Array<(event: TextdrawSelectEvent) => void> = [];
  /** Menus the server initialised for us (RPC 76), by wire id; cleared on PlayerInit / stop(). */
  private readonly menuPool = new Map<number, TrackedMenu>();
  /** Id of the menu RPC 77 is showing; null = none (hide / select / exit / reset clear it). */
  private activeMenuId: number | null = null;
  private menuCbs: Array<(event: MenuEvent) => void> = [];
  /** Global player markers from the last packet 208 (only `streamMarker` entries; replaced per packet). */
  private readonly playerMarkersValue = new Map<number, TrackedPlayerMarker>();
  private playerMarkerCbs: Array<(event: PlayerMarkersEvent) => void> = [];
  private chatCbs: Array<(message: ChatMessage) => void> = [];
  private vehicleStreamInCbs: Array<(vehicle: RemoteVehicle) => void> = [];
  private vehicleStreamOutCbs: Array<(vehicleId: number) => void> = [];
  private localSeatingCbs: Array<(seating: LocalSeating | null) => void> = [];
  /** Scoreboard poll (RPC 155 request); armed once spawned, stopped by stop(). */
  private readonly scoresLoop: PortRateLoop;
  /** Our own score/ping from RPC 155 (the pool only ever holds OTHER players). */
  private selfScores: { score: number; ping: number } | null = null;
  /** Our own colour (RPC 153 for ourselves — not pooled, so it lands here). */
  private selfColor: number | undefined;
  private boardCbs: Array<() => void> = [];
  /**
   * The dialog the server last showed us (RPC 61; ID -1 closes it). Replaced
   * wholesale by the next RPC 61 — vanilla has no stacking. Cleared again once
   * we answer it (RPC 62) or the server hides it.
   */
  private currentDialogValue: ShowDialog | null = null;
  /** The wire (undecoded) body of each shown dialog: a list answer returns the row's own bytes (see {@link listRowWireText}). */
  private readonly dialogWireBodies = new WeakMap<ShowDialog, string>();
  private dialogCbs: Array<(dialog: ShowDialog | null) => void> = [];
  /**
   * The last class-selection reply (RPC 128) with its requested id. Null until
   * the first response lands — the session always requests class 0 right after
   * PlayerInit, so from then on this is the selection panel's data source.
   */
  private currentClassInfoValue: ClassInfo | null = null;
  private classInfoCbs: Array<(info: ClassInfo) => void> = [];
  /** The class id of the last outgoing PlayerRequestClass — pairs RPC 128 responses with requests. */
  private lastRequestedClass = 0;
  /**
   * The running money total (server->client only: RPC 18 GivePlayerMoney ADDS
   * its i32 — negative works — and RPC 20 ResetPlayerMoney zeroes it; the
   * vanilla client has no other way in). Kept RAW: the model may go negative;
   * the view clamps at 0 for display like vanilla.
   */
  private moneyValue = 0;
  private moneyCbs: Array<(total: number) => void> = [];
  /**
   * Pickups currently spawned for us, keyed by their CLIENT-mapped id (the
   * RPC 95 `PickupID`; re-sent ids replace, RPC 63 removes — mirroring how
   * open.mp restreams pickups).
   */
  private readonly pickupsValue = new Map<number, TrackedPickup>();
  private playerEffectCbs: Array<(effect: PlayerEffect) => void> = [];
  /**
   * Server-authoritative health/armour (RPC 14/66, absolute f32). They ride
   * the outgoing foot sync until the game pushes its own CHANGED value — the
   * effect event tells the game, whose next push then replaces the override
   * (vanilla applies the same way: the RPC writes the ped's health).
   */
  private serverHealth: number | null = null;
  private serverArmour: number | null = null;
  /** The game-side health/armour as of the last {@link setLocalState} push. */
  private pushedHealth: number | undefined;
  private pushedArmour: number | undefined;
  /**
   * Server-owned environment (M5): raw SA weather id (0-45), world time as
   * minutes since midnight, current interior id, gravity. Seeded from the RPC
   * 139 welcome burst, updated by RPCs 152/94/29/156/146; changes fan out on
   * {@link onWorldState} (the money precedent: init seeds, later RPCs update).
   */
  private weatherValue = 0;
  private worldTimeValue = 0; // minutes since midnight
  private interiorValue = 0;
  private reportInteriorChanges = false;
  private gravityValue = 0.008; // SA default
  /**
   * The last server teleport (RPC 12/13), not yet consumed by the game. Rides
   * the outgoing foot sync like the vitals override; cleared once the game's
   * own push lands within {@link SERVER_POSITION_EPSILON} of it.
   */
  private serverPosition: { x: number; y: number; z: number } | null = null;
  private worldStateCbs: Array<(state: WorldStateEvent) => void> = [];
  /**
   * World markers (M5-8), all keyed like their wire ids: text labels by RAW id
   * (per-player namespace = pool-relative + {@link TEXT_LABEL_POOL_SIZE}), gang
   * zones + map icons by their client-mapped ids. Checkpoints are singletons.
   */
  private readonly textLabelsValue = new Map<number, PlayerShowTextLabel>();
  private textLabelCbs: Array<(event: TextLabelEvent) => void> = [];
  private readonly gangZonesValue = new Map<number, TrackedGangZone>();
  private gangZoneCbs: Array<(event: GangZoneEvent) => void> = [];
  private checkpointValue: SetCheckpoint | null = null;
  private raceCheckpointValue: SetRaceCheckpoint | null = null;
  private checkpointCbs: Array<(event: CheckpointEvent) => void> = [];
  private readonly mapIconsValue = new Map<number, SetPlayerMapIcon>();
  private mapIconCbs: Array<(event: MapIconEvent) => void> = [];
  /**
   * Client-local corpse money drops (see {@link DeathDrop}) + the last synced
   * position of every remote player (foot/vehicle/passenger updates) — the
   * corpse spot when RPC 166 arrives.
   */
  private readonly deathDropsValue = new Map<number, DeathDrop>();
  private nextDeathDropId = 1;
  private readonly lastRemotePositions = new Map<number, { x: number; y: number; z: number }>();
  // --- M5-10 (session half A) -------------------------------------------
  /**
   * The last scripted facing angle (RPC 19, DEGREES) not yet consumed by the
   * game: its quaternion rides the outgoing foot sync like the RPC 12/13
   * position override; cleared once the game pushes a heading within
   * {@link SERVER_FACING_EPSILON_DEG} of it.
   */
  private serverFacingAngle: number | null = null;
  private serverRotation: { x: number; y: number; z: number; w: number } | null = null;
  /** Our drunk level (RPC 35) — packet 205 PlayerStatsSync carries it from then on. */
  private drunkLevelValue = 0;
  /** Our wanted level (RPC 133). */
  private wantedLevelValue = 0;
  /** RPC 15 TogglePlayerControllable (true until the script freezes us). */
  private controllableValue = true;
  /**
   * RPC 74 ForcePlayerClassSelection armed: the NEXT respawn (after wasted or
   * leaving spectate) re-enters class selection instead of re-requesting spawn
   * directly (the vanilla client shows the selection screen again).
   */
  private forceClassSelectionPending = false;
  /** Our own name/team (RPC 11 / 69 for our id — not pooled, so they land here). */
  private selfNameValue: string;
  private selfTeamValue: number | undefined;
  private gameTextCbs: Array<(event: GameTextEvent) => void> = [];
  private soundCbs: Array<(event: SoundEvent) => void> = [];
  private cameraValue: TrackedCamera = emptyCamera();
  private cameraCbs: Array<(event: CameraEvent) => void> = [];
  private deathMessageCbs: Array<(event: DeathMessageEvent) => void> = [];
  private chatBubbleCbs: Array<(event: ChatBubbleEvent) => void> = [];
  private animationCbs: Array<(event: AnimationEvent) => void> = [];
  private readonly fightingStyles = new Map<number, number>();
  private audioStreamCbs: Array<(event: AudioStreamEvent) => void> = [];
  /** Spectate state (RPC 124/126/127): while enabled the loop streams packet 212 instead of 207/200. */
  private spectateValue: TrackedSpectate = { enabled: false, target: null };
  private spectateCbs: Array<(event: SpectateEvent) => void> = [];
  /** More server-owned environment (M5-10): virtual world, world bounds, HUD clock, widescreen. */
  private virtualWorldValue = 0;
  private worldBoundsValue: Vector4 = { ...DEFAULT_WORLD_BOUNDS };
  private clockShownValue = false;
  private widescreenValue = false;
  /** Packet 204 cadence: the last sent slot-set signature + time, and a deferred resend. */
  private weaponSlotsSig = "";
  private weaponSlotsSentAt = 0;
  private pendingWeaponSlots: WeaponSlotsUpdate | null = null;
  private weaponsTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * RPC 103 ClientCheck bookkeeping (honest-answer policy,
   * samp-web/docs/HISTORY.md#clientcheck-2026-10-28). `unanswered` counts challenges we
   * deliberately do NOT answer — native-memory/entity-flags are native
   * process structures we cannot checksum truthfully, vanilla-guard and
   * unknown-type are the vanilla handler's own silent skips, malformed is a
   * short body.
   */
  readonly clientCheckStats: ClientCheckStats = {
    received: 0,
    replied: 0,
    unanswered: 0,
    byReason: {
      malformed: 0,
      "vanilla-guard": 0,
      "native-memory": 0,
      "entity-flags": 0,
      "unknown-type": 0,
    } as Record<ClientCheckSkipReason, number>,
  };
  /** Uptime anchor for the 0x48 timing answer (our RakNet::GetTime analog). */
  private readonly networkingStartedAtMs: number;

  /** Inbound wire string -> text under this session's {@link SampSessionConfig.textEncoding}. */
  private readonly fromWire = (wire: string): string => fromWireString(wire, this.textEncoding);

  private get textEncoding(): TextEncoding {
    return this.config.textEncoding ?? "auto";
  }

  /** Object-material text (type Text) is wire bytes; TXD/texture names are ASCII asset names and stay raw. */
  private readonly materialFromWire = (material: ObjectMaterialData): ObjectMaterialData =>
    material.type === ObjectMaterialType.Text ? { ...material, textOrTXD: this.fromWire(material.textOrTXD) } : material;

  constructor(
    private readonly wire: SampWire,
    private readonly config: SampSessionConfig,
  ) {
    this.selfNameValue = config.name;
    // Arrow wrapper, like port-rate-loop's clock default: a bare `performance.now`
    // reference loses its receiver (Node throws ERR_INVALID_THIS).
    this.networkingStartedAtMs = (config.loopClock ?? (() => performance.now()))();
    const loopChannel = config.makeLoopChannel ?? defaultLoopChannel;
    const loopNow = config.loopClock;
    this.syncLoop = new PortRateLoop(loopChannel(), () => this.sendSyncPass(), { now: loopNow });
    this.aimLoop = new PortRateLoop(
      loopChannel(),
      () => {
        if (this.aimState === null) return false;
        this.sendAimSync(this.aimState);
        return true;
      },
      { now: loopNow },
    );
    this.scoresLoop = new PortRateLoop(
      loopChannel(),
      () => {
        this.wire.sendRpc(RPC.OnPlayerRequestScoresAndPings, new Uint8Array(0));
        return true;
      },
      { now: loopNow },
    );
    wire.onRpc((id, body) => this.handleRpc(id, body));
    wire.onPacket((id, body) => this.handlePacket(id, body));
  }

  /** Last received style for this player lifetime; null before it is known or after retirement. */
  fightingStyleOf(playerId: number): number | null {
    return this.fightingStyles.get(playerId) ?? null;
  }

  private retireFightingStyle(playerId: number): void {
    if (this.fightingStyles.delete(playerId))
      this.emitPlayerEffect({ kind: "fightingStyle", playerId, style: null });
  }

  /** Begin the SAMP flow (RakNet must already be connected). */
  start(): void {
    this.reportInteriorChanges = false;
    this.setState("connecting");
    this.wire.sendRpc(RPC.PlayerConnect, encodePlayerConnect(this.config));
  }

  /** Atomically release held intent without changing physics, vitals, seating or life. */
  setInputAvailable(available: boolean): void {
    if (available === this.inputAvailable) return;
    this.inputAvailable = available;
    if (available) return; // no old cache/timer/action replay on resume
    const neutral = neutralizeCachedInput({
      localState: this.localState, vehicleState: this.vehicleState,
      passengerState: this.passengerState, aimState: this.aimState ?? this.lastAimState,
    });
    this.localState = neutral.localState;
    this.vehicleState = neutral.vehicleState;
    this.passengerState = neutral.passengerState;
    this.aimState = null;
    this.lastAimState = null;
    this.restartAimLoop();
    if (neutral.aimRelease !== null && this.state === "spawned")
      this.wire.sendPacket(PACKET.PlayerAimSync, encodeAimSync(neutral.aimRelease));
  }

  private reconcilePushedVitals(health: number | undefined, armour: number | undefined): void {
    if (health !== undefined && health !== this.pushedHealth) this.serverHealth = null;
    if (armour !== undefined && armour !== this.pushedArmour) this.serverArmour = null;
    // Effects can publish only foot state while seated and rendering is stopped.
    // Keep every live primary cache on the same accepted scalar values, without
    // changing physical state or mutating snapshots owned by the renderer.
    if (health !== undefined) this.pushedHealth = health;
    if (armour !== undefined) this.pushedArmour = armour;
    const vitals = { ...(health === undefined ? {} : { health }), ...(armour === undefined ? {} : { armour }) };
    if (this.localState !== null) this.localState = { ...this.localState, ...vitals };
    if (this.passengerState !== null) this.passengerState = { ...this.passengerState, ...vitals };
    if (this.vehicleState !== null) this.vehicleState = {
      ...this.vehicleState,
      ...(health === undefined ? {} : { playerHealth: health }),
      ...(armour === undefined ? {} : { playerArmour: armour }),
    };
  }

  /** The game loop pushes the local player state; sent at OnFootRate cadence. */
  setLocalState(state: LocalPlayerState): void {
    if (!this.inputAvailable)
      state = neutralizeCachedInput({ localState: state, vehicleState: null, passengerState: null, aimState: null }).localState!;
    this.reconcilePushedVitals(state.health, state.armour);
    // A server teleport (RPC 12/13) is consumed once the game pushes a
    // position ON it (the renderer teleported the player — distance, not
    // change: the ordinary walk-along push changes every frame without ever
    // reaching the server's spot).
    if (this.serverPosition !== null) {
      const p = state.position;
      const distance = Math.hypot(
        p.x - this.serverPosition.x,
        p.y - this.serverPosition.y,
        p.z - this.serverPosition.z,
      );
      if (distance <= SERVER_POSITION_EPSILON) {
        this.serverPosition = null;
      }
    }
    // A scripted facing angle (RPC 19) is consumed the same way: once the
    // game's pushed heading lands within SERVER_FACING_EPSILON_DEG of it (the
    // renderer turned the ped), its own rotation takes over.
    if (this.serverFacingAngle !== null && state.rotation !== undefined) {
      const pushed = headingDegreesOf(state.rotation);
      const delta = Math.abs((((pushed - this.serverFacingAngle) % 360) + 540) % 360 - 180);
      if (delta <= SERVER_FACING_EPSILON_DEG) {
        this.serverFacingAngle = null;
        this.serverRotation = null;
      }
    }
    this.localState = state;
    this.watchHealth(state.health);
    this.claimDeathDrops(state.position);
  }

  /**
   * The game loop pushes the aim state while the player holds aim (packet 203
   * flows at WeaponRate like the vanilla client); `null` stops the aim loop.
   */
  setAimState(state: LocalAimState | null): void {
    if (!this.inputAvailable) state = null;
    const previous = this.aimState;
    this.aimState = state;
    // Re-arm the WeaponRate timer only when aiming starts/stops: the loop
    // reads the latest state each tick, and a per-frame restart would starve it.
    if ((previous === null) !== (state === null)) {
      this.restartAimLoop();
    }
  }

  /** Send one aim sync packet (no-op before spawn — e.g. while offline). */
  sendAimSync(state: LocalAimState): void {
    if (this.state !== "spawned") {
      return;
    }
    const published = this.inputAvailable ? state : { ...state, camMode: 4 };
    this.lastAimState = this.inputAvailable ? structuredClone(state) : null;
    this.wire.sendPacket(PACKET.PlayerAimSync, encodeAimSync(published));
  }

  /** Send one bullet sync packet per shot (no-op before spawn — e.g. while offline). */
  sendBulletSync(shot: LocalBulletShot): void {
    if (this.state !== "spawned" || !this.inputAvailable) {
      return;
    }
    this.wire.sendPacket(PACKET.PlayerBulletSync, encodeBulletSync(shot));
  }

  /**
   * Report walking onto a server pickup (RPC 131 OnPlayerPickUpPickup, body
   * `[PickupID i32]` — the frozen codec ships the server's read only, so the
   * client->server body is composed here like every other). The id MUST be the
   * CLIENT-mapped one from RPC 95: the server maps it back through
   * `fromClientID` (pickups_main.cpp) and silently drops anything else.
   * No-op before spawn — e.g. while offline.
   */
  sendPickUp(pickupId: number): void {
    if (this.state !== "spawned") {
      return;
    }
    const bs = new BitStream();
    bs.writeI32(pickupId);
    this.wire.sendRpc(RPC.OnPlayerPickUpPickup, bs.toBytes());
    this.log.push(`pickup ${pickupId} reported`);
  }

  /** Clear prior hit attribution before an explicitly unattributed local death.
   * [JUDGEMENT] RPC 53 then uses unknown reason 0xff and no killer; no damage RPC is sent. */
  clearDeathAttribution(): void {
    this.lastDamage = null;
  }

  /** Report RPC 115 damage; with acceptedHitAttribution, call before lethal health. */
  reportDamage(report: DamageReport): void {
    if (this.state !== "spawned" || !Number.isFinite(report.damage) || report.damage < 0) {
      return;
    }
    if (
      this.config.acceptedHitAttribution && report.taking && report.damage > 0 &&
      Number.isInteger(report.playerId) && report.playerId >= 0 &&
      (report.playerId < NO_KILLER || (report.playerId === NO_KILLER && (report.weaponId === 51 || report.weaponId === 53 || report.weaponId === 54))) &&
      Number.isInteger(report.weaponId) && report.weaponId >= 0 && report.weaponId <= 255 &&
      Number.isInteger(report.bodypart) && report.bodypart >= 3 && report.bodypart <= 9
    ) {
      this.lastDamage = { shooterId: report.playerId, weapon: report.weaponId };
    }
    this.wire.sendRpc(RPC.OnPlayerGiveTakeDamage, encodeGiveTakeDamage(report));
    this.log.push(`damage ${report.taking ? "taken from" : "given to"} ${report.playerId}: ${report.damage} w${report.weaponId}`);
  }

  /**
   * Announce the START of entering a vehicle (RPC 26 OnPlayerEnterVehicle —
   * M5-10): the server fires OnPlayerEnterVehicle and broadcasts EnterVehicle
   * to streamers (vehicles_impl.hpp). The seat change itself still comes from
   * the sync packets (200 = driver, 211 = passenger). Spawned only.
   */
  sendEnterVehicle(vehicleId: number, passenger: boolean): void {
    if (this.state !== "spawned" || !this.inputAvailable) {
      return;
    }
    // A new attempt cannot inherit an exit/entry suppression from an older ride.
    this.clearVehicleAnnouncements();
    this.revokedVehicleStreams.delete(vehicleId);
    this.wire.sendRpc(RPC.OnPlayerEnterVehicle, encodeEnterVehicle(vehicleId, passenger));
    this.explicitVehicleEnter = { vehicleId, passenger };
    this.log.push(`enter vehicle ${vehicleId}${passenger ? " (passenger)" : ""} announced`);
  }

  /** Announce the START of leaving a vehicle (RPC 154 OnPlayerExitVehicle — M5-10). Spawned only. */
  sendExitVehicle(vehicleId: number): void {
    if (this.state !== "spawned" || !this.inputAvailable || this.revokedVehicleStreams.has(vehicleId)) {
      return;
    }
    // Explicit accepted retries (for example an obstructed doorway) still announce.
    this.wire.sendRpc(RPC.OnPlayerExitVehicle, encodeExitVehicle(vehicleId));
    this.explicitVehicleExit = vehicleId;
    this.pendingVehiclePartDamage = this.pendingVehiclePartDamage.filter(row => row.vehicleId !== vehicleId);
    this.log.push(`exit vehicle ${vehicleId} announced`);
  }

  /**
   * The game loop pushes the driven vehicle's state while the local player is
   * the driver (packet 200 at InCarRate; foot sync is suppressed). Entering
   * announces RPC 26 (the server still sees us on foot), exiting announces
   * RPC 154 (the server still sees us as driver) — both are what the vanilla
   * client sends around the actual seat/unseat, and the server derives the
   * Driver state itself from the vehicle sync packets. `null` = back on foot.
   */
  setVehicleState(state: LocalVehicleState | null): void {
    if (state !== null && !this.matchesVehicleStream(state)) return;
    if (this.state === "wasted" || this.state === "spawnRequested") {
      // Dead players drive nothing: a stray packet 200 would flip the server's
      // state back to Driver and make it REJECT the respawn request
      // (PlayerRequestSpawnRPCHandler's state check in player_pool.hpp).
      this.vehicleState = null;
      return;
    }
    if (state !== null) {
      if (!this.inputAvailable)
        state = neutralizeCachedInput({ localState: null, vehicleState: state, passengerState: null, aimState: null }).vehicleState!;
      this.reconcilePushedVitals(state.playerHealth, state.playerArmour);
    }
    const previous = this.vehicleState;
    // The renderer pushes null every frame while on foot. Restarting the
    // slower sync interval on each push prevents it from ever sending a 207.
    if (state === null && previous === null) {
      return;
    }
    if (state !== null && previous !== null && state.vehicleId === previous.vehicleId) {
      this.vehicleState = state;
      this.flushPendingVehiclePartDamage();
      // Destruction can kill our ped in this same game update. Publish the
      // ordinary final driver state before watchHealth stops the primary sync
      // loop; otherwise no health-zero 200 could reach the server/passengers.
      // This remains an unreliable packet, with no acknowledgement or retry.
      if (
        this.state === "spawned" && (previous.health ?? 1000) > 0 &&
        state.health !== undefined && Number.isFinite(state.health) && state.health <= 0
      ) {
        this.wire.sendPacket(PACKET.PlayerVehicleSync, encodeVehicleSync(this.withVehicleVitals(state)));
      }
      return; // still driving the same car: nothing to announce
    }
    this.vehicleState = state;
    if (state !== null) this.flushPendingVehiclePartDamage();
    if (state !== null) {
      // Driving takes over from any passenger seat (the tick sends ONE primary
      // sync), and a pending server teleport (RPC 12/13 — the derby's forced
      // re-seat sends one on every PutPlayerInVehicle) is dropped: it would
      // otherwise stay armed through the whole drive and ride the first 207
      // after exiting, snapping the server's view back to the old spot.
      this.passengerState = null;
      this.serverPosition = null;
    }
    if (this.state !== "spawned") {
      return; // nothing to announce before the sync loop exists
    }
    if (previous !== null && this.inputAvailable && this.explicitVehicleExit !== previous.vehicleId) {
      // Leaving the old car while the server still counts us as its driver.
      const bs = new BitStream();
      bs.writeU16(previous.vehicleId);
      this.wire.sendRpc(RPC.ExitVehicle, bs.toBytes());
      this.log.push(`exit vehicle ${previous.vehicleId}`);
    }
    this.explicitVehicleExit = null;
    if (state !== null && this.inputAvailable && !(this.explicitVehicleEnter?.vehicleId === state.vehicleId && !this.explicitVehicleEnter.passenger)) {
      // Entering while the server still sees us on foot (drive sync follows).
      const bs = new BitStream();
      bs.writeU16(state.vehicleId);
      bs.writeU8(0); // Passenger: driver
      this.wire.sendRpc(RPC.EnterVehicle, bs.toBytes());
      this.log.push(`enter vehicle ${state.vehicleId}`);
    }
    this.explicitVehicleEnter = null;
    this.restartSyncLoop();
  }

  /**
   * The game loop pushes a driverless streamed car we simulate (packet 209 at
   * the sync cadence, alongside the player's primary sync). The vanilla
   * model: the ex-driver / nearest player keeps the car's local physics alive
   * and streams it; the server relays to the car's other streamers and
   * enforces that the sender is the nearest (SeatID 0) — becoming
   * non-nearest just means our updates get dropped. `null` = stop simulating.
   */
  setUnoccupiedVehicleState(state: LocalUnoccupiedVehicleState | null): void {
    if (state !== null && !this.matchesVehicleStream(state)) return;
    // Note: unlike foot/vehicle sync, WASTED players may keep streaming a
    // driverless car (the 209 handler gates only None/Spectating and never
    // flips player state) — the ex-driver's car keeps rolling while they lie
    // dead, exactly like vanilla.
    const previous = this.unoccupiedState;
    this.unoccupiedState = state;
    // Restart the loop on a MODE change only (null <-> car, or another car):
    // the browser pushes this per frame (~16 ms), and re-arming the 30 ms
    // interval on every push would starve it — zero 209s for the whole
    // takeover. The tick reads the latest state anyway.
    if ((previous === null) !== (state === null) || (previous !== null && state !== null && previous.vehicleId !== state.vehicleId)) {
      this.restartSyncLoop();
    }
  }

  /**
   * The game loop pushes the linked trailer's state while we drive the cab
   * (packet 210, sent IN ADDITION to the cab's 200 — the server expects the
   * driver's client to stream the trailer). `null` = stop.
   */
  setTrailerState(state: LocalTrailerState | null): void {
    if (state !== null && !this.matchesVehicleStream(state)) return;
    this.trailerState = state;
  }

  /**
   * The game loop pushes our PASSENGER seat while we ride one (packet 211 at
   * InCarRate, REPLACING foot sync exactly like driving replaces it — see
   * {@link LocalPassengerState} for why a 207 must not leak meanwhile). The
   * renderer pushes it per frame while seated as a passenger (RPC 70 seat > 0
   * or its own enter); `null` = back on foot. The loop re-arms on a MODE change
   * only (null <-> seat, another car) so per-frame pushes never starve it; a
   * seat change in the same car just rides the next tick. RPC 26 with
   * Passenger=1 is announced separately by {@link sendEnterVehicle}. Like
   * driving, a pending server teleport is dropped when the seat is taken.
   */
  setPassengerState(state: LocalPassengerState | null): void {
    if (state !== null && !this.matchesVehicleStream(state)) return;
    if (this.state === "wasted" || this.state === "spawnRequested") {
      this.passengerState = null; // dead players ride nothing (a stray 211 would flip the server's state)
      return;
    }
    if (state !== null) {
      if (!this.inputAvailable)
        state = neutralizeCachedInput({ localState: null, vehicleState: null, passengerState: state, aimState: null }).passengerState!;
      this.reconcilePushedVitals(state.health, state.armour);
    }
    const previous = this.passengerState;
    this.passengerState = state;
    if (state !== null && this.explicitVehicleEnter?.vehicleId === state.vehicleId && this.explicitVehicleEnter.passenger)
      this.explicitVehicleEnter = null;
    if (previous !== null && (state === null || previous.vehicleId !== state.vehicleId) && this.explicitVehicleExit === previous.vehicleId)
      this.explicitVehicleExit = null;
    if (state !== null) {
      this.serverPosition = null;
    }
    if ((previous === null) !== (state === null) || (previous !== null && state !== null && previous.vehicleId !== state.vehicleId)) {
      this.log.push(state === null ? `passenger seat left` : `passenger seat ${state.seat} of vehicle ${state.vehicleId}`);
      this.restartSyncLoop();
    }
  }

  /** The passenger seat currently streamed (null while not a passenger). */
  passengerStateOf(): LocalPassengerState | null {
    return this.passengerState;
  }

  /**
   * Report our vehicle as destroyed (RPC 136 VehicleDeath — M5-10): the
   * server marks it dead when it is streamed in for us and we are its driver
   * (or it has none), fires OnVehicleDeath once it is unoccupied and respawns
   * it after `vehicle_death_respawn_delay` (vehicles_impl.hpp
   * VehicleDeathHandler + onTick). The renderer calls this when the twin's
   * health reaches 0 (its own or a scripted RPC 147). Spawned only.
   */
  reportVehicleDeath(vehicleId: number): void {
    if (this.state !== "spawned") {
      return;
    }
    this.wire.sendRpc(RPC.VehicleDeath, encodeVehicleDeath(vehicleId));
    this.log.push(`vehicle ${vehicleId} death reported`);
  }

  /** Merge a collision's one changed native field into the worker-owned raw status.
   * A worker RPC 106 may have arrived since the renderer observed its previous state;
   * replacing only the impacted field preserves every other server-provided bit.
   */
  reportVehiclePartDamage(vehicleId: number, streamGeneration: number, part: string, state: number, revision: number): void {
    if (this.state !== "spawned" || !this.matchesVehicleStream({ vehicleId, streamGeneration })) return;
    if (this.vehicleState?.vehicleId !== vehicleId) {
      const entering = this.explicitVehicleEnter?.vehicleId === vehicleId && !this.explicitVehicleEnter.passenger;
      const forced = this.localSeating?.vehicleId === vehicleId && this.localSeating.seat === 0;
      if (entering || forced) this.pendingVehiclePartDamage.push({ vehicleId, streamGeneration, part, state, revision });
      return;
    }
    const vehicle = this.vehicles.get(vehicleId);
    if (!vehicle) return;
    const fields: Record<string, ["PanelDamage" | "DoorDamage", number, number]> = {
      bonnet: ["DoorDamage", 0, 7], boot: ["DoorDamage", 8, 7],
      door_lf: ["DoorDamage", 16, 7], door_rf: ["DoorDamage", 24, 7],
      windscreen: ["PanelDamage", 16, 7], bump_front: ["PanelDamage", 20, 7],
      bump_rear: ["PanelDamage", 24, 7],
    };
    const field = fields[part];
    if (!field || !Number.isInteger(state) || state < 0 || state > 4) return;
    const [key, shift, mask] = field;
    const before = vehicle[key] >>> 0;
    const after = ((before & ~(mask << shift)) | (state << shift)) >>> 0;
    vehicle[key] = after;
    const damage = { VehicleID: vehicleId, PanelStatus: vehicle.PanelDamage, DoorStatus: vehicle.DoorDamage,
      LightStatus: vehicle.LightDamage, TyreStatus: vehicle.TyreDamage };
    if (before !== after) this.wire.sendRpc(RPC.SetVehicleDamageStatus, SetVehicleDamageStatusCodec.encode!(damage).toBytes(), "reliable");
    // Ordered worker acknowledgement permits the host to retain newer transitions.
    this.emitVehicleEvent({ type: "damageStatus", data: damage, localDamageAck: { revision, streamGeneration } });
  }

  private flushPendingVehiclePartDamage(): void {
    if (!this.vehicleState) return;
    const pending = this.pendingVehiclePartDamage;
    this.pendingVehiclePartDamage = [];
    for (const row of pending) {
      if (row.vehicleId === this.vehicleState.vehicleId)
        this.reportVehiclePartDamage(row.vehicleId, row.streamGeneration, row.part, row.state, row.revision);
    }
  }

  /** The trailer linked to a cab (RPC 148; null when none/unlinked). */
  trailerOf(cabId: number): number | null {
    return this.trailerLinksValue.get(cabId) ?? null;
  }

  /** Our script-forced special action (RPC 88; 0 = none). Our own pushed state's `specialAction` rides foot sync to others. */
  specialAction(): number {
    return this.specialActionValue;
  }

  /** Remote-player movement (server->client foot/vehicle/passenger sync). Returns an unsubscriber. */
  onRemoteUpdate(cb: (update: RemoteUpdate) => void): () => void {
    this.remoteUpdateCbs.push(cb);
    return () => {
      this.remoteUpdateCbs = this.remoteUpdateCbs.filter((entry) => entry !== cb);
    };
  }

  /**
   * Drop any pending server PLACEMENT override (RPC 12/13 position + RPC 19
   * rotation) WITHOUT waiting for the game to land on it. For the debug
   * teleport seam: a client-authoritative relocation (the F2 position menu)
   * must not keep forcing the outgoing foot sync to a stale scripted spot —
   * the next pushed state flows verbatim. The vitals overrides (RPC 14/66)
   * are untouched.
   */
  clearServerPlacement(): void {
    if (this.serverPosition !== null || this.serverRotation !== null) {
      this.log.push("server placement override dropped (debug relocation)");
    }
    this.serverPosition = null;
    this.serverRotation = null;
  }

  /** Script-created world state (objects/pickups RPCs). Returns an unsubscriber. */
  onWorldEvent(cb: (event: WorldEvent) => void): () => void {
    this.worldEventCbs.push(cb);
    return () => {
      this.worldEventCbs = this.worldEventCbs.filter((entry) => entry !== cb);
    };
  }

  /**
   * Script-shown HUD textdraws (RPC 134 show / 135 hide / 105 setString),
   * relayed verbatim off the frozen codecs. Returns an unsubscriber.
   */
  onTextdraw(cb: (event: TextdrawEvent) => void): () => void {
    this.textdrawCbs.push(cb);
    return () => {
      this.textdrawCbs = this.textdrawCbs.filter((entry) => entry !== cb);
    };
  }

  /**
   * Textdraw selection mode (RPC 83 server -> client, PlayerBeginTextDrawSelect:
   * `begin` carries the hover colour, `end` is the server's cancel). Also
   * emitted when WE leave the mode ({@link cancelTextdrawSelect}). Returns an unsubscriber.
   */
  onTextdrawSelect(cb: (event: TextdrawSelectEvent) => void): () => void {
    this.textdrawSelectCbs.push(cb);
    return () => {
      this.textdrawSelectCbs = this.textdrawSelectCbs.filter((entry) => entry !== cb);
    };
  }

  /** The active textdraw selection (hover colour), or null while the server has not begun / has ended it. */
  textdrawSelectOf(): TrackedTextdrawSelect | null {
    return this.textdrawSelectValue;
  }

  /**
   * Click a textdraw (client -> server RPC 83 `OnPlayerSelectTextDraw`, one u16:
   * the global id, or 2048 + id for a player textdraw). Sent only while the
   * server's selection mode is active AND the textdraw is currently shown with
   * the Selectable flag (open.mp drops the rest: textdraws_main.cpp). Selection
   * mode stays active until the server ends it or {@link cancelTextdrawSelect}.
   * Returns whether an RPC went out.
   */
  clickTextdraw(click: TextdrawClick): boolean {
    // RPC83 PROBE (temporary): every call answers on the world-event bus, sent or dropped,
    // so the driver-side `window.__opensaMp.rpc83()` ledger can prove whether RPC 83 left us.
    const probe = (sent: boolean, reason: TextdrawClickProbe["reason"], rawId: number | null): void => {
      this.emitWorldEvent({
        type: "textdrawClickResult",
        data: { at: Date.now(), playerTextDraw: click.playerTextDraw, textDrawId: click.textDrawId, rawId, sent, reason },
      });
    };
    if (this.textdrawSelectValue === null) {
      probe(false, "notSelecting", null);
      return false;
    }
    if (!this.selectableTextdraws.has(textdrawKey(click.playerTextDraw, click.textDrawId))) {
      probe(false, "notSelectable", null);
      return false;
    }
    const rawId = click.playerTextDraw ? GLOBAL_TEXTDRAW_POOL_SIZE + click.textDrawId : click.textDrawId;
    const bs = new BitStream();
    bs.writeU16(rawId);
    this.wire.sendRpc(RPC.OnPlayerSelectTextDraw, bs.toBytes());
    probe(true, null, rawId);
    return true;
  }

  /**
   * Leave selection mode the way the vanilla client's ESC does: send RPC 83
   * with INVALID_TEXTDRAW (0xFFFF — the server fires the cancel callback and
   * stops selecting) and drop the local state. No-op (false) while not selecting.
   */
  cancelTextdrawSelect(): boolean {
    if (this.textdrawSelectValue === null) {
      return false;
    }
    const bs = new BitStream();
    bs.writeU16(INVALID_TEXTDRAW);
    this.wire.sendRpc(RPC.OnPlayerSelectTextDraw, bs.toBytes());
    this.textdrawSelectValue = null;
    this.emitTextdrawSelect({ type: "end" });
    return true;
  }

  /**
   * Server menus (RPC 76 init / 77 show / 78 hide): `show` carries the full menu,
   * `hide` fires when it closes (server hide, our own select / exit, or a
   * connection reset). Returns an unsubscriber.
   */
  onMenu(cb: (event: MenuEvent) => void): () => void {
    this.menuCbs.push(cb);
    return () => {
      this.menuCbs = this.menuCbs.filter((entry) => entry !== cb);
    };
  }

  /** The menu the server is showing us, or null. */
  activeMenuOf(): TrackedMenu | null {
    return this.activeMenuId === null ? null : (this.menuPool.get(this.activeMenuId) ?? null);
  }

  /**
   * Select a row of the ACTIVE menu (client -> server RPC 132 OnPlayerSelectedMenuRow, one u8).
   * `menuId` is the id of the menu the player answered (the UI's copy): a select for any other
   * menu is dropped, so a server replace that lands inside the main/worker latency cannot turn
   * row N of the old menu into row N of the new one (judgement; the wire carries the row only).
   * open.mp drops a row >= the column-0 count and never checks disabled rows, so the
   * client must: nothing is sent for no active menu, a non-integer / out-of-range row, a
   * disabled menu or a disabled row (returns false). Judgement: the menu closes locally after a
   * reply (the server keeps its menu id but a later RPC 78 for it is ignored here).
   */
  selectMenuRow(row: number, menuId: number): boolean {
    const menu = this.activeMenuOf();
    if (menu === null || menu.id !== menuId || !menu.enabled || !Number.isInteger(row) || row < 0 || row >= menu.rows.length) {
      return false;
    }
    if (!menu.rows[row]!.enabled) {
      return false;
    }
    const bs = new BitStream();
    bs.writeU8(row);
    this.wire.sendRpc(RPC.OnPlayerSelectedMenuRow, bs.toBytes());
    this.log.push(`menu ${menu.id} row ${row} selected`);
    this.closeMenu();
    return true;
  }

  /**
   * Leave the active menu the way the vanilla ESC does (client -> server RPC 140
   * OnPlayerExitedMenu, empty body) and close it locally. A second call is a no-op
   * (false) - the reply goes out once per shown menu. `menuId` names the menu being left; an exit for a
   * menu that is no longer the active one is dropped (the server tracks ONE id per player, so a stale
   * exit would fire OnPlayerExitedMenu for the replacement; judgement).
   */
  exitMenu(menuId: number): boolean {
    const menu = this.activeMenuOf();
    if (menu === null || menu.id !== menuId) {
      return false;
    }
    this.wire.sendRpc(RPC.OnPlayerExitedMenu, new Uint8Array(0));
    this.log.push(`menu ${menu.id} exited`);
    this.closeMenu();
    return true;
  }

  /**
   * Global player markers (packet 208): the players the server currently
   * marks for us, with their integer world position. Colours are NOT in the
   * packet - look them up on the board (the player colour). Only ever filled
   * when the server's marker mode is Global (open.mp sends the packet only
   * then). Rebuilt per packet, so a player the server stops marking disappears.
   */
  playerMarkersOf(): ReadonlyMap<number, TrackedPlayerMarker> {
    return this.playerMarkersValue;
  }

  /** Packet 208 updates (see {@link PlayerMarkersEvent}). Returns an unsubscriber. */
  onPlayerMarkers(cb: (event: PlayerMarkersEvent) => void): () => void {
    this.playerMarkerCbs.push(cb);
    return () => {
      this.playerMarkerCbs = this.playerMarkerCbs.filter((entry) => entry !== cb);
    };
  }

  /** Chat lines (RPC 93 SendClientMessage + RPC 101 player chat). Returns an unsubscriber. */
  onChat(cb: (message: ChatMessage) => void): () => void {
    this.chatCbs.push(cb);
    return () => {
      this.chatCbs = this.chatCbs.filter((entry) => entry !== cb);
    };
  }

  /** A server vehicle streamed in for us (RPC 164). Returns an unsubscriber. */
  onVehicleStreamIn(cb: (vehicle: RemoteVehicle) => void): () => void {
    this.vehicleStreamInCbs.push(cb);
    return () => {
      this.vehicleStreamInCbs = this.vehicleStreamInCbs.filter((entry) => entry !== cb);
    };
  }

  /** A streamed vehicle went out of range / was destroyed (RPC 165). Returns an unsubscriber. */
  onVehicleStreamOut(cb: (vehicleId: number) => void): () => void {
    this.vehicleStreamOutCbs.push(cb);
    return () => {
      this.vehicleStreamOutCbs = this.vehicleStreamOutCbs.filter((entry) => entry !== cb);
    };
  }

  /** Server-forced seating changes (RPC 70 in, RPC 71 out — null). Returns an unsubscriber. */
  onLocalSeating(cb: (seating: LocalSeating | null) => void): () => void {
    this.localSeatingCbs.push(cb);
    return () => {
      this.localSeatingCbs = this.localSeatingCbs.filter((entry) => entry !== cb);
    };
  }

  /**
   * Script-driven vehicle state (M5-10 — see {@link VehicleEvent}): RPC 147
   * health / 159 position / 160 z-angle / 91 velocity (NO vehicle id: the car
   * WE drive — open.mp sends it to the driver only) / 24 params / 123 plate /
   * 106 damage status / 136 death / 65 interior / 57 remove component, each
   * relayed verbatim off the frozen codec AFTER the `vehicles` pool entry is
   * patched (so a late reader of the pool sees the new value). Returns an
   * unsubscriber.
   */
  onVehicleEvent(cb: (event: VehicleEvent) => void): () => void {
    this.vehicleEventCbs.push(cb);
    return () => {
      this.vehicleEventCbs = this.vehicleEventCbs.filter((entry) => entry !== cb);
    };
  }

  /**
   * Script actors (M5-10 — see {@link ActorEvent}): RPC 171 show (= the
   * actor's stream-in for us; re-sent ids replace) / 172 hide (stream-out) /
   * 173 animation / 174 clear / 175 facing angle / 176 position / 178 health,
   * verbatim; the tracked record ({@link actorsOf}) is patched first. Returns
   * an unsubscriber.
   */
  onActor(cb: (event: ActorEvent) => void): () => void {
    this.actorCbs.push(cb);
    return () => {
      this.actorCbs = this.actorCbs.filter((entry) => entry !== cb);
    };
  }

  /** Script actors currently shown to us, keyed by ActorID (position/angle/health/animation kept current). */
  actorsOf(): ReadonlyMap<number, TrackedActor> {
    return this.actorsValue;
  }

  /**
   * Every RPC 43 RemoveBuildingForPlayer the server sent us this session (in
   * arrival order) — the renderer's default-object removal list. open.mp sends
   * them only once, right after connect / on the script's call, never on a
   * later stream-in, so the list is the only catch-up read.
   */
  removedBuildingsOf(): readonly RemoveBuildingForPlayer[] {
    return this.removedBuildingsValue;
  }

  /** RPC 84 object materials, keyed `objectId:materialId` (dropped when the object is destroyed). */
  objectMaterialsOf(): ReadonlyMap<string, SetPlayerObjectMaterial> {
    return this.objectMaterialsValue;
  }

  /** RPC 75 objects riding a player, keyed by ObjectID (dropped when the object is destroyed). */
  objectAttachmentsOf(): ReadonlyMap<number, AttachObjectToPlayer> {
    return this.objectAttachmentsValue;
  }

  /**
   * RPC 113 attached objects (hats, glasses, …) on players — ourselves
   * included (open.mp broadcasts to the wearer too) — keyed `playerId:index`.
   * Create=false removes the slot; a player's quit drops all of theirs.
   */
  attachedObjectsOf(): ReadonlyMap<string, SetPlayerAttachedObject> {
    return this.attachedObjectsValue;
  }

  /**
   * The RPC 130 denial reason by name (see `DENIAL_REASON`; null until a
   * denial lands). "version mismatch" / "bad name or name in use" are the
   * two a reconnect loop must NOT retry blindly (the name stays parked).
   */
  deniedReasonName(): string | null {
    return this.lastDeniedReason === null ? null : denialReasonName(this.lastDeniedReason);
  }

  /**
   * The scoreboard/board changed (join/quit/skin/colour/score). Fires AFTER the
   * pools are updated, so {@link playerBoard} inside the callback sees the new
   * state. Returns an unsubscriber.
   */
  onBoardUpdate(cb: () => void): () => void {
    this.boardCbs.push(cb);
    return () => {
      this.boardCbs = this.boardCbs.filter((entry) => entry !== cb);
    };
  }

  /**
   * Every scoreboard row (the UI's one-stop read): the remote-player pool with
   * last-known score/ping merged in, plus OURSELVES (synthesized — the server
   * never sends PlayerJoin for our own id; RPC 155 responses do carry it).
   * Unsorted — ordering is the view's business (GTA sorts by score desc).
   */
  playerBoard(): BoardEntry[] {
    const rows: BoardEntry[] = [...this.players.values()].map((player) => ({ ...player }));
    const selfId = this.init?.PlayerID;
    if (selfId !== undefined && !this.players.has(selfId)) {
      rows.push({
        id: selfId,
        name: this.selfNameValue,
        isNpc: false,
        color: this.selfColor,
        skin: this.selfSkinValue ?? this.classSpawn?.model,
        score: this.selfScores?.score,
        ping: this.selfScores?.ping,
        team: this.selfTeamValue,
      });
    }
    return rows;
  }

  /** Our own nickname: the connect name, replaced by RPC 11 SetPlayerName for our id (Success != 0). */
  selfName(): string {
    return this.selfNameValue;
  }

  /**
   * Our own skin: RPC 153 SetPlayerSkin for OUR id (undefined until the
   * script sets one; the class response resets it — the server re-skins us
   * from the class then). Also written into `classSpawn.model`.
   */
  selfSkin(): number | undefined {
    return this.selfSkinValue;
  }

  /** Our team (RPC 69 SetPlayerTeam for our id; undefined until the script sets one; 255 = NO_TEAM). */
  selfTeam(): number | undefined {
    return this.selfTeamValue;
  }

  /** Our drunk level (RPC 35; 0 = sober). Rides every packet 205 from the moment it is set. */
  drunkLevel(): number {
    return this.drunkLevelValue;
  }

  /** Our wanted level (RPC 133; 0-6). */
  wantedLevel(): number {
    return this.wantedLevelValue;
  }

  /** RPC 15 TogglePlayerControllable: false while the script froze us (movement/camera input; chat stays). */
  isControllable(): boolean {
    return this.controllableValue;
  }

  /** RPC 73 GameText (style 0-6, ms, `~r~` colour runs), verbatim. Returns an unsubscriber. */
  onGameText(cb: (event: GameTextEvent) => void): () => void {
    this.gameTextCbs.push(cb);
    return () => {
      this.gameTextCbs = this.gameTextCbs.filter((entry) => entry !== cb);
    };
  }

  /** RPC 16 PlayerPlaySound (SA audio-event id; position 0/0/0 = non-positional), verbatim. Returns an unsubscriber. */
  onSound(cb: (event: SoundEvent) => void): () => void {
    this.soundCbs.push(cb);
    return () => {
      this.soundCbs = this.soundCbs.filter((entry) => entry !== cb);
    };
  }

  /**
   * Script camera (RPC 157 position / 158 look-at / 162 behind player / 82
   * interpolate / 81 attach-to-object — see {@link CameraEvent}); the tracked
   * state is {@link cameraOf}. Returns an unsubscriber.
   */
  onCamera(cb: (event: CameraEvent) => void): () => void {
    this.cameraCbs.push(cb);
    return () => {
      this.cameraCbs = this.cameraCbs.filter((entry) => entry !== cb);
    };
  }

  /**
   * The tracked script-camera state: the last position / look-at /
   * interpolations (one per axis — `PosSet` told which) / attached object.
   * Every field null = the camera is behind the player (RPC 162 resets all).
   */
  cameraOf(): TrackedCamera {
    return this.cameraValue;
  }

  /** RPC 55 SendDeathMessage (kill feed; `HasKiller` false = world/suicide), verbatim. Returns an unsubscriber. */
  onDeathMessage(cb: (event: DeathMessageEvent) => void): () => void {
    this.deathMessageCbs.push(cb);
    return () => {
      this.deathMessageCbs = this.deathMessageCbs.filter((entry) => entry !== cb);
    };
  }

  /** RPC 59 SetPlayerChatBubble (text above a REMOTE — the server skips the author), verbatim. Returns an unsubscriber. */
  onChatBubble(cb: (event: ChatBubbleEvent) => void): () => void {
    this.chatBubbleCbs.push(cb);
    return () => {
      this.chatBubbleCbs = this.chatBubbleCbs.filter((entry) => entry !== cb);
    };
  }

  /** RPC 86 ApplyAnimation / 87 ClearAnimations (PlayerID may be OURS). Returns an unsubscriber. */
  onAnimation(cb: (event: AnimationEvent) => void): () => void {
    this.animationCbs.push(cb);
    return () => {
      this.animationCbs = this.animationCbs.filter((entry) => entry !== cb);
    };
  }

  /** RPC 41 PlayAudioStreamForPlayer / 42 StopAudioStreamForPlayer. Returns an unsubscriber. */
  onAudioStream(cb: (event: AudioStreamEvent) => void): () => void {
    this.audioStreamCbs.push(cb);
    return () => {
      this.audioStreamCbs = this.audioStreamCbs.filter((entry) => entry !== cb);
    };
  }

  /**
   * Spectate lifecycle (RPC 124 toggle / 126 player / 127 vehicle — see
   * {@link SpectateEvent}). While enabled the sync loop sends packet 212 from
   * the pushed local state (the renderer pushes the CAMERA position there)
   * instead of 207/200; toggling off re-requests spawn through the respawn
   * path (open.mp `setSpectating(false)` arms `toSpawn_`/`leavingSpec_`, so
   * RPC 129 passes the RequestSpawn handler's state gate). Returns an
   * unsubscriber.
   */
  onSpectate(cb: (event: SpectateEvent) => void): () => void {
    this.spectateCbs.push(cb);
    return () => {
      this.spectateCbs = this.spectateCbs.filter((entry) => entry !== cb);
    };
  }

  /**
   * The tracked spectate state: `enabled` from RPC 124 (also implied by
   * 126/127 — open.mp's spectatePlayer/Vehicle toggle it first), `target`
   * from the last 126/127 (null until one lands, and again the moment 124
   * turns spectating off — while the respawn is in flight this already reads
   * `{enabled: false, target: null}`).
   */
  spectatingOf(): TrackedSpectate {
    return this.spectateValue;
  }

  /** RPC 48 SetPlayerVirtualWorld (0 until set; open.mp sends it to 0.3.DL clients only — tracked for completeness). */
  virtualWorld(): number {
    return this.virtualWorldValue;
  }

  /** RPC 17 SetWorldBounds as {x: xMax, y: xMin, z: yMax, w: yMin} (SA-MP default ±20000). */
  worldBounds(): Vector4 {
    return this.worldBoundsValue;
  }

  /** RPC 30 TogglePlayerClock — whether the HUD clock is shown (SA-MP default hidden). */
  clockShown(): boolean {
    return this.clockShownValue;
  }

  /** RPC 111 ToggleWidescreen (tracked; default off). */
  widescreen(): boolean {
    return this.widescreenValue;
  }

  /**
   * Push our weapon slots + aim target (packet 204 PlayerWeaponsUpdate — feeds
   * the server's GetPlayerWeaponData / GetPlayerTargetPlayer). Sent only when
   * the slot set/target changes, with a five-second unchanged refresh for lost
   * unreliable packets or a temporarily weapons-disallowed interior. At most
   * once per {@link WEAPONS_UPDATE_MIN_MS}; changes inside that window are
   * deferred and the latest state wins. Spawned only; the server ignores it while weapons are
   * disallowed (player_pool.hpp PlayerWeaponsUpdate handler).
   */
  setWeaponSlots(update: WeaponSlotsUpdate): void {
    if (this.state !== "spawned") {
      return;
    }
    const sig =
      `${update.targetPlayer}:${update.targetActor}:` +
      update.slots.map((entry) => `${entry.slot}=${entry.id}x${entry.ammo}`).join(",");
    const elapsed = Date.now() - this.weaponSlotsSentAt;
    if (sig === this.weaponSlotsSig && elapsed < WEAPONS_UPDATE_REFRESH_MS) {
      this.pendingWeaponSlots = null; // back to the sent state: nothing to defer
      return;
    }
    if (elapsed >= WEAPONS_UPDATE_MIN_MS) {
      this.sendWeaponSlots(update, sig);
      return;
    }
    this.pendingWeaponSlots = update;
    if (this.weaponsTimer === null) {
      this.weaponsTimer = setTimeout(() => {
        this.weaponsTimer = null;
        const pending = this.pendingWeaponSlots;
        this.pendingWeaponSlots = null;
        if (pending !== null && this.state === "spawned") {
          this.setWeaponSlots(pending);
        }
      }, WEAPONS_UPDATE_MIN_MS - elapsed);
    }
  }

  private sendWeaponSlots(update: WeaponSlotsUpdate, sig: string): void {
    this.weaponSlotsSig = sig;
    this.weaponSlotsSentAt = Date.now();
    this.pendingWeaponSlots = null;
    this.wire.sendPacket(PACKET.PlayerWeaponsUpdate, encodeWeaponsUpdate(update));
    this.log.push(`weapon slots pushed (${update.slots.length} slots, target ${update.targetPlayer})`);
  }

  /**
   * The dialog the server currently has open for us (RPC 61; huffman body
   * already decompressed). Null while none is open — including after we
   * answered it (RPC 62) or the server closed it (ID -1).
   */
  currentDialog(): ShowDialog | null {
    return this.currentDialogValue;
  }

  /**
   * Dialog lifecycle: fires with the dialog when RPC 61 shows one (a new one
   * REPLACES any open dialog — vanilla behavior), and with null whenever it
   * closes (server-side ID -1 hide, or our own {@link respondDialog}). Returns
   * an unsubscriber.
   */
  onDialog(cb: (dialog: ShowDialog | null) => void): () => void {
    this.dialogCbs.push(cb);
    return () => {
      this.dialogCbs = this.dialogCbs.filter((entry) => entry !== cb);
    };
  }

  /**
   * The last class-selection reply (RPC 128 decoded verbatim + the requested
   * class id — see {@link ClassInfo}). Null until the first one lands; the
   * session's own class-0 request after PlayerInit seeds it in both modes.
   */
  currentClassInfo(): ClassInfo | null {
    return this.currentClassInfoValue;
  }

  /**
   * Class-selection lifecycle: fires with EVERY RPC 128 PlayerRequestClassResponse
   * (decoded verbatim off the frozen codec, plus the requested class id) — in
   * BOTH modes; the auto mode still spawns right after each response, manual
   * mode waits for {@link requestSpawn}. Like onDialog, events are live only
   * ({@link currentClassInfo} is the catch-up read). Returns an unsubscriber.
   */
  onClassInfo(cb: (info: ClassInfo) => void): () => void {
    this.classInfoCbs.push(cb);
    return () => {
      this.classInfoCbs = this.classInfoCbs.filter((entry) => entry !== cb);
    };
  }

  /**
   * Request class `id` (PlayerRequestClass, u16 body — the cycle's ◀ ▶ step).
   * This is what PlayerInit's automatic class-0 request runs through too, so
   * both modes share one wire path. Only meaningful pre-spawn: the server drops
   * the request once it sees us Spawned/OnFoot (classes_main.cpp state gate),
   * so post-spawn calls are ignored here (death → auto-respawn never re-enters
   * selection in v1). An out-of-range id is dropped by the server with NO
   * response at all; an in-range but never-added id falls back to the default
   * class (skin 0, spawn (0, 0, 3.1279)).
   */
  requestClass(id: number): void {
    if (this.state === "spawned" || this.state === "wasted") {
      return;
    }
    this.lastRequestedClass = id;
    const bs = new BitStream();
    bs.writeU16(id);
    this.wire.sendRpc(RPC.PlayerRequestClass, bs.toBytes());
    this.log.push(`class ${id} requested`);
    if (this.state !== "classSelection") {
      this.setState("classSelection");
    }
  }

  /**
   * Ask to spawn on the selected class (RPC 129, empty body) — the manual
   * mode's ENTER, and the exact send the auto mode makes on each 128 response.
   * Only meaningful while a class is selected (the response handler finishes
   * the flow: RPC 52 + the sync loop); after a denied spawn (Allow 0) the
   * player re-enters via {@link requestClass}, which resets the state.
   */
  requestSpawn(): void {
    if (this.state !== "classSelection") {
      return;
    }
    this.wire.sendRpc(RPC.PlayerRequestSpawn, new Uint8Array(0));
    this.setState("spawnRequested");
  }

  /**
   * Whether the manual class-selection screen is active RIGHT NOW (mode on +
   * session in classSelection): the UI panel's visibility bit. Flips false the
   * moment the spawn completes (a server-forced spawn changes the session
   * state, hiding the panel) and stays false in the default auto mode.
   */
  isSelectingClass(): boolean {
    return this.config.classSelection === true && this.state === "classSelection";
  }

  /**
   * Text labels currently shown to us (RPC 36; keyed by the RAW wire id — see
   * {@link textLabelKey}). Per-player labels replace globals only within their
   * own namespace.
   */
  textLabelsOf(): ReadonlyMap<number, PlayerShowTextLabel> {
    return this.textLabelsValue;
  }

  /**
   * Text-label lifecycle (RPC 36 show — re-sent ids replace — / 58 hide — see
   * {@link TextLabelEvent}): decoded payloads relayed verbatim. Returns an
   * unsubscriber.
   */
  onTextLabel(cb: (event: TextLabelEvent) => void): () => void {
    this.textLabelCbs.push(cb);
    return () => {
      this.textLabelCbs = this.textLabelCbs.filter((entry) => entry !== cb);
    };
  }

  /** Gang zones currently shown to us (RPC 108; the id is client-mapped like pickups). */
  gangZonesOf(): ReadonlyMap<number, TrackedGangZone> {
    return this.gangZonesValue;
  }

  /**
   * Gang-zone lifecycle (RPC 108 show / 120 hide / 121 flash / 85 stop-flash —
   * see {@link GangZoneEvent}). Flashing alternates the zone colour and the
   * flash colour CLIENT-side (the server sends the flash colour once); the
   * tracked zone's `FlashColor` carries it for the renderer. Returns an
   * unsubscriber.
   */
  onGangZone(cb: (event: GangZoneEvent) => void): () => void {
    this.gangZoneCbs.push(cb);
    return () => {
      this.gangZoneCbs = this.gangZoneCbs.filter((entry) => entry !== cb);
    };
  }

  /** The checkpoint the server set for us (RPC 107; `size` is the RADIUS; null when disabled). */
  checkpoint(): SetCheckpoint | null {
    return this.checkpointValue;
  }

  /** The race checkpoint (RPC 38; null when disabled). */
  raceCheckpoint(): SetRaceCheckpoint | null {
    return this.raceCheckpointValue;
  }

  /**
   * Checkpoint lifecycle (RPC 107 set / 37 disable / 38 race-set / 39
   * race-disable — see {@link CheckpointEvent}). Entry detection is
   * SERVER-side (the server polls our synced position against the radius), so
   * the client only renders — OnPlayerEnterCheckpoint fires on its own while
   * foot sync flows. Returns an unsubscriber.
   */
  onCheckpoint(cb: (event: CheckpointEvent) => void): () => void {
    this.checkpointCbs.push(cb);
    return () => {
      this.checkpointCbs = this.checkpointCbs.filter((entry) => entry !== cb);
    };
  }

  /** Map icons currently set for us (RPC 56, keyed by IconID; rendering deferred until a radar exists). */
  mapIconsOf(): ReadonlyMap<number, SetPlayerMapIcon> {
    return this.mapIconsValue;
  }

  /**
   * Map-icon lifecycle (RPC 56 set / 144 remove — see {@link MapIconEvent}).
   * Tracked + exposed typed for the future radar (O3); no v1 consumer.
   * Returns an unsubscriber.
   */
  onMapIcon(cb: (event: MapIconEvent) => void): () => void {
    this.mapIconCbs.push(cb);
    return () => {
      this.mapIconCbs = this.mapIconCbs.filter((entry) => entry !== cb);
    };
  }

  /**
   * Client-local corpse money drops currently on the ground (see
   * {@link DeathDrop}) — the renderer polls this per frame like the pickup
   * pool; claiming happens in {@link setLocalState} and reports through the
   * money bus (packet 205).
   */
  deathDropsOf(): ReadonlyMap<number, DeathDrop> {
    return this.deathDropsValue;
  }

  /**
   * The running money total (raw — may be negative; clamp at 0 for display
   * like the vanilla HUD). Starts 0 and changes only via RPC 18/20.
   */
  money(): number {
    return this.moneyValue;
  }

  /**
   * SetDeathDropAmount from the RPC 139 welcome burst: how much money a corpse
   * drops on death (0 = none). Tracked + exposed for the upcoming corpse-drop
   * mechanic; no v1 consumer.
   */
  deathDropAmount(): number {
    return this.init?.SetDeathDropAmount ?? 0;
  }

  /**
   * Money changed: fires with the new total on every RPC 18/20 change, and
   * once with the starting 0 right after PlayerInit (the seed — mirrors how
   * onBoardUpdate lets late subscribers catch up). Returns an unsubscriber.
   */
  onMoney(cb: (total: number) => void): () => void {
    this.moneyCbs.push(cb);
    return () => {
      this.moneyCbs = this.moneyCbs.filter((entry) => entry !== cb);
    };
  }

  /**
   * Pickups currently spawned for us, keyed by the CLIENT-mapped id (RPC 95
   * create / 63 destroy; unknown to the caller until the server streams them
   * in). Empty while no pickup is in range.
   */
  pickupsOf(): ReadonlyMap<number, TrackedPickup> {
    return this.pickupsValue;
  }

  /**
   * A server-applied effect arrived (RPC 14 health / RPC 66 armour / RPC 22
   * weapon): fires with the decoded value. Health/armour also become the
   * outgoing foot-sync values until the game pushes its own changed value
   * (the bullet-damage combat model keeps owning health between effects).
   * Returns an unsubscriber.
   */
  onPlayerEffect(cb: (effect: PlayerEffect) => void): () => void {
    this.playerEffectCbs.push(cb);
    return () => {
      this.playerEffectCbs = this.playerEffectCbs.filter((entry) => entry !== cb);
    };
  }

  /**
   * Server-owned environment changed (weather / world time / interior /
   * gravity / a server teleport — see {@link WorldStateEvent}): fires with the
   * applied value. PlayerInit seeds weather/worldTime/gravity once (mirroring
   * how onMoney seeds the starting total); later RPCs fire on every decode.
   * Returns an unsubscriber.
   */
  onWorldState(cb: (state: WorldStateEvent) => void): () => void {
    this.worldStateCbs.push(cb);
    return () => {
      this.worldStateCbs = this.worldStateCbs.filter((entry) => entry !== cb);
    };
  }

  /** The server's weather as the raw SA weather id (0-45; 0 until PlayerInit). */
  weather(): number {
    return this.weatherValue;
  }

  /** The server's world time as minutes since midnight (0 until PlayerInit). */
  worldTime(): number {
    return this.worldTimeValue;
  }

  /** The interior the server says we are in (0 = outside world; 0 before PlayerInit). */
  interior(): number {
    return this.interiorValue;
  }

  /** The server's gravity (SA default 0.008 until PlayerInit). */
  gravity(): number {
    return this.gravityValue;
  }

  /** Apply one environment value: set + emit, skipping no-op updates (`seed` forces the init emission). */
  private applyWorldState(state: WorldStateEvent, seed = false): void {
    const connection = this.init;
    switch (state.kind) {
      case "weather":
        if (!seed && state.weather === this.weatherValue) return;
        this.weatherValue = state.weather;
        this.log.push(`weather ${state.weather}`);
        break;
      case "worldTime":
        if (!seed && state.minutes === this.worldTimeValue) return;
        this.worldTimeValue = state.minutes;
        this.log.push(`world time ${Math.floor(state.minutes / 60)}:${String(state.minutes % 60).padStart(2, "0")}`);
        break;
      case "interior":
        if (!seed && state.interior === this.interiorValue) return;
        this.interiorValue = state.interior;
        this.log.push(`interior ${state.interior}`);
        break;
      case "gravity":
        if (!seed && state.gravity === this.gravityValue) return;
        this.gravityValue = state.gravity;
        this.log.push(`gravity ${state.gravity}`);
        break;
      case "position":
        break; // no stored scalar — the override + event carry it
      case "virtualWorld":
        if (!seed && state.worldId === this.virtualWorldValue) return;
        this.virtualWorldValue = state.worldId;
        this.log.push(`virtual world ${state.worldId}`);
        break;
      case "worldBounds": {
        const b = state.bounds;
        const current = this.worldBoundsValue;
        if (!seed && b.x === current.x && b.y === current.y && b.z === current.z && b.w === current.w) return;
        this.worldBoundsValue = { ...b };
        this.log.push(`world bounds x ${b.y}..${b.x} y ${b.w}..${b.z}`);
        break;
      }
      case "clock":
        if (!seed && state.shown === this.clockShownValue) return;
        this.clockShownValue = state.shown;
        this.log.push(`clock ${state.shown ? "shown" : "hidden"}`);
        break;
      case "widescreen":
        if (!seed && state.enabled === this.widescreenValue) return;
        this.widescreenValue = state.enabled;
        this.log.push(`widescreen ${state.enabled ? "on" : "off"}`);
        break;
    }
    for (const cb of this.worldStateCbs) cb(state);
    if (
      state.kind === "interior" && !seed && this.reportInteriorChanges &&
      this.init === connection && this.interiorValue === state.interior &&
      this.state !== "idle" && this.state !== "denied"
    ) {
      // SetPlayerInterior only sends RPC 156; open.mp stores interior_ when it reads 118.
      // The frozen client-only codec has no encoder; its one-u8 read is the wire oracle.
      const bs = new BitStream();
      bs.writeU8(state.interior);
      this.wire.sendRpc(OnPlayerInteriorChangeCodec.id, bs.toBytes());
    }
  }

  /**
   * Answer the CURRENT dialog (RPC 62 OnPlayerDialogResponse, encoded with the
   * frozen codec — the ID field is taken from the open dialog, and the server
   * drops responses whose ID does not match its bookkeeping, dialog.cpp).
   * `response`: 1 = first/left button (Enter), 0 = second/right button
   * (Escape). `listItem`: the selected row for LIST/TABLIST styles, else -1
   * (the server REJECTS listitem != -1 for MSGBOX/INPUT/PASSWORD). `text`: the
   * input text (INPUT/PASSWORD) or the selected row's text (LIST/TABLIST).
   * No-op while no dialog is open; clears the current dialog after sending.
   */
  respondDialog(response: number, listItem: number, text: string): void {
    const dialog = this.currentDialogValue;
    if (dialog === null) {
      return;
    }
    this.wire.sendRpc(
      RPC.OnPlayerDialogResponse,
      OnPlayerDialogResponseCodec.encode!({
        ID: dialog.ID,
        Response: response,
        ListItem: listItem,
        Text: this.listRowWireText(dialog, listItem, text) ?? toWireString(text, this.textEncoding),
      }).toBytes(),
    );
    this.log.push(`dialog ${dialog.ID} answered: response=${response} listItem=${listItem}`);
    this.currentDialogValue = null;
    for (const cb of this.dialogCbs) cb(null);
  }

  /**
   * LIST/TABLIST answers: the server's own bytes for the selected row. The decoded row cannot always
   * be re-encoded exactly (auto reads the homoglyph name bytes 52 E0 76 E5 6E next to Russian words as
   * "Ràvån", which CP1251 cannot encode), so when `text` is exactly what the UI derives from the decoded row
   * (LIST: the row, TABLIST*: its first column, colour tags removed) the same derivation on the wire row is sent.
   * Anything else (no match, other styles, bad index) returns null and the caller encodes `text`.
   */
  private listRowWireText(dialog: ShowDialog, listItem: number, text: string): null | string {
    const wireBody = this.dialogWireBodies.get(dialog);
    if (wireBody === undefined || listItem < 0 || ![2, 4, 5].includes(dialog.Style)) return null;
    const rowText = (body: string): string | undefined => {
      const lines = body === "" ? [] : body.split("\n");
      if (body.endsWith("\n")) lines.pop();
      const row = lines[listItem + (dialog.Style === 5 ? 1 : 0)];
      if (row === undefined) return undefined;
      return (dialog.Style === 2 ? row : (row.split("\t")[0] ?? "")).replace(/\{[0-9a-f]{6}\}/gi, "");
    };
    const decoded = rowText(dialog.Body);
    const original = rowText(wireBody);
    return decoded !== undefined && decoded === text ? (original ?? null) : null;
  }

  /**
   * Send a chat line. Vanilla clients send '/'-prefixed text as RPC 50
   * PlayerRequestCommandMessage (u32 length + CP1251 bytes) — NOT chat 101 —
   * and the server routes OnPlayerCommandText only from RPC 50
   * (player_pool.hpp playerCommandRPCHandler); plain chat stays on RPC 101.
   */
  chat(message: string): void {
    const text = message.slice(0, 128);
    const bs = new BitStream();
    if (text.startsWith("/")) {
      const bytes = toCp1251Bytes(text, this.textEncoding);
      bs.writeU32(bytes.length);
      bs.writeBytes(bytes);
      this.wire.sendRpc(RPC.PlayerRequestCommandMessage, bs.toBytes());
      return;
    }
    bs.writeDynStr8(toWireString(text, this.textEncoding));
    this.wire.sendRpc(101, bs.toBytes());
  }

  stop(): void {
    this.pendingVehiclePartDamage = [];
    this.resetMenus();
    this.fightingStyles.clear();
    this.lastAimState = null;
    this.aimState = null;
    this.clearVehicleAnnouncements();
    this.revokedVehicleStreams.clear();
    this.reportInteriorChanges = false;
    this.syncLoop.stop();
    this.syncLoop.resetCounters(); // a torn-down session reports a fresh, stopped loop
    this.aimLoop.stop();
    this.scoresLoop.stop();
    if (this.deathTimer !== null) {
      clearTimeout(this.deathTimer);
      this.deathTimer = null;
    }
    this.resetWeaponSlots();
    if (this.spawnRetryTimer !== null) {
      clearTimeout(this.spawnRetryTimer);
      this.spawnRetryTimer = null;
    }
    this.state = "idle";
  }

  private resetWeaponSlots(): void {
    if (this.weaponsTimer !== null) clearTimeout(this.weaponsTimer);
    this.weaponsTimer = null;
    this.pendingWeaponSlots = null;
    this.weaponSlotsSig = "";
    this.weaponSlotsSentAt = 0;
  }

  private matchesVehicleStream(state: { vehicleId: number; streamGeneration?: number }): boolean {
    return !this.revokedVehicleStreams.has(state.vehicleId) &&
      (state.streamGeneration === undefined || this.vehicles.get(state.vehicleId)?.StreamGeneration === state.streamGeneration);
  }

  private clearVehicleAnnouncements(vehicleId?: number): void {
    if (vehicleId === undefined || this.explicitVehicleEnter?.vehicleId === vehicleId) this.explicitVehicleEnter = null;
    if (vehicleId === undefined || this.explicitVehicleExit === vehicleId) this.explicitVehicleExit = null;
  }

  private setState(state: SessionState): void {
    if (state !== "spawned") {
      this.pendingVehiclePartDamage = [];
      this.clearVehicleAnnouncements();
      this.revokedVehicleStreams.clear();
    }
    if (this.config.acceptedHitAttribution && state === "spawned" && this.state !== "spawned") {
      this.lastDamage = null;
    }
    this.state = state;
    this.log.push(`${new Date().toISOString()} state=${state}`);
  }

  /** This client's networking uptime in ms (the vanilla RakNet::GetTime analog). */
  private clientCheckUptimeMs(): number {
    return (this.config.loopClock ?? (() => performance.now()))() - this.networkingStartedAtMs;
  }

  private handleRpc(rpcId: number, body: Uint8Array): void {
    // Node-only trace knob (Vite inlines process.env in bundles, but a Web
    // Worker has no `process` global — the guard keeps the worker honest).
    if (typeof process !== "undefined" && process.env?.SAMP_RPC_TRACE === "1") {
      this.log.push(`rpc ${rpcId} (${body.length}B)`);
    }
    switch (rpcId) {
      case 130: {
        // Connection denied: single u8 reason.
        const reason = new BitStream(body).readU8() ?? 255;
        this.lastDeniedReason = reason;
        this.setState("denied");
        return;
      }
      case RPC.SendGameTimeUpdate:
        return;
      case RPC.PlayerClose:
        // RPC 40 (empty): open.mp Core::resetAll() (gmx / script reload) broadcasts it, then Player::reset()
        // clears the server's copy of the script effects with NO RPC for them. PlayerInit follows from reloadAll.
        this.resetScriptEffects();
        return;
      case RPC.PlayerInit: {
        const decodedInit = PlayerInitCodec.decode!(new BitStream(body));
        this.init = decodedInit && { ...decodedInit, ServerName: this.fromWire(decodedInit.ServerName) };
        if (!this.init) {
          this.log.push("PlayerInit decode FAILED");
          this.setState("denied");
          return;
        }
        if (!this.fightingStyles.has(this.init.PlayerID))
          this.fightingStyles.set(this.init.PlayerID, DEFAULT_FIGHTING_STYLE);
        this.setState("init");
        this.resetMenus();
        // A new connection begins outside. PlayerInit carries no interior field or acknowledgement.
        this.interiorValue = 0;
        this.reportInteriorChanges = true;
        // Server-owned environment (M5): apply the welcome burst's weather /
        // world time / gravity (core_impl.hpp playerInit fills them from the
        // player's per-player values, which start as the server globals —
        // derby: SetWeather(18), SetWorldTime(20)). Seeded like money: the
        // events fire once so late subscribers see the applied values.
        this.applyWorldState({ kind: "weather", weather: this.init.SetWeather }, true);
        this.applyWorldState({ kind: "worldTime", minutes: this.init.SetWorldTime * 60 }, true);
        this.applyWorldState({ kind: "gravity", gravity: this.init.SetGravity }, true);
        // Seed money subscribers with the starting total (0 — the server sends
        // no opening balance; changes arrive as RPC 18/20 from here on).
        for (const cb of this.moneyCbs) cb(this.moneyValue);
        // Class selection: always start with class 0 (manual mode keeps the
        // panel fed the same way; auto mode then spawns on the response).
        this.requestClass(0);
        return;
      }
      case RPC.PlayerJoin: {
        const join = PlayerJoinCodec.decode!(new BitStream(body));
        if (join) {
          this.players.set(join.PlayerID, {
            ...this.players.get(join.PlayerID),
            id: join.PlayerID,
            isNpc: join.IsNPC !== 0,
            name: this.fromWire(join.Name),
            color: colourToRGBA(join.Col),
          });
          this.log.push(`player join ${join.PlayerID} "${this.fromWire(join.Name)}"`);
          this.emitBoardUpdate();
        } else {
          this.log.push(`PlayerJoin decode FAILED (${body.length} bytes)`);
        }
        return;
      }
      case RPC.PlayerStreamIn: {
        // Remember the streamed skin (and team) so the engine can resolve the
        // ped model; M5-10 also relays the whole RPC 32 so the renderer spawns
        // the ped AT the stream-in pose instead of waiting for its first sync.
        // A stream-in may precede a usable PlayerJoin. It must still seed a renderable pool row; a later join/name RPC upgrades
        // the placeholder without losing the streamed appearance or scores.
        const streamIn = PlayerStreamInCodec.decode!(new BitStream(body));
        if (streamIn) {
          this.fightingStyles.set(streamIn.PlayerID, streamIn.FightingStyle);
          const player = this.players.get(streamIn.PlayerID);
          if (player === undefined) {
            this.players.set(streamIn.PlayerID, {
              id: streamIn.PlayerID,
              isNpc: false,
              name: `player ${streamIn.PlayerID}`,
              color: colourToRGBA(streamIn.Col),
              skin: streamIn.Skin,
              team: streamIn.Team,
            });
            this.emitBoardUpdate();
          } else if (player.skin !== streamIn.Skin || player.team !== streamIn.Team) {
            player.skin = streamIn.Skin;
            player.team = streamIn.Team;
            this.emitBoardUpdate();
          }
          this.lastRemotePositions.set(streamIn.PlayerID, { ...streamIn.Pos });
          this.log.push(`player stream-in ${streamIn.PlayerID} skin=${streamIn.Skin}`);
          this.emitRemoteUpdate({ type: "streamIn", playerId: streamIn.PlayerID, data: streamIn });
        }
        return;
      }
      case RPC.PlayerStreamOut: {
        // RPC 163 {u16 PlayerID} (core.hpp PlayerStreamOut::write; the frozen
        // codec ships encode only) — the remote left our stream range; the
        // pool entry stays (they are still connected), the entity goes.
        const playerId = new BitStream(body).readU16();
        if (playerId !== null) {
          this.retireFightingStyle(playerId);
          this.lastRemotePositions.delete(playerId); // out of range: no corpse spot to anchor on
          this.log.push(`player stream-out ${playerId}`);
          this.emitRemoteUpdate({ type: "streamOut", playerId });
        }
        return;
      }
      case RPC.StreamInVehicle: {
        const vehicle = StreamInVehicleCodec.decode!(new BitStream(body));
        if (vehicle) {
          this.clearVehicleAnnouncements(vehicle.VehicleID);
          this.revokedVehicleStreams.delete(vehicle.VehicleID);
          if (this.vehicles.has(vehicle.VehicleID))
            this.reconcileVanishedVehicle(vehicle.VehicleID, "re-streamed");
          // Colour1/2 are the SPAWN colours; BodyColour1/2 (-1 = never recoloured) carry a
          // ChangeVehicleColor made before this stream-in (Vehicle::getColour). Pool consumers
          // read Colour1/2 as the current paint, like the RPC 96 patch below keeps it.
          const remote: RemoteVehicle = {
            ...vehicle,
            Colour1: effectiveVehicleColour(vehicle.BodyColour1, vehicle.Colour1),
            Colour2: effectiveVehicleColour(vehicle.BodyColour2, vehicle.Colour2),
            StreamGeneration: ++this.vehicleStreamGeneration,
          };
          this.vehicles.set(vehicle.VehicleID, remote);
          this.log.push(`vehicle stream-in ${vehicle.VehicleID} model=${vehicle.ModelID}`);
          for (const cb of this.vehicleStreamInCbs) cb(remote);
        }
        return;
      }
      case RPC.StreamOutVehicle: {
        const streamOut = StreamOutVehicleCodec.decode!(new BitStream(body));
        if (streamOut) {
          this.vehicles.delete(streamOut.VehicleID);
          this.revokedVehicleStreams.delete(streamOut.VehicleID);
          this.log.push(`vehicle stream-out ${streamOut.VehicleID}`);
          // M5-10: the id is gone for us (destroyed / out of range) — every
          // local stream or seat still naming it ends NOW. No RPC 154: the
          // exit handler needs the vehicle streamed in for us and would drop it.
          this.reconcileVanishedVehicle(streamOut.VehicleID, "streamed out");
          for (const cb of this.vehicleStreamOutCbs) cb(streamOut.VehicleID);
        }
        return;
      }
      case RPC.PutPlayerInVehicle: {
        // The server seats US (sent to the seated player only, never broadcast).
        const seated = PutPlayerInVehicleCodec.decode!(new BitStream(body));
        if (seated) {
          this.revokedVehicleStreams.delete(seated.VehicleID);
          this.localSeating = { seat: seated.SeatID, vehicleId: seated.VehicleID };
          this.log.push(`forced into vehicle ${seated.VehicleID} seat ${seated.SeatID}`);
          for (const cb of this.localSeatingCbs) cb(this.localSeating);
        }
        return;
      }
      case RPC.RemovePlayerFromVehicle: {
        this.pendingVehiclePartDamage = [];
        const pendingVehicleId = this.explicitVehicleEnter?.vehicleId;
        this.clearVehicleAnnouncements();
        // RPC 71 (empty): the script removed us from whatever we sit in
        // (player_impl.hpp removeFromVehicle sends it and keeps its vehicle
        // ref — the next sync clears it). M5-10: the driving/passenger stream
        // stops here as well, silently (vanilla reports no OnPlayerExitVehicle
        // for a scripted removal) — the next 207 flips the server's state and
        // the renderer's seat follows the null seating event.
        const seated = this.vehicleState?.vehicleId ?? this.passengerState?.vehicleId ?? this.localSeating?.vehicleId ?? pendingVehicleId ?? null;
        if (seated !== null) this.revokedVehicleStreams.add(seated);
        this.localSeating = null;
        this.log.push("forced out of vehicle");
        if (seated !== null) {
          this.reconcileVanishedVehicle(seated, "removed by the server");
        }
        for (const cb of this.localSeatingCbs) cb(null);
        this.emitPlayerEffect({ kind: "removeFromVehicle", vehicleId: seated,
          streamGeneration: seated === null ? undefined : this.vehicles.get(seated)?.StreamGeneration });
        return;
      }
      case RPC.PlayerDeath: {
        // Another player died: the server broadcasts RPC 166 { u16 PlayerID }
        // to everyone streamed in EXCEPT the victim (player_pool.hpp
        // PlayerDeathRPCHandler). Purely informational for us — plus the
        // client-local death drop (see spawnDeathDrop).
        const death = PlayerDeathCodec.decode!(new BitStream(body));
        if (death) {
          this.log.push(`player death ${death.PlayerID}`);
          this.spawnDeathDrop(death.PlayerID);
          this.emitRemoteUpdate({ type: "death", playerId: death.PlayerID });
        }
        return;
      }
      // Script-created world state: the frozen codecs' field order is what the server
      // writes, so their decode doubles as the incoming parser (golden-byte symmetry
      // with encode is covered by the netcode tests).
      case RPC.CreateObject: {
        const object = CreateObjectCodec.decode!(new BitStream(body));
        if (object) {
          this.emitWorldEvent({ type: "objectCreate", data: { ...object, Materials: object.Materials.map(this.materialFromWire) } });
        }
        return;
      }
      case RPC.DestroyObject: {
        const object = DestroyObjectCodec.decode!(new BitStream(body));
        if (object) {
          // M5-10 bookkeeping: its materials (84) and player attachment (75) go with it.
          for (const key of [...this.objectMaterialsValue.keys()]) {
            if (key.startsWith(`${object.ObjectID}:`)) {
              this.objectMaterialsValue.delete(key);
            }
          }
          this.objectAttachmentsValue.delete(object.ObjectID);
          this.emitWorldEvent({ type: "objectDestroy", data: object });
        }
        return;
      }
      case RPC.MoveObject: {
        const object = MoveObjectCodec.decode!(new BitStream(body));
        if (object) {
          this.emitWorldEvent({ type: "objectMove", data: object });
        }
        return;
      }
      case RPC.StopObject: {
        const object = StopObjectCodec.decode!(new BitStream(body));
        if (object) {
          this.emitWorldEvent({ type: "objectStop", data: object });
        }
        return;
      }
      case RPC.SetObjectPosition: {
        const object = SetObjectPositionCodec.decode!(new BitStream(body));
        if (object) {
          this.emitWorldEvent({ type: "objectSetPosition", data: object });
        }
        return;
      }
      case RPC.SetObjectRotation: {
        const object = SetObjectRotationCodec.decode!(new BitStream(body));
        if (object) {
          this.emitWorldEvent({ type: "objectSetRotation", data: object });
        }
        return;
      }
      case RPC.PlayerCreatePickup: {
        // The id is CLIENT-mapped per player (open.mp pickup.hpp streamInForClient:
        // toClientID/reserveClientID) and is what RPC 131 must echo back.
        const pickup = PlayerCreatePickupCodec.decode!(new BitStream(body));
        if (pickup) {
          this.pickupsValue.set(pickup.PickupID, pickup);
          this.emitWorldEvent({ type: "pickupCreate", data: pickup });
        }
        return;
      }
      case RPC.PlayerDestroyPickup: {
        const pickup = PlayerDestroyPickupCodec.decode!(new BitStream(body));
        if (pickup) {
          this.pickupsValue.delete(pickup.PickupID);
          this.emitWorldEvent({ type: "pickupDestroy", data: pickup });
        }
        return;
      }
      // Script-shown HUD textdraws (player-scoped UI like dialogs — own bus): the
      // frozen codecs' decode doubles as the incoming parser; payloads relay
      // verbatim (the renderer's field names mirror these one-to-one).
      case RPC.PlayerShowTextDraw: {
        const draw = PlayerShowTextDrawCodec.decode!(new BitStream(body));
        if (draw) {
          const key = textdrawKey(draw.PlayerTextDraw, draw.TextDrawID);
          if (draw.Selectable) this.selectableTextdraws.add(key);
          else this.selectableTextdraws.delete(key);
          this.emitTextdraw({ type: "show", data: { ...draw, Text: this.fromWire(draw.Text) } });
        } else {
          this.log.push(`ShowTextDraw decode FAILED (${body.length} bytes)`);
        }
        return;
      }
      case RPC.PlayerHideTextDraw: {
        const hidden = PlayerHideTextDrawCodec.decode!(new BitStream(body));
        if (hidden) {
          this.selectableTextdraws.delete(textdrawKey(hidden.PlayerTextDraw, hidden.TextDrawID));
          this.emitTextdraw({ type: "hide", data: hidden });
        }
        return;
      }
      case RPC.PlayerBeginTextDrawSelect: {
        // RPC 83 (open.mp PlayerBeginTextDrawSelect: [bit Enable][u32 RGBA hover colour]).
        // The server's cancel is the SAME rpc with Enable = false; RPC 84 is object material.
        const select = PlayerBeginTextDrawSelectCodec.decode!(new BitStream(body));
        if (select === null) {
          this.log.push(`BeginTextDrawSelect decode FAILED (${body.length} bytes)`);
        } else if (select.Enable) {
          this.textdrawSelectValue = { hoverColour: select.Col };
          this.emitTextdrawSelect({ type: "begin", hoverColour: select.Col });
        } else if (this.textdrawSelectValue !== null) {
          this.textdrawSelectValue = null;
          this.emitTextdrawSelect({ type: "end" });
        }
        return;
      }
      case RPC.PlayerInitMenu: {
        // RPC 76 (open.mp menu.hpp PlayerInitMenu). Pooled by id; nothing is shown until RPC 77.
        const wireMenu = PlayerInitMenuCodec.decode!(new BitStream(body));
        const menu = wireMenu === null ? null : this.menuFromWire(wireMenu);
        if (menu === null) {
          this.log.push(`InitMenu rejected (${body.length} bytes)`);
        } else {
          this.menuPool.set(menu.id, menu);
          if (this.activeMenuId === menu.id) this.emitMenu({ type: "show", menu });
        }
        return;
      }
      case RPC.PlayerShowMenu: {
        // RPC 77: show a pooled menu (replaces the open one - the server keeps one id per player).
        const show = PlayerShowMenuCodec.decode!(new BitStream(body));
        const menu = show === null ? undefined : this.menuPool.get(show.MenuID);
        if (menu === undefined) {
          this.log.push(`ShowMenu ignored (unknown menu ${show?.MenuID ?? "?"})`);
        } else {
          this.activeMenuId = menu.id;
          this.emitMenu({ type: "show", menu });
        }
        return;
      }
      case RPC.PlayerHideMenu: {
        // RPC 78: the server only sends it for the menu it shows; ignore any other id.
        const hide = PlayerHideMenuCodec.decode!(new BitStream(body));
        if (hide !== null && hide.MenuID === this.activeMenuId) this.closeMenu();
        return;
      }
      case RPC.PlayerTextDrawSetString: {
        const set = PlayerTextDrawSetStringCodec.decode!(new BitStream(body));
        if (set) {
          this.emitTextdraw({ type: "setString", data: { ...set, Text: this.fromWire(set.Text) } });
        }
        return;
      }
      case RPC.SetPlayerHealth: {
        // Absolute f32 (player_impl.hpp setHealth): pickup heals/hurts and
        // scripted vitals. Rides foot sync until the game pushes a new value.
        const health = SetPlayerHealthCodec.decode!(new BitStream(body));
        if (health) {
          this.serverHealth = health.Health;
          this.log.push(`server health ${health.Health.toFixed(2)}`);
          this.emitPlayerEffect({ kind: "health", health: health.Health });
        }
        return;
      }
      case RPC.SetPlayerArmour: {
        const armour = SetPlayerArmourCodec.decode!(new BitStream(body));
        if (armour) {
          this.serverArmour = armour.Armour;
          this.log.push(`server armour ${armour.Armour.toFixed(2)}`);
          this.emitPlayerEffect({ kind: "armour", armour: armour.Armour });
        }
        return;
      }
      case RPC.GivePlayerWeapon: {
        // Weapon id + ammo (u32 pair) — the equip signal for the game layer.
        const weapon = GivePlayerWeaponCodec.decode!(new BitStream(body));
        if (weapon) {
          this.log.push(`server weapon ${weapon.Weapon} ammo ${weapon.Ammo}`);
          this.emitPlayerEffect({ kind: "weapon", weapon: weapon.Weapon, ammo: weapon.Ammo });
        }
        return;
      }
      // Server-owned environment (M5): the frozen codecs' decode doubles as the
      // incoming parser (same convention as the world/textdraw RPCs above).
      case RPC.SetPlayerWeather: {
        // RPC 152 — the global SetWeather broadcasts this to everyone, the
        // per-player setWeather sends it to one (both are the same struct).
        const weather = SetPlayerWeatherCodec.decode!(new BitStream(body));
        if (weather) {
          this.applyWorldState({ kind: "weather", weather: weather.WeatherID });
        }
        return;
      }
      case RPC.SetPlayerWorldTime: {
        // RPC 94 {Time u8 HOURS} — core_impl.hpp setWorldTime wraps mod 24.
        const time = SetPlayerWorldTimeCodec.decode!(new BitStream(body));
        if (time) {
          this.applyWorldState({ kind: "worldTime", minutes: (time.Time % 24) * 60 });
        }
        return;
      }
      case RPC.SetPlayerTime: {
        // RPC 29 {Hour u8, Minute u8} — per-player time WITH minutes.
        const time = SetPlayerTimeCodec.decode!(new BitStream(body));
        if (time) {
          this.applyWorldState({ kind: "worldTime", minutes: (time.Hour % 24) * 60 + time.Minute });
        }
        return;
      }
      case RPC.SetPlayerInterior: {
        // RPC 156 selects the renderer area; RPC 118 acknowledges accepted changes after the event.
        const interior = SetPlayerInteriorCodec.decode!(new BitStream(body));
        if (interior) {
          this.applyWorldState({ kind: "interior", interior: interior.Interior });
        }
        return;
      }
      case RPC.SetPlayerGravity: {
        // RPC 146 {Gravity f32} — tracked; no consumer yet.
        const gravity = SetPlayerGravityCodec.decode!(new BitStream(body));
        if (gravity) {
          this.applyWorldState({ kind: "gravity", gravity: gravity.Gravity });
        }
        return;
      }
      case RPC.SetPlayerPosition:
      case RPC.SetPlayerPositionFindZ: {
        // The server moved US (RPC 12 SetPlayerPosition / 13 …FindZ; open.mp
        // setPosition/FindZ reset the vehicle data first server-side). The
        // local position is client-authoritative in SA-MP, so the new spot
        // rides the outgoing foot sync (the vitals-override pattern) until the
        // game's own push lands on it; the event tells the renderer to
        // teleport the player (the F2 debug teleport path). FindZ asks the
        // vanilla client to ground the spot itself — we take Pos as-is.
        const pos =
          rpcId === RPC.SetPlayerPosition
            ? SetPlayerPositionCodec.decode!(new BitStream(body))
            : SetPlayerPositionFindZCodec.decode!(new BitStream(body));
        if (pos) {
          if (this.config.acceptedHitAttribution) this.lastDamage = null;
          this.serverPosition = { x: pos.Pos.x, y: pos.Pos.y, z: pos.Pos.z };
          this.log.push(
            `server position ${pos.Pos.x.toFixed(1)} ${pos.Pos.y.toFixed(1)} ${pos.Pos.z.toFixed(1)}`,
          );
          for (const cb of this.worldStateCbs) cb({ kind: "position", position: this.serverPosition });
        }
        return;
      }
      // World markers (M5-8): the frozen codecs' decode doubles as the incoming
      // parser (same convention as the world/textdraw RPCs); payloads relay
      // verbatim and the stores track the last state per id.
      case RPC.PlayerShowTextLabel: {
        const wireLabel = PlayerShowTextLabelCodec.decode!(new BitStream(body));
        const label = wireLabel && { ...wireLabel, Text: this.fromWire(wireLabel.Text) };
        if (label) {
          this.textLabelsValue.set(textLabelKey(label), label);
          this.emitTextLabel({ type: "show", data: label });
        } else {
          this.log.push(`ShowTextLabel decode FAILED (${body.length} bytes)`);
        }
        return;
      }
      case RPC.PlayerHideTextLabel: {
        const hidden = PlayerHideTextLabelCodec.decode!(new BitStream(body));
        if (hidden) {
          this.textLabelsValue.delete(textLabelKey(hidden));
          this.emitTextLabel({ type: "hide", data: hidden });
        }
        return;
      }
      case RPC.ShowGangZone: {
        const zone = ShowGangZoneCodec.decode!(new BitStream(body));
        if (zone) {
          this.gangZonesValue.set(zone.ID, { ...zone, FlashColor: null });
          this.emitGangZone({ type: "show", data: zone });
        }
        return;
      }
      case RPC.HideGangZone: {
        const zone = HideGangZoneCodec.decode!(new BitStream(body));
        if (zone) {
          this.gangZonesValue.delete(zone.ID);
          this.emitGangZone({ type: "hide", data: zone });
        }
        return;
      }
      case RPC.FlashGangZone: {
        const flash = FlashGangZoneCodec.decode!(new BitStream(body));
        if (flash) {
          const zone = this.gangZonesValue.get(flash.ID);
          if (zone) {
            zone.FlashColor = flash.Col;
          }
          this.emitGangZone({ type: "flash", data: flash });
        }
        return;
      }
      case RPC.StopFlashGangZone: {
        const stop = StopFlashGangZoneCodec.decode!(new BitStream(body));
        if (stop) {
          const zone = this.gangZonesValue.get(stop.ID);
          if (zone) {
            zone.FlashColor = null;
          }
          this.emitGangZone({ type: "stopFlash", data: stop });
        }
        return;
      }
      case RPC.SetCheckpoint: {
        const checkpoint = SetCheckpointCodec.decode!(new BitStream(body));
        if (checkpoint) {
          this.checkpointValue = checkpoint;
          this.emitCheckpoint({ type: "set", data: checkpoint });
        }
        return;
      }
      case RPC.DisableCheckpoint: {
        this.checkpointValue = null;
        this.emitCheckpoint({ type: "disable" });
        return;
      }
      case RPC.SetRaceCheckpoint: {
        const checkpoint = SetRaceCheckpointCodec.decode!(new BitStream(body));
        if (checkpoint) {
          this.raceCheckpointValue = checkpoint;
          this.emitCheckpoint({ type: "setRace", data: checkpoint });
        }
        return;
      }
      case RPC.DisableRaceCheckpoint: {
        this.raceCheckpointValue = null;
        this.emitCheckpoint({ type: "disableRace" });
        return;
      }
      case RPC.SetPlayerMapIcon: {
        const icon = SetPlayerMapIconCodec.decode!(new BitStream(body));
        if (icon) {
          this.mapIconsValue.set(icon.IconID, icon);
          this.emitMapIcon({ type: "set", data: icon });
        }
        return;
      }
      case RPC.RemovePlayerMapIcon: {
        const icon = RemovePlayerMapIconCodec.decode!(new BitStream(body));
        if (icon) {
          this.mapIconsValue.delete(icon.IconID);
          this.emitMapIcon({ type: "remove", data: icon });
        }
        return;
      }
      case RPC.AttachTrailer: {
        // RPC 148 (quirk: TrailerID is written FIRST on the wire — the frozen
        // codec handles it): a trailer got linked to a cab (the driver's 200
        // TrailerID field, or a script AttachTrailerToVehicle).
        const link = AttachTrailerCodec.decode!(new BitStream(body));
        if (link) {
          this.trailerLinksValue.set(link.VehicleID, link.TrailerID);
          this.log.push(`trailer ${link.TrailerID} attached to ${link.VehicleID}`);
          this.emitWorldEvent({ type: "trailerAttach", data: { cabId: link.VehicleID, trailerId: link.TrailerID } });
        }
        return;
      }
      case RPC.DetachTrailer: {
        // RPC 149 {VehicleID u16} — keyed by the CAB.
        const detach = DetachTrailerCodec.decode!(new BitStream(body));
        if (detach && this.trailerLinksValue.delete(detach.VehicleID)) {
          this.log.push(`trailer detached from ${detach.VehicleID}`);
          this.emitWorldEvent({ type: "trailerDetach", data: { cabId: detach.VehicleID } });
        }
        return;
      }
      case RPC.SetPlayerSpecialAction: {
        // RPC 88 {Action u8} — the script sets OUR special action (hands-up,
        // cellphone, …). Remote players' actions ride their foot sync instead.
        const action = SetPlayerSpecialActionCodec.decode!(new BitStream(body));
        if (action) {
          this.specialActionValue = action.Action;
          this.log.push(`special action ${action.Action}`);
          this.emitPlayerEffect({ kind: "specialAction", action: action.Action });
        }
        return;
      }
      case RPC.SetPlayerSkin: {
        // RPC 153 {PlayerID u16, Skin u32} — remotes land in the pool; OUR id
        // (login-time SetPlayerSkin is standard on public servers) lands in
        // selfSkin() and replaces the classSpawn model so the worker re-posts
        // `classSpawn` and the renderer re-skins the local ped.
        const skin = SetPlayerSkinCodec.decode!(new BitStream(body));
        if (skin) {
          const player = this.players.get(skin.PlayerID);
          if (player && player.skin !== skin.Skin) {
            player.skin = skin.Skin;
            this.emitBoardUpdate();
          } else if (!player && skin.PlayerID === (this.init?.PlayerID ?? -1) && this.selfSkinValue !== skin.Skin) {
            this.selfSkinValue = skin.Skin;
            if (this.classSpawn !== null) {
              this.classSpawn = { ...this.classSpawn, model: skin.Skin };
            }
            this.log.push(`own skin ${skin.Skin}`);
            this.emitBoardUpdate();
          }
        }
        return;
      }
      case RPC.PlayerQuit: {
        const quit = PlayerQuitCodec.decode!(new BitStream(body));
        if (quit) {
          this.retireFightingStyle(quit.PlayerID);
          this.players.delete(quit.PlayerID);
          this.lastRemotePositions.delete(quit.PlayerID);
          if (this.playerMarkersValue.delete(quit.PlayerID)) {
            this.emitPlayerMarkers({ type: "remove", playerId: quit.PlayerID });
          }
          // Their attached objects (RPC 113) leave with them (no Create=false follows a quit).
          for (const key of [...this.attachedObjectsValue.keys()]) {
            if (key.startsWith(`${quit.PlayerID}:`)) {
              this.attachedObjectsValue.delete(key);
            }
          }
          this.log.push(`player quit ${quit.PlayerID} reason=${quit.Reason}`);
          this.emitBoardUpdate();
        }
        return;
      }
      case RPC.SetPlayerColor: {
        const color = SetPlayerColorCodec.decode!(new BitStream(body));
        if (color) {
          const rgba = colourToRGBA(color.Col);
          const player = this.players.get(color.PlayerID);
          if (player) {
            player.color = rgba;
          } else if (color.PlayerID === (this.init?.PlayerID ?? -1)) {
            // Our own colour (the server sends RPC 72 SetPlayerColor to us too; we are not pooled).
            this.selfColor = rgba;
          }
          this.emitBoardUpdate();
        }
        return;
      }
      case RPC.ShowDialog: {
        const wireDialog = ShowDialogCodec.decode!(new BitStream(body));
        const dialog = wireDialog && {
          ...wireDialog,
          Title: this.fromWire(wireDialog.Title),
          FirstButton: this.fromWire(wireDialog.FirstButton),
          SecondButton: this.fromWire(wireDialog.SecondButton),
          Body: this.fromWire(wireDialog.Body),
        };
        if (dialog) {
          // ID -1 hides any open dialog; anything else replaces it (vanilla).
          this.currentDialogValue = dialog.ID === -1 ? null : dialog;
          this.dialogWireBodies.set(dialog, wireDialog.Body);
          this.log.push(`dialog ${dialog.ID} style=${dialog.Style} "${dialog.Title}"`);
          for (const cb of this.dialogCbs) cb(this.currentDialogValue);
        } else {
          this.log.push(`ShowDialog decode FAILED (${body.length} bytes)`);
        }
        return;
      }
      case RPC.SendPlayerScoresAndPings: {
        // The scoreboard reply: {id u16, score i32, ping u32}[] for EVERY
        // player incl. ourselves. Merge into the pool entries (last-known
        // values; the next request refreshes them) and remember our own row.
        const scores = SendPlayerScoresAndPingsCodec.decode!(new BitStream(body));
        if (scores && scores.Players.length > 0) {
          const selfId = this.init?.PlayerID;
          for (const entry of scores.Players) {
            if (entry.id === selfId) {
              this.selfScores = { score: entry.score, ping: entry.ping };
              continue;
            }
            const player = this.players.get(entry.id);
            if (player) {
              player.score = entry.score;
              player.ping = entry.ping;
            }
          }
          this.log.push(`scores+ping for ${scores.Players.length} players`);
          this.emitBoardUpdate();
        }
        return;
      }
      case RPC.GivePlayerMoney: {
        // Server->client delta: ADDS to our running total (negative works —
        // the frozen codec reads the i32 raw). A change re-pushes stats sync.
        const give = GivePlayerMoneyCodec.decode!(new BitStream(body));
        if (give) {
          this.setMoney(this.moneyValue + give.Money);
        }
        return;
      }
      case RPC.ResetPlayerMoney: {
        // Empty body: zero the total (RPC 20).
        this.setMoney(0);
        return;
      }
      case RPC.SendClientMessage: {
        const message = SendClientMessageCodec.decode!(new BitStream(body));
        if (message) {
          this.emitChat({ color: colourToRGBA(message.Col), text: this.fromWire(message.Message) });
        }
        return;
      }
      case RPC.PlayerChatMessage: {
        // What players said — INCLUDING our own lines: open.mp echoes them
        // back (sendChatMessageToAll -> PacketHelper::broadcast with no skip;
        // vanilla prints your own line only via that echo). Prefix the
        // sender's name and use their colour when known; our own id is not
        // pooled, so it maps to our name/colour here.
        const chat = PlayerChatMessageCodec.decode!(new BitStream(body));
        if (chat) {
          const sender = this.players.get(chat.PlayerID);
          const isSelf = chat.PlayerID === (this.init?.PlayerID ?? -1);
          const name = sender?.name ?? (isSelf ? this.selfNameValue : `player ${chat.PlayerID}`);
          const color = sender?.color ?? (isSelf ? this.selfColor : undefined) ?? 0xffffffff;
          this.emitChat({ color, text: `${name}: ${this.fromWire(chat.message)}` });
        }
        return;
      }
      case RPC.PlayerRequestClassResponse: {
        const response = PlayerRequestClassResponseCodec.decode!(new BitStream(body));
        if (!response) {
          this.log.push("class response decode FAILED");
          return;
        }
        this.classSpawn = {
          model: response.ModelID,
          position: response.Spawn,
          zAngle: response.ZAngle,
        };
        this.selfSkinValue = undefined; // the server re-skinned us from the class (classes_main.cpp setSkin)
        // Relay the reply verbatim (+ the requested id) in BOTH modes — the
        // auto mode's consumers ignore the bus, manual mode's panel lives on it.
        this.currentClassInfoValue = { ...response, classId: this.lastRequestedClass };
        this.log.push(
          `class ${this.currentClassInfoValue.classId}: skin=${response.ModelID} team=${response.TeamID}` +
            ` selectable=${response.Selectable}`,
        );
        for (const cb of this.classInfoCbs) cb(this.currentClassInfoValue);
        if (this.config.classSelection === true) {
          // Manual mode: the player picks — RPC 129 waits for requestSpawn()
          // (staying in classSelection keeps us sync-silent, like vanilla).
          return;
        }
        // Auto mode (default — every existing proof relies on this): ask to
        // spawn (empty body) as soon as the class data lands.
        this.wire.sendRpc(RPC.PlayerRequestSpawn, new Uint8Array(0));
        this.setState("spawnRequested");
        return;
      }
      case RPC.PlayerRequestSpawnResponse: {
        const response = PlayerRequestSpawnResponseCodec.decode!(new BitStream(body));
        if (!response) return;
        const allow = response.Allow;
        if (allow === 0) {
          this.handleSpawnDenied();
          return;
        }
        // Allow 2 is the server's SpawnPlayer native (ImmediatelySpawnPlayer),
        // including an intentional fresh life while already spawned. Allow 1
        // only answers our pending request; a duplicate must not reset vitals.
        const forceSpawn = allow === 2 && this.init !== null &&
          this.state !== "idle" && this.state !== "connecting" && this.state !== "denied";
        if (!forceSpawn && !(allow === 1 && this.state === "spawnRequested")) return;
        this.spawnRetries = 0;
        if (this.spawnRetryTimer !== null) {
          clearTimeout(this.spawnRetryTimer);
          this.spawnRetryTimer = null;
        }
        if (this.deathTimer !== null) {
          clearTimeout(this.deathTimer);
          this.deathTimer = null;
        }
        // Fresh life: class-default vitals (the vanilla client resets health on
        // spawn; a stale RPC 14/66 override must not ride the new sync loop).
        this.lastAimState = null;
        this.setAimState(null);
        this.serverHealth = null;
        this.serverArmour = null;
        this.serverPosition = null; // the game re-places at the class spawn too
        this.serverFacingAngle = null;
        this.serverRotation = null;
        // The LAST pushed state is the pre-death one (position of the corpse,
        // health 0): streaming it after respawn fights the server's re-seat /
        // spawn placement (standing bug (b)). Drop it so the fallback foot
        // state (class spawn, hp 100) flows until the game's first push.
        this.localState = null;
        // Every new life needs a fresh inventory acknowledgement, even if its
        // slots match the previous life. Discard a pending pre-death patch.
        this.resetWeaponSlots();
        // The respawned player walks: any leftover unoccupied/trailer/passenger
        // stream from the previous life ends (the tick sends either 209/210/211 or 207).
        this.unoccupiedState = null;
        this.trailerState = null;
        this.passengerState = null;
        if (this.config.acceptedHitAttribution) this.lastDamage = null;
        // Confirm spawn (empty body) and enter the sync loop.
        this.setState("spawned");
        this.emitPlayerEffect({ kind: "spawn", life: ++this.life });
        this.wire.sendRpc(RPC.PlayerSpawn, new Uint8Array(0));
        this.startSyncLoop();
        return;
      }
      // --- M5-10 (session half A): player effects, pool, UI buses, spectate,
      // environment. The frozen codecs' decode is the parser; empty-body RPCs
      // (21/74/162/42) are matched by id (the C++ read of 74 returns false, so
      // the codec yields null by design — the id IS the message).
      case RPC.TogglePlayerControllable: {
        // RPC 15 {Enable u8}: freeze/unfreeze movement + camera input (chat stays).
        const toggle = TogglePlayerControllableCodec.decode!(new BitStream(body));
        if (toggle) {
          this.controllableValue = toggle.Enable;
          this.log.push(`controllable ${toggle.Enable}`);
          this.emitPlayerEffect({ kind: "controllable", enabled: toggle.Enable });
        }
        return;
      }
      case RPC.SetPlayerFacingAngle: {
        // RPC 19 {Angle f32 DEGREES}: the script turned US. The heading is
        // client-authoritative on the wire, so its quaternion rides the
        // outgoing 207 (the RPC 12/13 position precedent) until the game's
        // push lands within SERVER_FACING_EPSILON_DEG — setLocalState clears it.
        const facing = SetPlayerFacingAngleCodec.decode!(new BitStream(body));
        if (facing) {
          this.serverFacingAngle = facing.Angle;
          this.serverRotation = quatFromZAngle(facing.Angle);
          this.log.push(`server facing angle ${facing.Angle.toFixed(1)}`);
          this.emitPlayerEffect({ kind: "facingAngle", angle: facing.Angle });
        }
        return;
      }
      case RPC.SetPlayerVelocity: {
        // RPC 90 {Velocity vec3} — applied by the game to the local body.
        const velocity = SetPlayerVelocityCodec.decode!(new BitStream(body));
        if (velocity) {
          this.emitPlayerEffect({ kind: "velocity", velocity: velocity.Velocity });
        }
        return;
      }
      case RPC.SetPlayerAmmo: {
        // RPC 145 {Weapon u8, Ammo u16}.
        const ammo = SetPlayerAmmoCodec.decode!(new BitStream(body));
        if (ammo) {
          this.emitPlayerEffect({ kind: "ammo", weapon: ammo.Weapon, ammo: ammo.Ammo });
        }
        return;
      }
      case RPC.SetPlayerArmedWeapon: {
        // RPC 67 {Weapon u32} (0 = fists; the server sends it whenever weapons are allowed).
        const armed = SetPlayerArmedWeaponCodec.decode!(new BitStream(body));
        if (armed) {
          this.emitPlayerEffect({ kind: "armedWeapon", weapon: armed.Weapon });
        }
        return;
      }
      case RPC.ResetPlayerWeapons:
        // RPC 21, empty body: clear the inventory.
        this.log.push("weapons reset");
        this.emitPlayerEffect({ kind: "resetWeapons" });
        return;
      case RPC.SetPlayerWantedLevel: {
        // RPC 133 {Level u8}.
        const wanted = SetPlayerWantedLevelCodec.decode!(new BitStream(body));
        if (wanted) {
          this.wantedLevelValue = wanted.Level;
          this.emitPlayerEffect({ kind: "wantedLevel", level: wanted.Level });
        }
        return;
      }
      case RPC.SetPlayerDrunkLevel: {
        // RPC 35 {Level i32}: stored and pushed at once in packet 205 (the
        // stats handler overwrites the server's drunkLevel_ with whatever we
        // send — a 0 here would have reset the script's value on the next
        // money change).
        const drunk = SetPlayerDrunkLevelCodec.decode!(new BitStream(body));
        if (drunk) {
          this.drunkLevelValue = drunk.Level;
          this.log.push(`drunk level ${drunk.Level}`);
          this.pushStatsSync();
          this.emitPlayerEffect({ kind: "drunkLevel", level: drunk.Level });
        }
        return;
      }
      case RPC.SetSpawnInfo: {
        // RPC 68 (class.hpp SetSpawnInfo::write, non-DL layout): the script
        // replaced our spawn — skin/position/DEGREES heading — for the next
        // respawn (the server's RPC 52 handler places us from the same class
        // data). The worker re-posts `classSpawn` on this change.
        const info = SetSpawnInfoCodec.decode!(new BitStream(body));
        if (info) {
          this.classSpawn = { model: info.ModelID, position: info.Spawn, zAngle: info.ZAngle };
          this.log.push(`spawn info: skin=${info.ModelID} at ${info.Spawn.x.toFixed(1)} ${info.Spawn.y.toFixed(1)} ${info.Spawn.z.toFixed(1)}`);
          this.emitPlayerEffect({ kind: "spawnInfo", data: info });
        }
        return;
      }
      case RPC.ForcePlayerClassSelection:
        // RPC 74, empty body: the NEXT respawn re-enters class selection.
        this.forceClassSelectionPending = true;
        this.log.push("class selection forced for the next respawn");
        this.emitPlayerEffect({ kind: "forceClassSelection" });
        return;
      case RPC.ShowPlayerNameTagForPlayer: {
        // RPC 80 {PlayerID u16, Show u8}: that remote's nametag for us.
        const tag = ShowPlayerNameTagForPlayerCodec.decode!(new BitStream(body));
        if (tag) {
          const player = this.players.get(tag.PlayerID);
          if (player) {
            player.nametagHidden = !tag.Show;
            this.emitBoardUpdate();
          }
          this.emitPlayerEffect({ kind: "nameTag", playerId: tag.PlayerID, show: tag.Show });
        }
        return;
      }
      case RPC.SetPlayerTeam: {
        // RPC 69 {PlayerID u16, Team u8} — broadcast to streamers INCLUDING
        // the player (player_impl.hpp setTeam, skipFrom false): ours is not
        // pooled, so it lands in selfTeam().
        const team = SetPlayerTeamCodec.decode!(new BitStream(body));
        if (team) {
          const player = this.players.get(team.PlayerID);
          if (player) {
            player.team = team.Team;
          } else if (team.PlayerID === (this.init?.PlayerID ?? -1)) {
            this.selfTeamValue = team.Team;
          }
          this.log.push(`team of ${team.PlayerID} = ${team.Team}`);
          this.emitBoardUpdate();
        }
        return;
      }
      case RPC.SetPlayerName: {
        // RPC 11 {PlayerID u16, Name dynstr8, Success u8} — pool-wide
        // broadcast (player.cpp setName); applied only when Success != 0.
        const wireRename = SetPlayerNameCodec.decode!(new BitStream(body));
        const rename = wireRename && { ...wireRename, Name: this.fromWire(wireRename.Name) };
        if (rename && rename.Success !== 0) {
          const player = this.players.get(rename.PlayerID);
          if (player) {
            player.name = rename.Name;
          } else if (rename.PlayerID === (this.init?.PlayerID ?? -1)) {
            this.selfNameValue = rename.Name;
          }
          this.log.push(`player ${rename.PlayerID} renamed "${rename.Name}"`);
          this.emitBoardUpdate();
        }
        return;
      }
      case RPC.SetPlayerFightingStyle: {
        // RPC89 is state only: preserve the received u8, including unknown styles.
        const style = SetPlayerFightingStyleCodec.decode!(new BitStream(body));
        if (style) {
          this.fightingStyles.set(style.PlayerID, style.Style);
          this.emitPlayerEffect({ kind: "fightingStyle", playerId: style.PlayerID, style: style.Style });
          this.log.push(`fighting style of ${style.PlayerID} = ${style.Style}`);
        }
        return;
      }
      case RPC.SetPlayerSkillLevel: {
        // RPC 34 {PlayerID u16, SkillType u32, SkillLevel u16}; retain the existing diagnostic log.
        const skill = SetPlayerSkillLevelCodec.decode!(new BitStream(body));
        if (skill) {
          this.log.push(`skill ${skill.SkillType} of ${skill.PlayerID} = ${skill.SkillLevel}`);
          if (Number.isInteger(skill.SkillType) && skill.SkillType >= 0 && skill.SkillType <= 10 &&
              Number.isInteger(skill.SkillLevel) && skill.SkillLevel >= 0 && skill.SkillLevel <= 0xffff) {
            this.emitPlayerEffect({ kind: "skillLevel", playerId: skill.PlayerID, skillType: skill.SkillType, level: skill.SkillLevel });
          }
        }
        return;
      }
      case RPC.SendGameText: {
        // RPC 73 {Style u32, Time u32, Text dynstr32} (core.hpp SendGameText::write).
        const wireText = SendGameTextCodec.decode!(new BitStream(body));
        const text = wireText && { ...wireText, Text: this.fromWire(wireText.Text) };
        if (text) {
          this.log.push(`game text style=${text.Style} ${text.Time}ms "${text.Text}"`);
          for (const cb of this.gameTextCbs) cb(text);
        } else {
          this.log.push(`SendGameText decode FAILED (${body.length} bytes)`);
        }
        return;
      }
      case RPC.PlayerPlaySound: {
        // RPC 16 {SoundID u32, Position vec3}.
        const sound = PlayerPlaySoundCodec.decode!(new BitStream(body));
        if (sound) {
          this.log.push(`sound ${sound.SoundID}`);
          for (const cb of this.soundCbs) cb(sound);
        }
        return;
      }
      case RPC.SetPlayerCameraPosition: {
        // RPC 157 {Pos vec3}.
        const camera = SetPlayerCameraPositionCodec.decode!(new BitStream(body));
        if (camera) {
          this.cameraValue.position = camera;
          this.emitCamera({ type: "position", data: camera });
        }
        return;
      }
      case RPC.SetPlayerCameraLookAt: {
        // RPC 158 {Pos vec3, CutType u8}.
        const lookAt = SetPlayerCameraLookAtCodec.decode!(new BitStream(body));
        if (lookAt) {
          this.cameraValue.lookAt = lookAt;
          this.emitCamera({ type: "lookAt", data: lookAt });
        }
        return;
      }
      case RPC.SetPlayerCameraBehindPlayer:
        // RPC 162, empty body: every camera override is released.
        this.cameraValue = emptyCamera();
        this.log.push("camera behind player");
        this.emitCamera({ type: "behindPlayer" });
        return;
      case RPC.InterpolateCamera: {
        // RPC 82 {PosSet bit, From vec3, To vec3, Time u32, Cut u8} — one RPC
        // per axis: PosSet true = the position, false = the look-at.
        const interp = InterpolateCameraCodec.decode!(new BitStream(body));
        if (interp) {
          if (interp.PosSet) {
            this.cameraValue.interpolatePosition = interp;
          } else {
            this.cameraValue.interpolateLookAt = interp;
          }
          this.emitCamera({ type: "interpolate", data: interp });
        }
        return;
      }
      case RPC.AttachCameraToObject: {
        // RPC 81 {ObjectID u16}.
        const attach = AttachCameraToObjectCodec.decode!(new BitStream(body));
        if (attach) {
          this.cameraValue.attachedObject = attach.ObjectID;
          this.emitCamera({ type: "attachToObject", data: attach });
        }
        return;
      }
      case RPC.SendDeathMessage: {
        // RPC 55 {KillerID u16 (0xFFFF none), PlayerID u16, reason u8} — the kill feed line.
        const message = SendDeathMessageCodec.decode!(new BitStream(body));
        if (message) {
          this.log.push(`death message ${message.KillerID} -> ${message.PlayerID} reason=${message.reason}`);
          for (const cb of this.deathMessageCbs) cb(message);
        }
        return;
      }
      case RPC.SetPlayerChatBubble: {
        // RPC 59 {PlayerID u16, Col rgba, DrawDistance f32, ExpireTime u32, Text dynstr8}
        // — sent to the author's STREAMERS only (setChatBubble skipFrom true).
        const wireBubble = SetPlayerChatBubbleCodec.decode!(new BitStream(body));
        const bubble = wireBubble && { ...wireBubble, Text: this.fromWire(wireBubble.Text) };
        if (bubble) {
          this.log.push(`chat bubble of ${bubble.PlayerID}: "${bubble.Text}"`);
          for (const cb of this.chatBubbleCbs) cb(bubble);
        }
        return;
      }
      case RPC.ApplyPlayerAnimation: {
        // RPC 86 {PlayerID u16, lib, name, delta f32, loop/lockX/lockY/freeze bits, time u32}.
        const anim = ApplyPlayerAnimationCodec.decode!(new BitStream(body));
        if (anim) {
          this.log.push(`animation ${anim.Anim.lib}:${anim.Anim.name} on ${anim.PlayerID}`);
          this.emitAnimation({ type: "apply", data: anim });
        }
        return;
      }
      case RPC.ClearPlayerTasks: {
        // RPC 87 ClearPlayerTasks {PlayerID u16} = ClearAnimations.
        const clear = ClearPlayerTasksCodec.decode!(new BitStream(body));
        if (clear) {
          this.emitAnimation({ type: "clear", playerId: clear.PlayerID });
        }
        return;
      }
      case RPC.PlayAudioStreamForPlayer: {
        // RPC 41 {URL dynstr8, Position vec3, Distance f32, Usepos u8}.
        const stream = PlayAudioStreamForPlayerCodec.decode!(new BitStream(body));
        if (stream) {
          this.log.push(`audio stream ${stream.URL}`);
          this.emitAudioStream({ type: "play", data: stream });
        }
        return;
      }
      case RPC.StopAudioStreamForPlayer:
        // RPC 42, empty body.
        this.emitAudioStream({ type: "stop" });
        return;
      case RPC.TogglePlayerSpectating: {
        // RPC 124 {Enable u32} (core.hpp writes a UINT32). See setSpectating().
        const toggle = TogglePlayerSpectatingCodec.decode!(new BitStream(body));
        if (toggle) {
          this.setSpectating(toggle.Enable);
        }
        return;
      }
      case RPC.PlayerSpectatePlayer: {
        // RPC 126 {PlayerID u16, SpecCamMode u8}: the target (open.mp toggled
        // spectating on first — 124 precedes — but the vanilla script order
        // is not guaranteed, so the target implies enabled).
        const spec = PlayerSpectatePlayerCodec.decode!(new BitStream(body));
        if (spec) {
          if (!this.spectateValue.enabled) {
            this.setSpectating(true);
          }
          this.spectateValue.target = { kind: "player", playerId: spec.PlayerID, mode: spec.SpecCamMode };
          this.log.push(`spectating player ${spec.PlayerID} (mode ${spec.SpecCamMode})`);
          for (const cb of this.spectateCbs) cb({ type: "player", data: spec });
        }
        return;
      }
      case RPC.PlayerSpectateVehicle: {
        // RPC 127 {VehicleID u16, SpecCamMode u8}.
        const spec = PlayerSpectateVehicleCodec.decode!(new BitStream(body));
        if (spec) {
          if (!this.spectateValue.enabled) {
            this.setSpectating(true);
          }
          this.spectateValue.target = { kind: "vehicle", vehicleId: spec.VehicleID, mode: spec.SpecCamMode };
          this.log.push(`spectating vehicle ${spec.VehicleID} (mode ${spec.SpecCamMode})`);
          for (const cb of this.spectateCbs) cb({ type: "vehicle", data: spec });
        }
        return;
      }
      case RPC.SetPlayerVirtualWorld: {
        // RPC 48 {worldId i32} — open.mp sends it to 0.3.DL clients only
        // (player_impl.hpp setVirtualWorld returns early for 0.3.7); tracked anyway.
        const world = SetPlayerVirtualWorldCodec.decode!(new BitStream(body));
        if (world) {
          this.applyWorldState({ kind: "virtualWorld", worldId: world.worldId });
        }
        return;
      }
      case RPC.SetWorldBounds: {
        // RPC 17 {coords vec4} = {xMax, xMin, yMax, yMin} (SetPlayerWorldBounds' order).
        const bounds = SetWorldBoundsCodec.decode!(new BitStream(body));
        if (bounds) {
          this.applyWorldState({ kind: "worldBounds", bounds: bounds.coords });
        }
        return;
      }
      case RPC.TogglePlayerClock: {
        // RPC 30 {Toggle u8}.
        const clock = TogglePlayerClockCodec.decode!(new BitStream(body));
        if (clock) {
          this.applyWorldState({ kind: "clock", shown: clock.Toggle });
        }
        return;
      }
      case RPC.ToggleWidescreen: {
        // RPC 111 {enable u8}.
        const wide = ToggleWidescreenCodec.decode!(new BitStream(body));
        if (wide) {
          this.applyWorldState({ kind: "widescreen", enabled: wide.enable });
        }
        return;
      }
      // --- M5-10 (session half B): script vehicle state — the frozen codecs'
      // decode is the parser; the `vehicles` pool entry is patched BEFORE the
      // event fires so a reader inside the callback already sees it. Every one
      // of these is open.mp `broadcastToSome(rpc, streamedFor_)` (vehicle.cpp)
      // — streamers only, the driver included — except 91 (driver only).
      case RPC.SetVehicleHealth: {
        // RPC 147 {VehicleID u16, health f32} (Vehicle::setHealth).
        const health = SetVehicleHealthCodec.decode!(new BitStream(body));
        if (health) {
          const vehicle = this.vehicles.get(health.VehicleID);
          if (vehicle) vehicle.Health = health.health;
          this.log.push(`vehicle ${health.VehicleID} health ${health.health.toFixed(1)}`);
          this.emitVehicleEvent({ type: "health", data: health });
        }
        return;
      }
      case RPC.SetVehiclePosition: {
        // RPC 159 {VehicleID u16, position vec3} (Vehicle::setPosition — a script teleport of the car).
        const position = SetVehiclePositionCodec.decode!(new BitStream(body));
        if (position) {
          const vehicle = this.vehicles.get(position.VehicleID);
          if (vehicle) vehicle.Position = { ...position.position };
          this.log.push(`vehicle ${position.VehicleID} position ${position.position.x.toFixed(1)} ${position.position.y.toFixed(1)} ${position.position.z.toFixed(1)}`);
          this.emitVehicleEvent({ type: "position", data: position });
        }
        return;
      }
      case RPC.SetVehicleZAngle: {
        // RPC 160 {VehicleID u16, angle f32 DEGREES} (Vehicle::setZAngle keeps pitch/roll).
        const angle = SetVehicleZAngleCodec.decode!(new BitStream(body));
        if (angle) {
          const vehicle = this.vehicles.get(angle.VehicleID);
          if (vehicle) vehicle.Angle = angle.angle;
          this.log.push(`vehicle ${angle.VehicleID} angle ${angle.angle.toFixed(1)}`);
          this.emitVehicleEvent({ type: "zAngle", data: angle });
        }
        return;
      }
      case RPC.SetVehicleVelocity: {
        // RPC 91 {Type u8 (0 linear / 1 angular), Velocity vec3}: NO vehicle
        // id — open.mp sends it to the DRIVER of the vehicle (Vehicle::setVelocity
        // returns without one), so it targets the car we drive.
        const velocity = SetVehicleVelocityCodec.decode!(new BitStream(body));
        if (velocity) {
          this.log.push(`vehicle velocity type=${velocity.Type} ${velocity.Velocity.x.toFixed(2)} ${velocity.Velocity.y.toFixed(2)} ${velocity.Velocity.z.toFixed(2)}`);
          this.emitVehicleEvent({ type: "velocity", data: velocity });
        }
        return;
      }
      case RPC.SetVehicleParams: {
        // RPC 24 {VehicleID u16, 16 x i8 params (-1 = unset)} (SetVehicleParamsEx / doors / windows; also re-sent on stream-in when set).
        const params = SetVehicleParamsCodec.decode!(new BitStream(body));
        if (params) {
          const vehicle = this.vehicles.get(params.VehicleID);
          if (vehicle) vehicle.Params = { ...params.params };
          this.log.push(`vehicle ${params.VehicleID} params engine=${params.params.engine} lights=${params.params.lights} doors=${params.params.doors}`);
          this.emitVehicleEvent({ type: "params", data: params });
        }
        return;
      }
      case RPC.SetVehiclePlate: {
        // RPC 123 {VehicleID u16, plate dynstr8} (sent on stream-in too when not the default "XYZSR998").
        const wirePlate = SetVehiclePlateCodec.decode!(new BitStream(body));
        const plate = wirePlate && { ...wirePlate, plate: this.fromWire(wirePlate.plate) };
        if (plate) {
          const vehicle = this.vehicles.get(plate.VehicleID);
          if (vehicle) vehicle.Plate = plate.plate;
          this.log.push(`vehicle ${plate.VehicleID} plate "${plate.plate}"`);
          this.emitVehicleEvent({ type: "plate", data: plate });
        }
        return;
      }
      case RPC.SetVehicleDamageStatus: {
        // RPC 106 {VehicleID u16, Panel u32, Door u32, Light u8, Tyre u8} —
        // Panel BEFORE Door on the wire (the codec handles it); the server
        // also relays other drivers' damage reports with it.
        const damage = SetVehicleDamageStatusCodec.decode!(new BitStream(body));
        if (damage) {
          const vehicle = this.vehicles.get(damage.VehicleID);
          if (vehicle) {
            vehicle.PanelDamage = damage.PanelStatus;
            vehicle.DoorDamage = damage.DoorStatus;
            vehicle.LightDamage = damage.LightStatus;
            vehicle.TyreDamage = damage.TyreStatus;
          }
          this.log.push(`vehicle ${damage.VehicleID} damage panels=${damage.PanelStatus} doors=${damage.DoorStatus} lights=${damage.LightStatus} tyres=${damage.TyreStatus}`);
          this.emitVehicleEvent({ type: "damageStatus", data: damage });
        }
        return;
      }
      case RPC.VehicleDeath: {
        // RPC 136 {VehicleID u16} arriving from the server (open.mp itself only
        // READS it — the death is client-reported, see reportVehicleDeath — but
        // the id is shared, so a server-side VehicleDeath relays verbatim).
        const death = VehicleDeathCodec.decode!(new BitStream(body));
        if (death) {
          this.log.push(`vehicle ${death.VehicleID} death`);
          this.emitVehicleEvent({ type: "death", data: death });
        }
        return;
      }
      case RPC.LinkVehicleToInterior: {
        // RPC 65 {VehicleID u16, InteriorID u8} (also re-sent on stream-in when non-zero).
        const interior = LinkVehicleToInteriorCodec.decode!(new BitStream(body));
        if (interior) {
          const vehicle = this.vehicles.get(interior.VehicleID);
          if (vehicle) vehicle.Interior = interior.InteriorID;
          this.log.push(`vehicle ${interior.VehicleID} interior ${interior.InteriorID}`);
          this.emitVehicleEvent({ type: "interior", data: interior });
        }
        return;
      }
      case RPC.RemoveVehicleComponent: {
        // RPC 57 {VehicleID u16, Component u16} (Vehicle::removeComponent zeroes
        // the slot holding it, then broadcasts regardless). AddVehicleComponent
        // rides the SCM-event RPC (`ModsAdded`): `Mods` only ever loses entries here.
        const removal = RemoveVehicleComponentCodec.decode!(new BitStream(body));
        if (removal) {
          const vehicle = this.vehicles.get(removal.VehicleID);
          if (vehicle) {
            vehicle.Mods = vehicle.Mods.map((mod) => (mod === removal.Component ? 0 : mod));
            if (vehicle.ModsAdded) vehicle.ModsAdded = vehicle.ModsAdded.filter((mod) => mod !== removal.Component);
          }
          this.log.push(`vehicle ${removal.VehicleID} component ${removal.Component} removed`);
          this.emitVehicleEvent({ type: "removeComponent", data: removal });
        }
        return;
      }
      case RPC.SCMEvent: {
        // RPC 96 server->client {PlayerID u16, EventType u32, VehicleID u32, Arg1 u32, Arg2 u32}
        // (core.hpp SCMEvent::write). SetColour, SetPaintjob and AddComponent are consumed; the
        // mod-shop enter/exit type and unknown types stay logged no-ops. PlayerID is INVALID_PLAYER_ID
        // for a live broadcast and the recipient for the post-stream-in AddComponent (vehicle.cpp:74):
        // neither changes what the event means.
        const scm = decodeSCMEvent(body);
        if (scm === null) return;
        const vehicle = this.vehicles.get(scm.VehicleID);
        switch (scm.EventType) {
          case VEHICLE_SCM_EVENT.SetColour: {
            // Unknown / not streamed in: nothing to patch (the next stream-in carries BodyColour1/2).
            if (!vehicle) return;
            // The broadcast carries the RAW script values; the server keeps `& 0xFF` (Vehicle::setColour) and
            // streams that back in, so mask here and a live change matches what a re-stream paints.
            const colour1 = scm.Arg1 & MAX_VEHICLE_COLOUR;
            const colour2 = scm.Arg2 & MAX_VEHICLE_COLOUR;
            vehicle.Colour1 = colour1;
            vehicle.Colour2 = colour2;
            vehicle.BodyColour1 = colour1;
            vehicle.BodyColour2 = colour2;
            this.log.push(`vehicle ${scm.VehicleID} colour ${colour1}/${colour2}`);
            this.emitVehicleEvent({ type: "colour", data: { VehicleID: scm.VehicleID, Colour1: colour1, Colour2: colour2 } });
            return;
          }
          case VEHICLE_SCM_EVENT.SetPaintjob: {
            if (!vehicle) return;
            // The server stores `paintjob + 1` and streams it in as a u8 (Vehicle::setPaintJob / streamIn), so a
            // live change is masked the same way: 0-2 -> 1-3, 3 -> 4 (no such paintjob), 255 and -1 -> 0 (none).
            const paintjob = (scm.Arg1 + 1) & 0xff;
            vehicle.Paintjob = paintjob;
            this.log.push(`vehicle ${scm.VehicleID} paintjob ${paintjob}`);
            this.emitVehicleEvent({ type: "paintjob", data: { VehicleID: scm.VehicleID, Paintjob: paintjob } });
            return;
          }
          case VEHICLE_SCM_EVENT.AddComponent: {
            if (!vehicle) return;
            // Only the component model ids exist on the wire (1000-1193; the u8 stream-in packing `id - 999`
            // cannot carry more). Anything else is a script/server bug: dropped, not clamped.
            if (!isVehicleComponentId(scm.Arg1)) {
              this.log.push(`vehicle ${scm.VehicleID} component ${scm.Arg1} ignored (not a component id)`);
              return;
            }
            const added = (vehicle.ModsAdded ?? []).filter((mod) => mod !== scm.Arg1);
            added.push(scm.Arg1);
            vehicle.ModsAdded = added.slice(-MAX_ADDED_COMPONENTS);
            this.log.push(`vehicle ${scm.VehicleID} component ${scm.Arg1} added`);
            this.emitVehicleEvent({ type: "component", data: { VehicleID: scm.VehicleID, Component: scm.Arg1 } });
            return;
          }
          default:
            this.log.push(`vehicle ${scm.VehicleID} scm event ${scm.EventType} ignored`);
            return;
        }
      }
      // Remote seat changes (RPC 26 EnterVehicle / 154 ExitVehicle in their
      // SERVER->client broadcast forms — the ids are shared with our own
      // client->server announcements; vehicles_impl.hpp broadcastToStreamed
      // with skipFrom, so our own never come back).
      case RPC.EnterVehicle: {
        // {PlayerID u16, VehicleID u16, Passenger u8}.
        const enter = EnterVehicleCodec.decode!(new BitStream(body));
        if (enter) {
          this.log.push(`player ${enter.PlayerID} entering vehicle ${enter.VehicleID}${enter.Passenger ? " (passenger)" : ""}`);
          this.emitRemoteUpdate({ type: "enterVehicle", playerId: enter.PlayerID, data: { vehicleId: enter.VehicleID, passenger: enter.Passenger !== 0 } });
        }
        return;
      }
      case RPC.ExitVehicle: {
        // {PlayerID u16, VehicleID u16}.
        const exit = ExitVehicleCodec.decode!(new BitStream(body));
        if (exit) {
          this.log.push(`player ${exit.PlayerID} leaving vehicle ${exit.VehicleID}`);
          this.emitRemoteUpdate({ type: "exitVehicle", playerId: exit.PlayerID, data: { vehicleId: exit.VehicleID } });
        }
        return;
      }
      // Script actors (actor.hpp): 171 is the per-player stream-in (re-sent on
      // every restream — a skin change — so ids replace), 172 the stream-out;
      // 173-178 broadcast to the actor's streamers.
      case RPC.ShowActorForPlayer: {
        // {ActorID u16, SkinID u32, [CustomSkin u32 — DL recipients ONLY], Position
        // vec3, Angle f32 DEGREES, Health f32, Invulnerable u8} (actor.hpp write
        // gates CustomSkin on isDL). The frozen codec reads CustomSkin
        // unconditionally — the PlayerStreamIn bug class — so the 0.3.7 body
        // (27 bytes) is decoded by hand; the DL body (31 bytes) through the codec.
        const show = decodeShowActor(body);
        if (show) {
          this.actorsValue.set(show.ActorID, { ...show, Animation: null });
          this.log.push(`actor ${show.ActorID} shown skin=${show.SkinID} hp=${show.Health.toFixed(0)}`);
          this.emitActor({ type: "show", data: show });
        } else {
          this.log.push(`ShowActorForPlayer decode FAILED (${body.length} bytes)`);
        }
        return;
      }
      case RPC.HideActorForPlayer: {
        const hide = HideActorForPlayerCodec.decode!(new BitStream(body));
        if (hide) {
          this.actorsValue.delete(hide.ActorID);
          this.log.push(`actor ${hide.ActorID} hidden`);
          this.emitActor({ type: "hide", data: hide });
        }
        return;
      }
      case RPC.ApplyActorAnimationForPlayer: {
        const anim = ApplyActorAnimationForPlayerCodec.decode!(new BitStream(body));
        if (anim) {
          const actor = this.actorsValue.get(anim.ActorID);
          if (actor) actor.Animation = { ...anim.Anim };
          this.log.push(`actor ${anim.ActorID} animation ${anim.Anim.lib}:${anim.Anim.name}`);
          this.emitActor({ type: "animation", data: anim });
        }
        return;
      }
      case RPC.ClearActorAnimationsForPlayer: {
        const clear = ClearActorAnimationsForPlayerCodec.decode!(new BitStream(body));
        if (clear) {
          const actor = this.actorsValue.get(clear.ActorID);
          if (actor) actor.Animation = null;
          this.emitActor({ type: "clearAnimations", data: clear });
        }
        return;
      }
      case RPC.SetActorFacingAngleForPlayer: {
        const facing = SetActorFacingAngleForPlayerCodec.decode!(new BitStream(body));
        if (facing) {
          const actor = this.actorsValue.get(facing.ActorID);
          if (actor) actor.Angle = facing.Angle;
          this.emitActor({ type: "facingAngle", data: facing });
        }
        return;
      }
      case RPC.SetActorPosForPlayer: {
        const pos = SetActorPosForPlayerCodec.decode!(new BitStream(body));
        if (pos) {
          const actor = this.actorsValue.get(pos.ActorID);
          if (actor) actor.Position = { ...pos.Pos };
          this.emitActor({ type: "position", data: pos });
        }
        return;
      }
      case RPC.SetActorHealthForPlayer: {
        const health = SetActorHealthForPlayerCodec.decode!(new BitStream(body));
        if (health) {
          const actor = this.actorsValue.get(health.ActorID);
          if (actor) actor.Health = health.Health;
          this.emitActor({ type: "health", data: health });
        }
        return;
      }
      // World additions (player_impl.hpp / objects): verbatim + tracked.
      case RPC.CreateExplosion: {
        // RPC 79 {vec vec3, type u32, radius f32} — sent to us alone (CreateExplosionForPlayer) or to everyone in range.
        const explosion = CreateExplosionCodec.decode!(new BitStream(body));
        if (explosion) {
          this.log.push(`explosion type=${explosion.type} r=${explosion.radius} at ${explosion.vec.x.toFixed(1)} ${explosion.vec.y.toFixed(1)} ${explosion.vec.z.toFixed(1)}`);
          this.emitWorldEvent({ type: "explosion", data: explosion });
        }
        return;
      }
      case RPC.RemoveBuildingForPlayer: {
        // RPC 43 {ModelID u32, Position vec3, Radius f32} (removeDefaultObjects — sent once per call, never replayed).
        const removal = RemoveBuildingForPlayerCodec.decode!(new BitStream(body));
        if (removal) {
          this.removedBuildingsValue.push(removal);
          this.emitWorldEvent({ type: "removeBuilding", data: removal });
        }
        return;
      }
      case RPC.SetPlayerObjectMaterial: {
        // RPC 84 {ObjectID u16, type u8, MaterialID u8, body} — open.mp sends
        // it for PLAYER objects (global SetObjectMaterial re-creates the object
        // with its Materials inside the CreateObject instead).
        const wireMaterial = SetPlayerObjectMaterialCodec.decode!(new BitStream(body));
        const material = wireMaterial && { ...wireMaterial, MaterialData: this.materialFromWire(wireMaterial.MaterialData) };
        if (material) {
          this.objectMaterialsValue.set(`${material.ObjectID}:${material.MaterialID}`, material);
          this.log.push(`object ${material.ObjectID} material ${material.MaterialID} type=${material.MaterialData.type}`);
          this.emitWorldEvent({ type: "objectMaterial", data: material });
        } else {
          this.log.push(`SetPlayerObjectMaterial decode FAILED (${body.length} bytes)`);
        }
        return;
      }
      case RPC.AttachObjectToPlayer: {
        // RPC 75 {ObjectID u16, PlayerID u16, Offset vec3, Rotation vec3} — the object rides that player (bones = O2).
        const attach = AttachObjectToPlayerCodec.decode!(new BitStream(body));
        if (attach) {
          this.objectAttachmentsValue.set(attach.ObjectID, attach);
          this.log.push(`object ${attach.ObjectID} attached to player ${attach.PlayerID}`);
          this.emitWorldEvent({ type: "attachObjectToPlayer", data: attach });
        }
        return;
      }
      case RPC.SetPlayerAttachedObject: {
        // RPC 113 {PlayerID u16, Index u32, Create bit, [model u32, bone u32,
        // offset/rotation/scale vec3, colour1/2 ABGR u32 — only when Create]}
        // (object.hpp write). The frozen codec decodes the Create=true form;
        // the remove form stops after the bit, so it is split by hand here.
        const head = new BitStream(body);
        const playerId = head.readU16();
        const index = head.readU32();
        const create = head.readBit();
        if (playerId === null || index === null || create === null) {
          return;
        }
        const key = `${playerId}:${index}`;
        if (!create) {
          this.attachedObjectsValue.delete(key);
          const removed: SetPlayerAttachedObject = { PlayerID: playerId, Index: index, Create: false, AttachmentData: emptyAttachmentSlot() };
          this.log.push(`attached object ${index} of player ${playerId} removed`);
          this.emitWorldEvent({ type: "attachedObject", data: removed });
          return;
        }
        const attached = SetPlayerAttachedObjectCodec.decode!(new BitStream(body));
        if (attached) {
          this.attachedObjectsValue.set(key, attached);
          this.log.push(`attached object ${index} of player ${playerId}: model ${attached.AttachmentData.model} bone ${attached.AttachmentData.bone}`);
          this.emitWorldEvent({ type: "attachedObject", data: attached });
        } else {
          this.log.push(`SetPlayerAttachedObject decode FAILED (${body.length} bytes)`);
        }
        return;
      }
      case RPC.ClientCheck: {
        // RPC 103 ClientCheck (open.mp core.hpp:1530; RPC_ClientCheck "\x67").
        // Challenge server->us {u8 Type, u32 Address, u16 Offset, u16 Count};
        // the vanilla client answers on the SAME RPC id with {u8 Type,
        // u32 Address, u8 Results}. Honest-answer policy
        // (samp-web/docs/HISTORY.md#clientcheck-2026-10-28): only the 0x48 timing probe
        // is answered — with our own uptime, the one value this browser client
        // can compute truthfully. The memory/entity checks (0x45/0x46/0x47/5/2)
        // checksum native process structures we do not possess, so they stay
        // UNANSWERED and counted — never fabricated. Guard violations and
        // unknown types stay silent exactly like the vanilla handler.
        const parsed = handleClientCheckBody(body, this.clientCheckUptimeMs());
        this.clientCheckStats.received++;
        if (parsed === null) {
          this.clientCheckStats.byReason.malformed++;
          this.clientCheckStats.unanswered++;
          this.log.push(`clientcheck MALFORMED (${body.length} bytes)`);
          return;
        }
        const { challenge, decision } = parsed;
        if (decision.action === "reply") {
          this.clientCheckStats.replied++;
          this.wire.sendRpc(RPC.ClientCheck, encodeClientCheckReply(decision.reply));
          this.log.push(`clientcheck type=${challenge.type} replied address=${decision.reply.address}`);
          return;
        }
        this.clientCheckStats.byReason[decision.reason]++;
        this.clientCheckStats.unanswered++;
        this.log.push(`clientcheck type=${challenge.type} unanswered (${decision.reason})`);
        return;
      }
      default:
        return;
    }
  }

  /**
   * M5-10 vehicle-id reconciliation: a vehicle id just vanished for us (RPC
   * 165 stream-out / destroy, or RPC 71 took us out of it) — every local
   * stream that still names it stops at once, the seat record goes, and the
   * trailer links it took part in are dropped. The next tick falls back to
   * foot sync from the pushed/fallback foot state; to keep that first 207 from
   * carrying a stale pre-drive position, the foot state is re-based on the
   * vehicle's last pushed position (where we actually are).
   */
  private reconcileVanishedVehicle(vehicleId: number, why: string): void {
    this.pendingVehiclePartDamage = this.pendingVehiclePartDamage.filter(row => row.vehicleId !== vehicleId);
    this.clearVehicleAnnouncements(vehicleId);
    let modeChanged = false;
    const rebase = (position: { x: number; y: number; z: number }, health?: number, armour?: number): void => {
      const base = this.localState ?? this.fallbackFootState() ?? { position };
      this.localState = { ...base, position: { ...position }, velocity: { x: 0, y: 0, z: 0 }, health: health ?? base.health, armour: armour ?? base.armour };
    };
    if (this.vehicleState?.vehicleId === vehicleId) {
      rebase(this.vehicleState.position, this.vehicleState.playerHealth, this.vehicleState.playerArmour);
      this.vehicleState = null;
      modeChanged = true;
      this.log.push(`driving ended: vehicle ${vehicleId} ${why}`);
    }
    if (this.passengerState?.vehicleId === vehicleId) {
      rebase(this.passengerState.position, this.passengerState.health, this.passengerState.armour);
      this.passengerState = null;
      modeChanged = true;
      this.log.push(`passenger seat ended: vehicle ${vehicleId} ${why}`);
    }
    if (this.unoccupiedState?.vehicleId === vehicleId) {
      this.unoccupiedState = null;
      modeChanged = true;
      this.log.push(`unoccupied stream ended: vehicle ${vehicleId} ${why}`);
    }
    if (this.trailerState?.vehicleId === vehicleId) {
      this.trailerState = null;
    }
    // RPC 70 seating deliberately SURVIVES a stream-out: the seat is the server's
    // PutPlayerInVehicle intent (70 in / 71 out, its own handlers end it) — the
    // vanilla client stays seated while the car blinks out, and open.mp's streamer
    // re-streams a spawn-adjacent car on the next tick. Killing the seat here left
    // the spawn RPC 70 dead whenever the just-created car flapped (fresh server:
    // 164 -> 70 -> 165 -> 164 within ~1 s), so the forced-seat twin never spawned
    // and the client stayed on foot against the server's seat (2026-11-02 probe,
    // samp-web/docs/HISTORY.md#seat-desync-fresh-server-2026-11-02). The mp-seating poll is built for
    // the unstreamed window: it retries the twin until the car re-streams.
    for (const [cab, trailer] of [...this.trailerLinksValue]) {
      if (cab === vehicleId || trailer === vehicleId) {
        this.trailerLinksValue.delete(cab);
      }
    }
    if (modeChanged) {
      this.restartSyncLoop();
    }
  }

  /**
   * RPC 124 TogglePlayerSpectating. ON: the sync loop switches to packet 212
   * (the 207 handler would flip the server's state back to OnFoot and break
   * the spectate), any driving/unoccupied/trailer stream ends, and a pending
   * wasted->respawn is cancelled (the script spectates the dead player; the
   * respawn comes when it toggles us back). OFF: open.mp `setSpectating(false)`
   * armed `toSpawn_` + `leavingSpec_` (player_impl.hpp), so the RequestSpawn
   * handler lets RPC 129 through despite our state — reuse the respawn path
   * (129 -> allow -> 52 -> foot sync; or class selection when RPC 74 is armed).
   */
  private setSpectating(enabled: boolean): void {
    if (enabled) {
      this.pendingVehiclePartDamage = [];
      this.spectateValue = { enabled: true, target: null };
      if (this.deathTimer !== null) {
        clearTimeout(this.deathTimer);
        this.deathTimer = null;
      }
      this.vehicleState = null;
      this.unoccupiedState = null;
      this.trailerState = null;
      this.passengerState = null;
      this.setAimState(null);
      this.log.push("spectating on");
      for (const cb of this.spectateCbs) cb({ type: "toggle", enabled: true });
      this.restartSyncLoop();
      return;
    }
    const wasEnabled = this.spectateValue.enabled;
    this.spectateValue = { enabled: false, target: null };
    this.log.push("spectating off");
    for (const cb of this.spectateCbs) cb({ type: "toggle", enabled: false });
    if (wasEnabled && this.state !== "idle" && this.state !== "denied") {
      this.beginRespawn();
    }
  }

  /**
   * RPC 40 PlayerClose: mirror open.mp `Player::reset()` (player_impl.hpp:151-208) for the state we track from
   * script RPCs — widescreen, drunk level, world bounds, virtual world, wanted level, controllable, money and
   * spectate. Deliberately NOT reset: the clock flag, weather/time/gravity (PlayerInit re-seeds those) and anything
   * reset() clears that we do not mirror from an RPC. A spectate ends silently: the server already dropped
   * spectateData_, so no RPC 129 respawn request (PlayerInit starts class selection again).
   */
  private resetScriptEffects(): void {
    this.applyWorldState({ kind: "widescreen", enabled: false });
    this.applyWorldState({ kind: "worldBounds", bounds: { ...DEFAULT_WORLD_BOUNDS } });
    this.applyWorldState({ kind: "virtualWorld", worldId: 0 });
    if (this.drunkLevelValue !== 0) {
      this.drunkLevelValue = 0;
      this.log.push("drunk level 0 (player close)");
      this.emitPlayerEffect({ kind: "drunkLevel", level: 0 });
    }
    if (this.wantedLevelValue !== 0) {
      this.wantedLevelValue = 0;
      this.emitPlayerEffect({ kind: "wantedLevel", level: 0 });
    }
    if (!this.controllableValue) {
      this.controllableValue = true;
      this.emitPlayerEffect({ kind: "controllable", enabled: true });
    }
    this.setMoney(0);
    if (this.spectateValue.enabled) {
      this.spectateValue = { enabled: false, target: null };
      this.log.push("spectating off (player close)");
      for (const cb of this.spectateCbs) cb({ type: "toggle", enabled: false });
    }
  }

  private emitCamera(event: CameraEvent): void {
    for (const cb of this.cameraCbs) cb(event);
  }

  private emitVehicleEvent(event: VehicleEvent): void {
    for (const cb of this.vehicleEventCbs) cb(event);
  }

  private emitActor(event: ActorEvent): void {
    for (const cb of this.actorCbs) cb(event);
  }

  private emitAnimation(event: AnimationEvent): void {
    for (const cb of this.animationCbs) cb(event);
  }

  private emitAudioStream(event: AudioStreamEvent): void {
    for (const cb of this.audioStreamCbs) cb(event);
  }

  private handlePacket(packetId: number, body: Uint8Array): void {
    // Remote-player sync (server->client forms, mp-sync parsers). The wire has
    // already stripped the packet id byte, so the body starts at [u16 PlayerID].
    // Quaternions arrive in the GTA (wire) form: converted to the standard
    // renderer form HERE (fromWireQuat / fromWireBasis — see the header rule);
    // every other field stays verbatim.
    if (packetId === PACKET.PlayerFootSync) {
      const data = parseIncomingFootSync(body);
      if (data) {
        this.lastRemotePositions.set(data.PlayerID, { ...data.Position });
        this.emitRemoteUpdate({ type: "foot", playerId: data.PlayerID, data: { ...data, Rotation: fromWireQuat(data.Rotation) } });
      }
      return;
    }
    if (packetId === PACKET.PlayerVehicleSync) {
      const data = parseIncomingVehicleSync(body);
      if (data) {
        this.lastRemotePositions.set(data.PlayerID, { ...data.Position });
        this.emitRemoteUpdate({ type: "vehicle", playerId: data.PlayerID, data: { ...data, Rotation: fromWireQuat(data.Rotation) } });
      }
      return;
    }
    if (packetId === PACKET.PlayerPassengerSync) {
      // Relayed passenger sync (the server prefixes the passenger's id): while
      // a remote rides as a passenger, THIS replaces their foot sync — the
      // renderer seats them in the named vehicle (seat in the union's low bits).
      const data = parseIncomingPassengerSync(body);
      if (data) {
        this.lastRemotePositions.set(data.PlayerID, { ...data.Position });
        this.emitRemoteUpdate({ type: "passenger", playerId: data.PlayerID, data });
      }
      return;
    }
    if (packetId === PACKET.PlayerAimSync) {
      // Relayed aim sync (the server prefixes the aimer's id): every relay
      // becomes an `aim` update — the renderer aims the remote ped's weapon.
      const data = parseIncomingAimSync(body);
      if (data) {
        this.emitRemoteUpdate({ type: "aim", playerId: data.PlayerID, data });
      }
      return;
    }
    if (packetId === PACKET.PlayerUnoccupiedSync) {
      // Relayed unoccupied-vehicle sync (packet 209, PlayerID-prefixed relay
      // form): a driverless streamed car moved — the prefixed player's client
      // simulates it. Vehicle-scoped: no player entity spawns from this.
      const data = parseIncomingUnoccupiedSync(body);
      if (data) {
        const basis = fromWireBasis(data.Roll, data.Rotation);
        this.emitRemoteUpdate({ type: "unoccupied", playerId: data.PlayerID, data: { ...data, Roll: basis.roll, Rotation: basis.rotation } });
      }
      return;
    }
    if (packetId === PACKET.PlayerTrailerSync) {
      // Relayed trailer sync (packet 210): the cab driver's stream of the
      // linked trailer. Vehicle-scoped like 209.
      const data = parseIncomingTrailerSync(body);
      if (data) {
        this.emitRemoteUpdate({ type: "trailer", playerId: data.PlayerID, data: { ...data, Quat: fromWireQuat(data.Quat) } });
      }
      return;
    }
    if (packetId === PACKET.PlayerMarkersSync) {
      // Global player markers (open.mp PlayerMarkersSync: [u32 count] then per
      // other player [u16 id][bit streamMarker]([i16 x][i16 y][i16 z]) when set).
      // The packet is the full picture: markers absent from it are gone.
      const data = PlayerMarkersSyncCodec.decode!(new BitStream(body));
      if (data) {
        this.playerMarkersValue.clear();
        for (const entry of data.Players) {
          if (entry.streamMarker) this.playerMarkersValue.set(entry.id, { x: entry.x, y: entry.y, z: entry.z });
        }
        this.emitPlayerMarkers({ type: "sync", data });
      } else {
        this.log.push(`PlayerMarkersSync decode FAILED (${body.length} bytes)`);
      }
      return;
    }
    if (packetId === PACKET.PlayerBulletSync) {
      // Relayed shots (the server re-broadcasts accepted 206s minus the
      // shooter). EVERY relay becomes a `remoteBullet` (the renderer draws
      // every tracer); entries targeting OUR id ADDITIONALLY drive the
      // victim-side health model — remember the last one for the death RPC's
      // reason/killer fields.
      const data = parseIncomingBulletSync(body);
      if (data) {
        // Receipt time in this network context, before worker/main queues; no sender clock is available.
        const receivedAtMs = Date.now();
        this.emitRemoteUpdate({ type: "remoteBullet", playerId: data.PlayerID, data });
        if (data.HitType === 1 && data.HitID === (this.init?.PlayerID ?? -1)) {
          if (!this.config.acceptedHitAttribution) this.lastDamage = { shooterId: data.PlayerID, weapon: data.WeaponID };
          this.emitRemoteUpdate({ type: "incomingBullet", playerId: data.PlayerID, data, receivedAtMs });
        }
        // open.mp PlayerBulletSyncHandler only approves/broadcasts a vehicle
        // hit; it never reduces vehicle health. Only our actual driver owns
        // the damage and reports its result in the existing packet 200.
        // Parked cars/passengers/other drivers remain visual relays here.
        const driven = this.vehicleState;
        const vehicle = this.vehicles.get(data.HitID);
        if (
          data.HitType === 2 && this.state === "spawned" &&
          data.PlayerID !== this.init?.PlayerID &&
          driven?.vehicleId === data.HitID && (driven.health ?? 1000) > 0 &&
          vehicle !== undefined && vehicle.Health > 0
        ) {
          this.emitRemoteUpdate({
            type: "incomingVehicleBullet", playerId: data.PlayerID,
            vehicleId: data.HitID, data, receivedAtMs,
          });
        }
      }
      return;
    }
  }

  /**
   * The victim half of SA-MP combat: the local game owns the health number
   * (lag compensation — the victim decides) and pushes it here with every
   * state update; reaching 0 self-reports death via RPC 53 and schedules the
   * respawn request.
   */
  private watchHealth(health: number | undefined): void {
    if (this.state !== "spawned") {
      return;
    }
    if ((health ?? 100) > 0) {
      this.deathArmed = true;
      return;
    }
    if (!this.deathArmed) {
      return; // still 0 from the death we already reported (respawn pushes >0 first)
    }
    this.deathArmed = false;
    // RPC 53 OnPlayerDeath { u8 reason=weaponId, u16 killerId } — the server
    // marks us Wasted, logs [kill]/[death] and broadcasts RPC 166 to OTHERS
    // (the victim itself hears nothing until it re-requests spawn).
    const bs = new BitStream();
    bs.writeU8(this.lastDamage?.weapon ?? 0xff);
    bs.writeU16(this.lastDamage?.shooterId ?? NO_KILLER);
    this.wire.sendRpc(RPC.OnPlayerDeath, bs.toBytes());
    this.log.push(
      `death reported: weapon=${this.lastDamage?.weapon ?? "none"} killer=${this.lastDamage?.shooterId ?? NO_KILLER}`,
    );
    this.setAimState(null);
    this.setState("wasted");
    // Go silent while wasted, like the vanilla client: the sync loop stops (a
    // stray 207/200 would flip the server's state back to OnFoot/Driver and it
    // would then REJECT our respawn request). Foot sync resumes on the next
    // 'spawned' transition (the response handlers restart it).
    this.vehicleState = null;
    this.passengerState = null;
    this.restartSyncLoop();
    this.deathTimer = setTimeout(() => this.requestRespawn(), Math.max(10, this.config.wastedRespawnMs ?? WASTED_RESPAWN_MS));
  }

  /**
   * After the WASTED fade the vanilla client re-requests spawn itself (no
   * class selection unless the server forces it): RPC 129 -> response arms
   * the server's toSpawn_ -> RPC 52 completes it (the existing response
   * handlers finish the flow; the derby gamemode then re-seats us via RPC 70).
   */
  private requestRespawn(): void {
    if (this.state !== "wasted" || this.spectateValue.enabled) {
      return; // a spectating corpse respawns when the script toggles spectating off
    }
    this.beginRespawn();
  }

  /**
   * The respawn request shared by the wasted fade and leaving spectate. With
   * RPC 74 ForcePlayerClassSelection armed the vanilla client shows the class
   * screen again instead: re-request the last class (the server allows RPC
   * 128 while Wasted / leaving spectate — classes_main.cpp state gate), so
   * the 128 response then drives the mode's usual path (auto: 129 at once;
   * manual: classInfo + wait for requestSpawn). Otherwise 129 directly.
   */
  private beginRespawn(): void {
    if (this.forceClassSelectionPending) {
      this.forceClassSelectionPending = false;
      this.setState("classSelection");
      this.restartSyncLoop(); // whatever still streamed (212 after spectate) stops with the state change
      this.requestClass(this.lastRequestedClass);
      return;
    }
    this.wire.sendRpc(RPC.PlayerRequestSpawn, new Uint8Array(0));
    this.setState("spawnRequested");
    this.restartSyncLoop();
  }

  /**
   * RPC 129 reply with Allow 0 — the script denied the spawn (public gamemodes
   * do this routinely before login/registration). Vanilla shows the class
   * screen again: back to `classSelection`. Manual mode re-emits the current
   * class so the panel refreshes and its ENTER retries ({@link requestSpawn}
   * works from classSelection). Auto mode retries by itself: re-request the
   * last class (the 128 response spawns again) after half the cadence, then
   * every {@link SampSessionConfig.spawnRetryMs}, up to {@link SPAWN_RETRY_MAX}
   * denials in a row.
   */
  private handleSpawnDenied(): void {
    this.log.push("spawn denied");
    if (this.state !== "spawnRequested") {
      return; // a stray denial changes nothing (e.g. the server already spawned us)
    }
    this.setState("classSelection");
    if (this.config.classSelection === true) {
      if (this.currentClassInfoValue !== null) {
        for (const cb of this.classInfoCbs) cb(this.currentClassInfoValue);
      }
      return;
    }
    if (this.spawnRetries >= SPAWN_RETRY_MAX) {
      this.log.push("spawn retries exhausted");
      return;
    }
    const cadence = Math.max(10, this.config.spawnRetryMs ?? SPAWN_RETRY_MS);
    const delay = this.spawnRetries === 0 ? cadence / 2 : cadence;
    this.spawnRetries++;
    if (this.spawnRetryTimer !== null) {
      clearTimeout(this.spawnRetryTimer);
    }
    this.spawnRetryTimer = setTimeout(() => {
      this.spawnRetryTimer = null;
      if (this.state === "classSelection") {
        this.requestClass(this.lastRequestedClass);
      }
    }, delay);
  }

  private emitRemoteUpdate(update: RemoteUpdate): void {
    for (const cb of this.remoteUpdateCbs) cb(update);
  }

  private emitWorldEvent(event: WorldEvent): void {
    for (const cb of this.worldEventCbs) cb(event);
  }

  private emitTextdraw(event: TextdrawEvent): void {
    for (const cb of this.textdrawCbs) cb(event);
  }

  private emitTextLabel(event: TextLabelEvent): void {
    for (const cb of this.textLabelCbs) cb(event);
  }

  private emitGangZone(event: GangZoneEvent): void {
    for (const cb of this.gangZoneCbs) cb(event);
  }

  private emitCheckpoint(event: CheckpointEvent): void {
    for (const cb of this.checkpointCbs) cb(event);
  }

  private emitTextdrawSelect(event: TextdrawSelectEvent): void {
    for (const cb of this.textdrawSelectCbs) cb(event);
  }

  private emitMenu(event: MenuEvent): void {
    for (const cb of this.menuCbs) cb(event);
  }

  /** Connection reset (PlayerInit / stop): forget every pooled menu and close the open one. */
  private resetMenus(): void {
    this.closeMenu();
    this.menuPool.clear();
  }

  /** Drop the active menu (no wire traffic) and tell subscribers. */
  private closeMenu(): void {
    if (this.activeMenuId === null) return;
    this.activeMenuId = null;
    this.emitMenu({ type: "hide" });
  }

  /**
   * Decode-time validation for RPC 76: the id must not be INVALID_MENU_ID and each column may carry at
   * most MAX_MENU_ITEMS (12) items (open.mp `Menu::addCell`, so the real server cannot exceed it; a
   * larger count is a malformed / hostile body and the whole menu is rejected). Rows follow column 0.
   */
  private menuFromWire(wire: PlayerInitMenu): TrackedMenu | null {
    const columns = wire.HasTwoColumns ? 2 : 1;
    if (wire.MenuID === INVALID_MENU_ID) return null;
    for (let column = 0; column < columns; column++) {
      if (wire.ColumnItemCount[column]! > MAX_MENU_ITEMS) return null;
    }
    const rows = [];
    for (let row = 0; row < wire.ColumnItemCount[0]; row++) {
      const cells = [];
      for (let column = 0; column < columns; column++) cells.push(this.fromWire(wire.MenuItems[column]![row] ?? ""));
      rows.push({ cells, enabled: wire.RowEnabled[row] === true });
    }
    return {
      id: wire.MenuID,
      title: this.fromWire(wire.Title),
      position: { x: wire.Position.x, y: wire.Position.y },
      widths: wire.HasTwoColumns ? [wire.Col1Width, wire.Col2Width] : [wire.Col1Width],
      headers: wire.ColumnHeaders.slice(0, columns).map((header) => this.fromWire(header)),
      enabled: wire.MenuEnabled,
      rows,
    };
  }

  private emitPlayerMarkers(event: PlayerMarkersEvent): void {
    for (const cb of this.playerMarkerCbs) cb(event);
  }

  private emitMapIcon(event: MapIconEvent): void {
    for (const cb of this.mapIconCbs) cb(event);
  }

  private emitChat(message: ChatMessage): void {
    for (const cb of this.chatCbs) cb(message);
  }

  private emitPlayerEffect(effect: PlayerEffect): void {
    for (const cb of this.playerEffectCbs) cb(effect);
  }

  private emitBoardUpdate(): void {
    for (const cb of this.boardCbs) cb();
  }

  /**
   * The vanilla death drop (client-owned — open.mp seeds the amount via
   * PlayerInit and never creates a pickup): spawn a local drop at the dead
   * player's last synced position. No-op without a drop amount (server
   * default 0) or a known position (we never saw them sync).
   */
  private spawnDeathDrop(playerId: number): void {
    const amount = this.init?.SetDeathDropAmount ?? 0;
    if (amount <= 0) {
      return;
    }
    const position = this.lastRemotePositions.get(playerId);
    if (position === undefined) {
      this.log.push(`death drop skipped for ${playerId} (no synced position)`);
      return;
    }
    // Bounded: expire stale drops (DEATH_DROP_TTL_MS) and keep at most
    // DEATH_DROP_MAX (oldest out) — a long-running worker never grows here.
    const now = Date.now();
    for (const [id, createdAt] of [...this.deathDropCreatedAt]) {
      if (now - createdAt > DEATH_DROP_TTL_MS) {
        this.deathDropsValue.delete(id);
        this.deathDropCreatedAt.delete(id);
      }
    }
    while (this.deathDropsValue.size >= DEATH_DROP_MAX) {
      const oldest = this.deathDropsValue.keys().next().value;
      if (oldest === undefined) break;
      this.deathDropsValue.delete(oldest);
      this.deathDropCreatedAt.delete(oldest);
    }
    const drop: DeathDrop = { id: this.nextDeathDropId++, playerId, position, amount };
    this.deathDropsValue.set(drop.id, drop);
    this.deathDropCreatedAt.set(drop.id, now);
    this.log.push(`death drop ${drop.id} at corpse of ${playerId} (${amount})`);
  }

  /**
   * Claim every drop the (pushed, spawned) local player stands on: planar
   * {@link DEATH_DROP_RADIUS} + a z gate, one-shot per drop. Claiming ADDS to
   * our own money through the normal change path — the packet 205 push IS the
   * server's only notification (client-authoritative money, the M5-3 model).
   */
  private claimDeathDrops(position: { x: number; y: number; z: number }): void {
    if (this.state !== "spawned" || this.deathDropsValue.size === 0) {
      return;
    }
    for (const drop of [...this.deathDropsValue.values()]) {
      const planar = Math.hypot(drop.position.x - position.x, drop.position.y - position.y);
      const withinZ = Math.abs(drop.position.z - position.z) <= DEATH_DROP_Z;
      if (planar <= DEATH_DROP_RADIUS && withinZ) {
        this.deathDropsValue.delete(drop.id);
        this.deathDropCreatedAt.delete(drop.id);
        this.setMoney(this.moneyValue + drop.amount);
        this.log.push(`death drop ${drop.id} claimed (+${drop.amount})`);
      }
    }
  }

  /**
   * Apply a new money total: no-op when the value did not actually change
   * (vanilla pushes stats sync on CHANGE, one send per change — no debounce
   * needed). On a real change, push packet 205 PlayerStatsSync {Money: total,
   * DrunkLevel: 0} with the frozen encode so the server's GetPlayerMoney view
   * tracks ours (player_pool.hpp PlayerStatsSyncHandler overwrites money_ with
   * whatever we send — the client is authoritative for its stats).
   */
  private setMoney(total: number): void {
    if (total === this.moneyValue) {
      return;
    }
    this.moneyValue = total;
    this.pushStatsSync();
    this.log.push(`money ${total}`);
    for (const cb of this.moneyCbs) cb(total);
  }

  /**
   * Packet 205 PlayerStatsSync {Money i32, DrunkLevel i32} with the frozen
   * encode — our current totals (the drunk level is 0 until RPC 35 sets it,
   * so every pre-M5-10 flow stays byte-identical).
   */
  private pushStatsSync(): void {
    this.wire.sendPacket(
      PACKET.PlayerStatsSync,
      PlayerStatsSyncCodec.encode!({ Money: this.moneyValue, DrunkLevel: this.drunkLevelValue }).toBytes(),
    );
  }

  private startSyncLoop(): void {
    this.restartAimLoop(); // arm a pending aim state too (setAimState before spawn)
    this.startScoresPoll(); // scoreboard requests flow while in-game (vanilla sends them from spawn on)
    if (this.syncLoop.running) {
      return;
    }
    this.restartSyncLoop();
  }

  /**
   * Ask the server for scores+pings (RPC 155, empty body — the vanilla
   * client's scoreboard cadence). One request fires immediately on spawn (the
   * server ignores requests within 3 s of connect, so this one is often
   * dropped; the loop's replies are what populate the board).
   */
  private startScoresPoll(): void {
    if (this.scoresLoop.running) {
      return;
    }
    this.wire.sendRpc(RPC.OnPlayerRequestScoresAndPings, new Uint8Array(0));
    this.scoresLoop.start(Math.max(50, this.config.scoresPollMs ?? SCORE_POLL_MS));
  }

  /** (Re)arm the aim loop at WeaponRate while an aim state is set (packet 203). */
  private restartAimLoop(): void {
    this.aimLoop.stop();
    if (this.state !== "spawned" || this.aimState === null) {
      return;
    }
    const rate = Math.max(10, this.init?.WeaponRate ?? 30);
    this.aimLoop.start(rate);
  }

  /** (Re)arm the sync loop at the rate of the current mode: driving or on foot. */
  private restartSyncLoop(): void {
    this.syncLoop.stop();
    // While WASTED the loop stays silent (a stray 207/200 flips the server's
    // state and breaks the respawn) — EXCEPT an unoccupied stream: the 209
    // handler gates only None/Spectating and never flips player state, so the
    // ex-driver's still-rolling car keeps streaming through death, vanilla-
    // style. The pass below can then only ever send 209 in that mode.
    // Spectating (RPC 124) streams packet 212 from spawned OR wasted (a script
    // may spectate a corpse — the respawn waits for the toggle-off).
    const spectating = this.spectateValue.enabled && (this.state === "spawned" || this.state === "wasted");
    if (
      !spectating &&
      this.state !== "spawned" &&
      !(this.state === "wasted" && this.unoccupiedState !== null)
    ) {
      return;
    }
    // Driving AND riding use the in-car cadence (the vanilla client sends 211 at the same rate as 200).
    const inCar = this.vehicleState !== null || this.passengerState !== null;
    const rate = Math.max(10, inCar ? (this.init?.InCarRate ?? 30) : (this.init?.OnFootRate ?? 30));
    this.syncLoop.start(rate);
  }

  /** One send pass of the sync loop (packet selection untouched; true when a packet left the wire). */
  private sendSyncPass(): boolean {
    if (this.spectateValue.enabled) {
      // Spectating: ONLY packet 212 (plain client form) with the pushed
      // position/keys — the renderer pushes the camera there. A 207/200
      // would flip the server's state and the spectate with it
      // (player_pool.hpp PlayerSpectatorHandler accepts 212 only while
      // spectateData_.spectating; the foot handler has no such gate).
      const state = this.localState ?? this.fallbackFootState();
      if (state) {
        this.wire.sendPacket(PACKET.PlayerSpectatorSync, encodeSpectatorSync(state));
        return true;
      }
      return false;
    }
    if (this.vehicleState !== null) {
      // Driving: ONLY vehicle sync — a stray foot packet would flip the
      // server's player state back to OnFoot (player_pool.hpp foot handler).
      // The linked trailer's 210 rides IN ADDITION (the driver streams it).
      this.wire.sendPacket(PACKET.PlayerVehicleSync, encodeVehicleSync(this.withVehicleVitals(this.vehicleState)));
      if (this.trailerState !== null) {
        this.wire.sendPacket(PACKET.PlayerTrailerSync, encodeTrailerSync(this.trailerState));
      }
      return true;
    }
    if (this.passengerState !== null) {
      // Riding as a passenger: ONLY packet 211 (the foot handler would set
      // the server's state back to OnFoot — player_pool.hpp). A driverless
      // car we also simulate (the driver left) rides IN ADDITION as 209, the
      // vanilla composition (its handler never touches player state).
      this.wire.sendPacket(PACKET.PlayerPassengerSync, encodePassengerSync(this.withPassengerVitals(this.passengerState)));
      if (this.unoccupiedState !== null) {
        this.wire.sendPacket(PACKET.PlayerUnoccupiedSync, encodeUnoccupiedSync(this.unoccupiedState));
      }
      return true;
    }
    if (this.unoccupiedState !== null) {
      // This is secondary sync: it does not change the server's player state.
      // A released rider must still send 207, or the server keeps them driving.
      this.wire.sendPacket(PACKET.PlayerUnoccupiedSync, encodeUnoccupiedSync(this.unoccupiedState));
    }
    if (this.state !== "spawned") return false; // corpses may stream 209, never a primary 207
    const state = this.localState ?? this.fallbackFootState();
    if (state) {
      this.wire.sendPacket(PACKET.PlayerFootSync, encodeFootSync(this.withServerOverrides(state)));
      return true;
    }
    return false;
  }

  /**
   * Gate instrumentation: liveness of the throttle-immune sync loop.
   * `ticks` counts port fires (the loop re-posts continuously, so this is the
   * hidden-page liveness signal), `lastSendAtMs` the last pass that actually
   * put a packet on the wire (the cadence signal).
   */
  syncLoopState(): SyncLoopState {
    return {
      running: this.syncLoop.running,
      ticks: this.syncLoop.ticks,
      lastTickAtMs: this.syncLoop.lastTickAtMs,
      lastSendAtMs: this.syncLoop.lastSendAtMs,
      serverHealthOverride: this.serverHealth,
      pushedHealth: this.pushedHealth,
      localCacheHealth: this.localState?.health,
    };
  }

  private withVehicleVitals(state: LocalVehicleState): LocalVehicleState {
    if (this.serverHealth === null && this.serverArmour === null) return state;
    return { ...state, playerHealth: this.serverHealth ?? state.playerHealth, playerArmour: this.serverArmour ?? state.playerArmour };
  }

  private withPassengerVitals(state: LocalPassengerState): LocalPassengerState {
    if (this.serverHealth === null && this.serverArmour === null) return state;
    return { ...state, health: this.serverHealth ?? state.health, armour: this.serverArmour ?? state.armour };
  }

  /**
   * Overlay the server-authoritative state (RPC 14/66 vitals, RPC 12/13
   * position) on the foot-sync state: they ride every sync until the game
   * pushes its own replacement ({@link setLocalState} clears the override
   * then — the effect/worldState event told the game, whose applied value
   * takes over seamlessly). A pending teleport also drops the old velocity
   * (the vanilla client resets motion on SetPlayerPos).
   */
  private withServerOverrides(state: LocalPlayerState): LocalPlayerState {
    if (
      this.serverHealth === null &&
      this.serverArmour === null &&
      this.serverPosition === null &&
      this.serverRotation === null
    ) {
      return state;
    }
    return {
      ...state,
      health: this.serverHealth ?? state.health,
      armour: this.serverArmour ?? state.armour,
      position: this.serverPosition ?? state.position,
      // RPC 19 SetPlayerFacingAngle: the scripted heading rides until the
      // game's push lands within SERVER_FACING_EPSILON_DEG (setLocalState).
      rotation: this.serverRotation ?? state.rotation,
      velocity: this.serverPosition !== null ? { x: 0, y: 0, z: 0 } : state.velocity,
    };
  }

  private fallbackFootState(): LocalPlayerState | null {
    return this.classSpawn
      ? {
          position: this.classSpawn.position,
          rotation: quatFromZAngle(this.classSpawn.zAngle),
          health: 100,
          armour: 0,
        }
      : null;
  }
}

/**
 * SA heading (Z angle in DEGREES — the wire unit of every SA-MP angle: class
 * spawn ZAngle, StreamInVehicle Angle, RPC 19 SetPlayerFacingAngle; 0 faces
 * north/+Y, positive turns counter-clockwise) as a quaternion. Pure yaw about
 * +Z: the renderer's `headingFromQuat` recovers the same angle in radians.
 */
export function quatFromZAngle(zAngle: number): { x: number; y: number; z: number; w: number } {
  const half = (zAngle * Math.PI) / 360;
  return { x: 0, y: 0, z: Math.sin(half), w: Math.cos(half) };
}

/**
 * The heading in DEGREES (0..360) of a rotation quaternion — the inverse of
 * {@link quatFromZAngle}, computed the way the renderer does (the rotated +Y
 * forward axis: `atan2(-forwardX, forwardY)`), so a pushed pose compares to a
 * scripted facing angle on equal terms.
 */
function headingDegreesOf(q: { x: number; y: number; z: number; w: number }): number {
  const forwardX = 2 * (q.x * q.y - q.w * q.z);
  const forwardY = 1 - 2 * (q.x * q.x + q.z * q.z);
  const degrees = (Math.atan2(-forwardX, forwardY) * 180) / Math.PI;
  return ((degrees % 360) + 360) % 360;
}

/**
 * RPC 171 ShowActorForPlayer for BOTH client versions: open.mp writes
 * `CustomSkin` only to 0.3.DL recipients (actor.hpp), so a 0.3.7 body is 27
 * bytes (u16, u32, vec3, f32, f32, u8) and a DL body 31. The frozen codec's
 * decode assumes the DL layout (it would misread a 0.3.7 body and fail on the
 * final byte), hence the hand decode for the shorter form. Exported for tests.
 */
export function decodeShowActor(body: Uint8Array): ShowActorForPlayer | null {
  if (body.length !== 27) {
    return ShowActorForPlayerCodec.decode!(new BitStream(body));
  }
  const bs = new BitStream(body);
  const ActorID = bs.readU16();
  const SkinID = bs.readU32();
  const Position = bs.readVec3();
  const Angle = bs.readF32();
  const Health = bs.readF32();
  const Invulnerable = bs.readU8();
  if (ActorID === null || SkinID === null || Position === null || Angle === null || Health === null || Invulnerable === null) {
    return null;
  }
  return { ActorID, SkinID, CustomSkin: 0, Position, Angle, Health, Invulnerable: Invulnerable !== 0, isDL: false };
}

/**
 * RPC 96 `EventType` values (SA-MP client `SCMEVENT_*`, moonloader `sampfuncs.lua`;
 * open.mp `VehicleSCMEvent_*`). The session consumes SetColour, SetPaintjob and AddComponent.
 */
export const VEHICLE_SCM_EVENT = { SetPaintjob: 1, AddComponent: 2, SetColour: 3, EnterExitModShop: 4 } as const;

/** Highest carcols palette index the wire can carry (a u8 on stream-in, `& 0xFF` on the server). */
export const MAX_VEHICLE_COLOUR = 0xff;

/** Component model ids (veh_mods.ide 1000-1193); the RPC 164 mod array packs them as `id - 999` in a u8. */
const FIRST_VEHICLE_COMPONENT = 1000;
const LAST_VEHICLE_COMPONENT = 1193;
/** Bound on `ModsAdded` (a vehicle has 16 slots; a script spamming adds cannot grow the pool row). */
const MAX_ADDED_COMPONENTS = 32;

function isVehicleComponentId(value: number): boolean {
  return value >= FIRST_VEHICLE_COMPONENT && value <= LAST_VEHICLE_COMPONENT;
}

/**
 * RPC 96 in its server->client form. The frozen `SCMEventCodec.decode` is the
 * client->server layout (no PlayerID, VehicleID first); its encode is the
 * broadcast layout, so the 18-byte body is read by hand in that order. Short
 * bodies decode to null. Exported for tests.
 */
export function decodeSCMEvent(body: Uint8Array): SCMEvent | null {
  if (body.length < 18) return null;
  const bs = new BitStream(body);
  const PlayerID = bs.readU16();
  const EventType = bs.readU32();
  const VehicleID = bs.readU32();
  const Arg1 = bs.readU32();
  const Arg2 = bs.readU32();
  if (PlayerID === null || EventType === null || VehicleID === null || Arg1 === null || Arg2 === null) return null;
  return { PlayerID, EventType, VehicleID, Arg1, Arg2 };
}

/** Stream-in paint: the recoloured BodyColour when the server set one (-1 = 0xFFFFFFFF = unset), else the spawn colour. */
function effectiveVehicleColour(bodyColour: number, spawnColour: number): number {
  return bodyColour <= MAX_VEHICLE_COLOUR ? bodyColour : spawnColour;
}

/** The zeroed attachment slot carried by an RPC 113 Create=false (the wire has no data after the bit). */
function emptyAttachmentSlot(): SetPlayerAttachedObject["AttachmentData"] {
  const zero = { x: 0, y: 0, z: 0 };
  const none = { r: 0, g: 0, b: 0, a: 0 };
  return { model: 0, bone: 0, offset: { ...zero }, rotation: { ...zero }, scale: { ...zero }, colour1: { ...none }, colour2: { ...none } };
}

/** The "behind the player" script-camera state (RPC 162): every override null. */
function emptyCamera(): TrackedCamera {
  return { position: null, lookAt: null, interpolatePosition: null, interpolateLookAt: null, attachedObject: null };
}

/**
 * Store key for a text label: the RAW wire id (per-player labels live at
 * pool-relative + {@link TEXT_LABEL_POOL_SIZE}, so both namespaces coexist in
 * one map — mirrors the codec's split of `PlayerTextLabel`/`TextLabelID`).
 */
export function textLabelKey(label: Pick<PlayerShowTextLabel, "PlayerTextLabel" | "TextLabelID">): number {
  return label.PlayerTextLabel ? TEXT_LABEL_POOL_SIZE + label.TextLabelID : label.TextLabelID;
}

export { OrderingChannel, RPC, PACKET, PlayerFootSyncCodec };
