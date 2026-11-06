/**
 * Every packet/RPC ID and ordering channel used by the open.mp NetCode
 * headers (Shared/NetCode/*.hpp), plus the RakNet-level IDs needed for the
 * connect handshake.
 *
 * IDs are the SA-MP 0.3.7 wire IDs; open.mp keeps them identical for
 * compatibility.
 */

/** RakNet `OrderingChannel` (open.mp SDK network.hpp). */
export enum OrderingChannel {
  Internal = 0,
  SyncPacket = 1,
  SyncRPC = 2,
  Unordered = 3,
  Reliable = 4,
  DownloadRequest = 5,
}

/** `NetworkPacketType`. */
export enum NetworkPacketType {
  Packet = 0,
  RPC = 1,
}

// ---------------------------------------------------------------------------
// RakNet layer (openmultiplayer/RakNet PacketEnumerations.h) — reference only,
// the RakNet transport itself lives in src/raknet.
// ---------------------------------------------------------------------------

export enum RakNetPacketId {
  ID_CONNECTION_REQUEST = 11,
  ID_AUTH_KEY = 12,
  ID_RPC = 20,
  ID_CONNECTION_ATTEMPT_FAILED = 29,
  ID_NEW_INCOMING_CONNECTION = 30,
  ID_NO_FREE_INCOMING_CONNECTIONS = 31,
  ID_DISCONNECTION_NOTIFICATION = 32,
  ID_CONNECTION_LOST = 33,
  ID_CONNECTION_REQUEST_ACCEPTED = 34,
  ID_INITIALIZE_ENCRYPTION = 35,
  ID_CONNECTION_BANNED = 36,
  ID_INVALID_PASSWORD = 37,
}

/** LegacyClientVersion in LegacyNetwork — the VersionNumber field of PlayerConnect. */
export const LEGACY_CLIENT_VERSION_037 = 4057;
export const LEGACY_CLIENT_VERSION_03DL = 4062;

/** open.mp OMP_VERSION for the OmpVersion field (open.mp official clients). */
export const OMP_VERSION = 0x03000A00;

/** "Connection denied" RPC id used by the legacy network on rejection. */
export const RPC_CONNECTION_DENIED = 130;

// ---------------------------------------------------------------------------
// Pool sizes / limits (open.mp SDK values.hpp) needed by codecs
// ---------------------------------------------------------------------------

export const MAX_PLAYER_NAME = 24;
export const MAX_WEAPON_SLOTS = 13;
export const MAX_VEHICLE_MODELS = 611 - 400 + 1; // 212
export const NUM_SKILL_LEVELS = 11;
export const VEHICLE_POOL_SIZE = 2000;
export const OBJECT_POOL_SIZE = 2000;
export const PLAYER_POOL_SIZE = 1000;
export const TEXT_LABEL_POOL_SIZE = 1024;
export const GLOBAL_TEXTDRAW_POOL_SIZE = 2048;
export const PLAYER_TEXTDRAW_POOL_SIZE = 256;
export const MAX_OBJECT_MATERIAL_SLOTS = 16;
export const MAX_MENU_ITEMS = 12;
export const MAX_MENU_TEXT_LENGTH = 32;
export const MAX_VEHICLE_COMPONENT_SLOT_IN_RPC = 14;
export const INVALID_PLAYER_ID = 0xffff;
export const INVALID_VEHICLE_ID = 0xffff;
export const INVALID_OBJECT_ID = 0xffff;
export const INVALID_TEXTDRAW = 0xffff;
export const QUESTION_MARK_MODEL_ID = 18631;

// ---------------------------------------------------------------------------
// RPC IDs — core.hpp
// ---------------------------------------------------------------------------

export const RPC = {
  Invalid: 0,
  PlayerConnect: 25,
  NPCConnect: 54,
  PlayerJoin: 137,
  PlayerQuit: 138,
  PlayerInit: 139,
  GivePlayerWeapon: 22,
  ResetPlayerWeapons: 21,
  SetPlayerArmedWeapon: 67,
  SetPlayerChatBubble: 59,
  PlayerStreamIn: 32,
  PlayerStreamOut: 163,
  SetPlayerName: 11,
  SendClientMessage: 93,
  PlayerRequestChatMessage: 101,
  PlayerChatMessage: 101,
  PlayerRequestCommandMessage: 50,
  PlayerCommandMessage: 50,
  SendDeathMessage: 55,
  SendGameTimeUpdate: 60,
  SetPlayerWeather: 152,
  SetWorldBounds: 17,
  SetPlayerColor: 72,
  SetPlayerPosition: 12,
  SetPlayerCameraPosition: 157,
  SetPlayerCameraLookAt: 158,
  SetPlayerCameraBehindPlayer: 162,
  InterpolateCamera: 82,
  AttachCameraToObject: 81,
  SetPlayerPositionFindZ: 13,
  SetPlayerFacingAngle: 19,
  SetPlayerTeam: 69,
  SetPlayerFightingStyle: 89,
  SetPlayerSkillLevel: 34,
  SetPlayerSkin: 153,
  SetPlayerHealth: 14,
  SetPlayerArmour: 66,
  SetPlayerSpecialAction: 88,
  SetPlayerVelocity: 90,
  ApplyPlayerAnimation: 86,
  ClearPlayerTasks: 87,
  TogglePlayerControllable: 15,
  TogglePlayerSpectating: 124,
  PlayerPlaySound: 16,
  GivePlayerMoney: 18,
  ResetPlayerMoney: 20,
  SetPlayerTime: 29,
  TogglePlayerClock: 30,
  OnPlayerDeath: 53,
  OnPlayerCameraTarget: 168,
  PlayerDeath: 166,
  SetPlayerShopName: 33,
  SetPlayerDrunkLevel: 35,
  PlayAudioStreamForPlayer: 41,
  PlayCrimeReport: 112,
  StopAudioStreamForPlayer: 42,
  SetPlayerAmmo: 145,
  SendPlayerScoresAndPings: 155,
  OnPlayerRequestScoresAndPings: 155,
  RemoveBuildingForPlayer: 43,
  CreateExplosion: 79,
  SetPlayerInterior: 156,
  SetPlayerWantedLevel: 133,
  ToggleWidescreen: 111,
  OnPlayerGiveTakeDamage: 115,
  OnPlayerInteriorChange: 118,
  SetPlayerCameraTargeting: 170,
  SCMEvent: 96,
  SendGameText: 73,
  SetPlayerGravity: 146,
  SetPlayerMapIcon: 56,
  RemovePlayerMapIcon: 144,
  ShowPlayerNameTagForPlayer: 80,
  EnableStuntBonusForPlayer: 104,
  OnPlayerClickMap: 119,
  OnPlayerClickPlayer: 23,
  DisableRemoteVehicleCollisions: 167,
  PlayerSpawn: 52,
  ForcePlayerClassSelection: 74,
  PlayerSpectatePlayer: 126,
  PlayerSpectateVehicle: 127,
  SetPlayerWorldTime: 94,
  ClientCheck: 103,
  PlayerClose: 40,
  SetPlayerVirtualWorld: 48,

  // vehicle.hpp
  PutPlayerInVehicle: 70,
  SetVehicleHealth: 147,
  LinkVehicleToInterior: 65,
  SetVehicleZAngle: 160,
  RemovePlayerFromVehicle: 71,
  StreamInVehicle: 164,
  StreamOutVehicle: 165,
  OnPlayerEnterVehicle: 26,
  EnterVehicle: 26,
  OnPlayerExitVehicle: 154,
  ExitVehicle: 154,
  SetVehiclePlate: 123,
  SetVehiclePosition: 159,
  SetVehicleDamageStatus: 106,
  RemoveVehicleComponent: 57,
  VehicleDeath: 136,
  AttachTrailer: 148,
  DetachTrailer: 149,
  SetVehicleVelocity: 91,
  SetVehicleParams: 24,

  // actor.hpp
  ShowActorForPlayer: 171,
  HideActorForPlayer: 172,
  ApplyActorAnimationForPlayer: 173,
  ClearActorAnimationsForPlayer: 174,
  SetActorFacingAngleForPlayer: 175,
  SetActorPosForPlayer: 176,
  SetActorHealthForPlayer: 178,
  OnPlayerDamageActor: 177,

  // checkpoint.hpp
  SetCheckpoint: 107,
  DisableCheckpoint: 37,
  SetRaceCheckpoint: 38,
  DisableRaceCheckpoint: 39,

  // class.hpp
  PlayerRequestClass: 128,
  PlayerRequestClassResponse: 128,
  SetSpawnInfo: 68,
  PlayerRequestSpawn: 129,
  PlayerRequestSpawnResponse: 129,
  ImmediatelySpawnPlayer: 129,

  // custommodels.hpp
  ModelRequest: 179,
  ModelUrl: 183,
  DownloadCompleted: 185,
  FinishDownload: 184,
  RequestTXD: 182,
  RequestDFF: 181,

  // dialog.hpp
  ShowDialog: 61,
  OnPlayerDialogResponse: 62,

  // gangzone.hpp
  ShowGangZone: 108,
  HideGangZone: 120,
  FlashGangZone: 121,
  StopFlashGangZone: 85,

  // menu.hpp
  PlayerInitMenu: 76,
  PlayerShowMenu: 77,
  PlayerHideMenu: 78,
  OnPlayerSelectedMenuRow: 132,
  OnPlayerExitedMenu: 140,

  // object.hpp
  SetPlayerObjectMaterial: 84,
  CreateObject: 44,
  DestroyObject: 47,
  MoveObject: 99,
  StopObject: 122,
  SetObjectPosition: 45,
  SetObjectRotation: 46,
  AttachObjectToPlayer: 75,
  SetPlayerAttachedObject: 113,
  PlayerBeginObjectSelect: 27,
  OnPlayerSelectObject: 27,
  PlayerCancelObjectEdit: 28,
  PlayerBeginObjectEdit: 117,
  OnPlayerEditObject: 117,
  PlayerBeginAttachedObjectEdit: 116,
  OnPlayerEditAttachedObject: 116,

  // pickup.hpp
  PlayerCreatePickup: 95,
  PlayerDestroyPickup: 63,
  OnPlayerPickUpPickup: 131,

  // textdraw.hpp
  PlayerShowTextDraw: 134,
  PlayerHideTextDraw: 135,
  PlayerTextDrawSetString: 105,
  PlayerBeginTextDrawSelect: 83,
  OnPlayerSelectTextDraw: 83,

  // textlabel.hpp
  PlayerShowTextLabel: 36,
  PlayerHideTextLabel: 58,
} as const;

// ---------------------------------------------------------------------------
// User packet IDs (non-RPC packets)
// ---------------------------------------------------------------------------

export const PACKET = {
  // core.hpp
  PlayerFootSync: 207,
  PlayerAimSync: 203,
  PlayerBulletSync: 206,
  PlayerStatsSync: 205,
  PlayerWeaponsUpdate: 204,
  PlayerMarkersSync: 208,
  PlayerSpectatorSync: 212,

  // vehicle.hpp
  PlayerVehicleSync: 200,
  PlayerPassengerSync: 211,
  PlayerUnoccupiedSync: 209,
  PlayerTrailerSync: 210,

  // console.hpp
  PlayerRconCommand: 201,
} as const;
