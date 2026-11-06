/**
 * M5-10 session event contract — the server→client script RPCs a public
 * freeroam/DM gamemode uses in its first minute (game text, sounds, camera,
 * kill feed, chat bubbles, animations, audio streams, spectating, vehicle
 * state, actors) plus the client→server reports they expect back (damage,
 * enter/exit vehicle, weapon slots). Types only: `samp-session.ts` emits them
 * (and re-exports this module so consumers keep one import path), the worker
 * forwards them verbatim, `MpConnection` fans them out, the renderer consumes.
 *
 * Every payload is the FROZEN netcode codec's decoded shape (field names are
 * the open.mp `Shared/NetCode/*.hpp` struct members) — nothing is remapped on
 * the way to the renderer. See docs/M5-10_RPC_COVERAGE.md for the wire truths.
 *
 * QUATERNION RULE: all quaternions on the session API (pushed local states,
 * emitted RemoteUpdate `Rotation` / `Quat` / 209 basis rows) are the STANDARD
 * (renderer) form; the wire carries the GTA form = the conjugate, converted
 * at the session boundary (`toWireQuat` / `fromWireQuat` / `fromWireBasis` in
 * samp-session.ts). Nothing downstream needs to know.
 */
import type {
  AnimationData,
  ApplyActorAnimationForPlayer,
  ApplyPlayerAnimation,
  AttachCameraToObject,
  ClearActorAnimationsForPlayer,
  Colour,
  HideActorForPlayer,
  InterpolateCamera,
  LinkVehicleToInterior,
  PlayAudioStreamForPlayer,
  PlayerMarkersSync,
  PlayerPlaySound,
  PlayerSpectatePlayer,
  PlayerSpectateVehicle,
  RemoveVehicleComponent,
  SendDeathMessage,
  SendGameText,
  SetActorFacingAngleForPlayer,
  SetActorHealthForPlayer,
  SetActorPosForPlayer,
  SetPlayerCameraLookAt,
  SetPlayerCameraPosition,
  SetPlayerChatBubble,
  SetVehicleDamageStatus,
  SetVehicleHealth,
  SetVehicleParams,
  SetVehiclePlate,
  SetVehiclePosition,
  SetVehicleVelocity,
  SetVehicleZAngle,
  ShowActorForPlayer,
  VehicleDeath,
  WeaponSlotEntry,
} from "../netcode/index.js";

/** RPC 73 SendGameText — `Style` 0-6 (vanilla placements), `Time` ms, `Text` with `~r~` colour runs. */
export type GameTextEvent = SendGameText;

/** RPC 16 PlayerPlaySound — `SoundID` is an SA audio-event id; `Position` 0/0/0 = non-positional. */
export type SoundEvent = PlayerPlaySound;

/**
 * Script camera (RPC 157 SetPlayerCameraPos / 158 SetPlayerCameraLookAt /
 * 162 SetCameraBehindPlayer / 82 InterpolateCamera / 81 AttachCameraToObject).
 * `behindPlayer` releases every override (the vanilla "camera back to the ped").
 * InterpolateCamera's `PosSet` distinguishes the position (true) from the
 * look-at (false) interpolation — open.mp sends one RPC per axis.
 */
export type CameraEvent =
  | { type: "position"; data: SetPlayerCameraPosition }
  | { type: "lookAt"; data: SetPlayerCameraLookAt }
  | { type: "behindPlayer" }
  | { type: "interpolate"; data: InterpolateCamera }
  | { type: "attachToObject"; data: AttachCameraToObject };

/** The tracked script-camera state (`SampSession.cameraOf()`); null = behind the player. */
export interface TrackedCamera {
  position: SetPlayerCameraPosition | null;
  lookAt: SetPlayerCameraLookAt | null;
  /** The last position/look-at interpolations (one RPC each, `PosSet` tells which). */
  interpolatePosition: InterpolateCamera | null;
  interpolateLookAt: InterpolateCamera | null;
  attachedObject: number | null;
}

/** RPC 55 SendDeathMessage — the kill feed line (`HasKiller` false = suicide/world). */
export type DeathMessageEvent = SendDeathMessage;

/** RPC 59 SetPlayerChatBubble — text above `PlayerID` for `ExpireTime` ms, culled past `DrawDistance`. */
export type ChatBubbleEvent = SetPlayerChatBubble;

/** RPC 86 ApplyAnimation / 87 ClearAnimations — `PlayerID` may be OURS. Tracked only until O2 (anim rigs). */
export type AnimationEvent =
  | { type: "apply"; data: ApplyPlayerAnimation }
  | { type: "clear"; playerId: number };

/** RPC 41 PlayAudioStreamForPlayer / 42 StopAudioStreamForPlayer. */
export type AudioStreamEvent =
  | { type: "play"; data: PlayAudioStreamForPlayer }
  | { type: "stop" };

/**
 * RPC 124 TogglePlayerSpectating / 126 PlayerSpectatePlayer / 127
 * PlayerSpectateVehicle. While spectating the session sends packet 212 instead
 * of foot sync; toggling off re-requests spawn (open.mp `setSpectating(false)`
 * arms `toSpawn_`/`leavingSpec_` and lets the RPC 129 through).
 */
export type SpectateEvent =
  | { type: "toggle"; enabled: boolean }
  | { type: "player"; data: PlayerSpectatePlayer }
  | { type: "vehicle"; data: PlayerSpectateVehicle };

/** The tracked spectate state (`SampSession.spectatingOf()`). */
export interface TrackedSpectate {
  enabled: boolean;
  target: { kind: "player"; playerId: number; mode: number } | { kind: "vehicle"; vehicleId: number; mode: number } | null;
}

/**
 * Packet 208 PlayerMarkersSync (open.mp `PlayerMarkersSync`, sent only while the
 * server's marker mode is Global — player_pool.hpp onPlayerUpdate). Each packet
 * lists EVERY other player; `streamMarker` false = no marker this tick. `sync`
 * carries the decoded packet verbatim; `remove` is local (a PlayerQuit drops
 * that player's marker before the next packet).
 */
export type PlayerMarkersEvent =
  | { type: "sync"; data: PlayerMarkersSync }
  | { type: "remove"; playerId: number };

/** A tracked global player marker (`SampSession.playerMarkersOf()`): integer world coordinates from the wire. */
export interface TrackedPlayerMarker {
  x: number;
  y: number;
  z: number;
}

/**
 * RPC 83 PlayerBeginTextDrawSelect (server -> client): `begin` enters selection
 * with the hover colour, `end` leaves it (the server's CancelSelectTextDraw, or
 * our own ESC cancel / disconnect — the session emits it for those too).
 */
export type TextdrawSelectEvent =
  | { type: "begin"; hoverColour: Colour }
  | { type: "end" };

/** The tracked selection state (`SampSession.textdrawSelectOf()`); null = not selecting. */
export interface TrackedTextdrawSelect {
  hoverColour: Colour;
}

/** A click on a selectable textdraw: pool + slot, as the RPC 134/135 payloads name it. */
export interface TextdrawClick {
  playerTextDraw: boolean;
  textDrawId: number;
}

/**
 * INVALID_MENU_ID (open.mp `Server/Components/Pawn/Scripting/Menu/Natives.cpp:26`: "INVALID_MENU_ID is
 * 255"). The menu id is one wire byte, so 255 can never name a pooled menu.
 */
export const INVALID_MENU_ID = 255;

/**
 * One server menu as the client tracks it (RPC 76 PlayerInitMenu). `rows` is the
 * server's row list (column-0 item count, <= MAX_MENU_ITEMS = 12 — open.mp
 * `Menu::addCell`); `cells[1]` is "" when column 1 has no item for that row.
 * `headers` / `widths` have one entry per column (1 or 2).
 */
export interface TrackedMenu {
  id: number;
  title: string;
  /** Screen position of the menu on the 640-wide design grid (CreateMenu x / y). */
  position: { x: number; y: number };
  /** Column widths on the same grid (CreateMenu col1width / col2width). */
  widths: number[];
  headers: string[];
  /** False after the server's DisableMenu: nothing is selectable. */
  enabled: boolean;
  /** `enabled` false = DisableMenuRow (open.mp `Menu::disableRow`). */
  rows: Array<{ cells: string[]; enabled: boolean }>;
}

/**
 * Menu lifecycle (RPC 77 show, 78 hide, or our own select / exit / reset): `show`
 * carries the full menu (a new show replaces the open one), `hide` closes it.
 */
export type MenuEvent =
  | { type: "show"; menu: TrackedMenu }
  | { type: "hide" };

/**
 * RPC 96 SCMEvent `VehicleSCMEvent_SetColour` (open.mp `Vehicle::setColour`):
 * the new body colours as carcols palette indices (0-255 on the wire, the
 * server stores `index & 0xFF`).
 */
export interface VehicleColourChange {
  Colour1: number;
  Colour2: number;
  VehicleID: number;
}

/**
 * RPC 96 SCMEvent `VehicleSCMEvent_SetPaintjob` (open.mp `Vehicle::setPaintJob`). `Paintjob` is in the
 * STREAM-IN encoding (`StreamInVehicle.Paintjob`): `(Arg1 + 1) & 0xFF`, so 0 = no paintjob and n = paintjob
 * index n-1 (3 / 255 / -1 all land outside the model's paintjobs or on 0 = none).
 */
export interface VehiclePaintjobChange {
  Paintjob: number;
  VehicleID: number;
}

/**
 * RPC 96 SCMEvent `VehicleSCMEvent_AddComponent` (`Vehicle::addComponent`, also sent by open.mp after every
 * stream-in for slots the RPC 164 mod array has no room for). `Component` is the component model id
 * (1000-1193); the other types and out-of-range ids never reach this event.
 */
export interface VehicleComponentAdd {
  Component: number;
  VehicleID: number;
}

/**
 * Script-driven vehicle state (RPC 147 SetVehicleHealth / 159 SetVehiclePos /
 * 160 SetVehicleZAngle / 91 SetVehicleVelocity / 24 SetVehicleParamsEx / 123
 * SetVehicleNumberPlate / 106 UpdateVehicleDamageStatus / 136 VehicleDeath / 65
 * LinkVehicleToInterior / 57 RemoveVehicleComponent / 96 SCMEvent SetColour, SetPaintjob,
 * AddComponent; the mod-shop enter/exit type is not surfaced).
 * The session also patches the streamed `vehicles` pool entry so late consumers
 * see the new values.
 * NOTE: 91 carries NO vehicle id — it targets the vehicle WE drive (`Type` 0 =
 * linear, 1 = angular velocity).
 */
export type VehicleEvent =
  | { type: "colour"; data: VehicleColourChange }
  | { type: "paintjob"; data: VehiclePaintjobChange }
  | { type: "component"; data: VehicleComponentAdd }
  | { type: "health"; data: SetVehicleHealth }
  | { type: "position"; data: SetVehiclePosition }
  | { type: "zAngle"; data: SetVehicleZAngle }
  | { type: "velocity"; data: SetVehicleVelocity }
  | { type: "params"; data: SetVehicleParams }
  | { type: "plate"; data: SetVehiclePlate }
  | { type: "damageStatus"; data: SetVehicleDamageStatus; localDamageAck?: { revision: number; streamGeneration: number } }
  | { type: "death"; data: VehicleDeath }
  | { type: "interior"; data: LinkVehicleToInterior }
  | { type: "removeComponent"; data: RemoveVehicleComponent };

/** Script actors (RPC 171-178): static NPC peds the script places; tracked in `actorsOf()`. */
export type ActorEvent =
  | { type: "show"; data: ShowActorForPlayer }
  | { type: "hide"; data: HideActorForPlayer }
  | { type: "animation"; data: ApplyActorAnimationForPlayer }
  | { type: "clearAnimations"; data: ClearActorAnimationsForPlayer }
  | { type: "facingAngle"; data: SetActorFacingAngleForPlayer }
  | { type: "position"; data: SetActorPosForPlayer }
  | { type: "health"; data: SetActorHealthForPlayer };

/**
 * A tracked actor: the show RPC (RPC 171) with `Position` / `Angle` / `Health`
 * patched by 176 / 175 / 178, plus the last applied animation (173; cleared
 * by 174 — `null` or absent = idle). Removed from `actorsOf()` on 172.
 */
export type TrackedActor = ShowActorForPlayer & { Animation?: AnimationData | null };

/**
 * RPC 130 connection-denied reasons — open.mp `NewConnectionResult` (SDK
 * network.hpp; `legacy_network_impl.cpp OnPeerConnect` writes the enum value
 * as one u8): 0 Ignore (never sent), 1 VersionMismatch, 2 BadName (invalid OR
 * already taken — `player_pool.hpp requestPlayer`), 3 BadMod, 4 NoPlayerSlot.
 * The same numbers as the vanilla client's REJECT_REASON_* (1 BAD_VERSION,
 * 2 BAD_NICKNAME, 3 BAD_MOD, 4 BAD_PLAYERID). Unknown codes name themselves.
 */
export const DENIAL_REASON: Readonly<Record<number, string>> = {
  0: "ignored",
  1: "version mismatch",
  2: "bad name or name in use",
  3: "bad mod",
  4: "no player slot",
};

/** The human name of an RPC 130 reason code (see {@link DENIAL_REASON}). */
export function denialReasonName(code: number): string {
  return DENIAL_REASON[code] ?? `reason ${code}`;
}

/**
 * Body parts as the server validates them (open.mp `BodyPart`: Torso 3, Groin 4,
 * LeftArm 5, RightArm 6, LeftLeg 7, RightLeg 8, Head 9 — anything else is
 * DROPPED by `PlayerGiveTakeDamageRPCHandler`).
 */
export const BODY_PART = {
  Torso: 3,
  Groin: 4,
  LeftArm: 5,
  RightArm: 6,
  LeftLeg: 7,
  RightLeg: 8,
  Head: 9,
} as const;

/**
 * A damage report for RPC 115 OnPlayerGiveTakeDamage. `taking` true = WE were
 * hit by `playerId` (fires OnPlayerTakeDamage); false = OUR shot hit `playerId`
 * (OnPlayerGiveDamage). `damage` ≥ 0 (negative is dropped), `bodypart` one of
 * {@link BODY_PART}. The other player must be streamed in for us.
 */
export interface DamageReport {
  taking: boolean;
  playerId: number;
  damage: number;
  weaponId: number;
  bodypart: number;
}

/**
 * Our weapon slots for packet 204 PlayerWeaponsUpdate (≤ 13 entries: slot, SA
 * weapon id, ammo) plus the aim target (0xFFFF = none) — feeds the server's
 * GetPlayerWeaponData / GetPlayerTargetPlayer.
 */
export interface WeaponSlotsUpdate {
  targetPlayer: number;
  targetActor: number;
  slots: WeaponSlotEntry[];
}

/** open.mp Player constructor/reset and omp_player.inc FIGHT_STYLE_NORMAL. */
export const DEFAULT_FIGHTING_STYLE = 4;
