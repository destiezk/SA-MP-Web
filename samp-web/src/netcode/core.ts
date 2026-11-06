/**
 * Port of Shared/NetCode/core.hpp (open.mp) — player/core RPCs and sync packets.
 *
 * decode mirrors C++ `read`, encode mirrors C++ `write`.  Where the two sides
 * differ on the wire (foot/vehicle/aim sync, percent pairs, quaternions) both
 * directions are ported exactly; see docs/CONNECT_FLOW.md for the quirks.
 */
import { BitStream, colourFromRGBA, colourToRGBA, latin1 } from "./bitstream.js";
import type { Colour, Quat, Vector2, Vector3, Vector4 } from "./bitstream.js";
import type { AnimationData, NetCodec, PlayerSurfingData } from "./common.js";
import { SurfingType } from "./common.js";
import { MAX_VEHICLE_MODELS, MAX_WEAPON_SLOTS, NetworkPacketType, OrderingChannel, PACKET, RPC, VEHICLE_POOL_SIZE, OBJECT_POOL_SIZE } from "./ids.js";

const RPC_KIND = NetworkPacketType.RPC;
const PKT_KIND = NetworkPacketType.Packet;

// ---------------------------------------------------------------------------
// RPCs
// ---------------------------------------------------------------------------

export interface Invalid {}
export const InvalidCodec: NetCodec<Invalid> = {
  name: "Invalid",
  id: RPC.Invalid,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
};

export interface PlayerConnect {
  VersionNumber: number;
  Modded: number;
  Name: string;
  ChallengeResponse: number;
  Key: string;
  VersionString: string;
  /** OMP extension: read as a packed extra UINT32 (see quirk notes). */
  IsUsingOfficialClient?: boolean;
  OmpVersion?: number;
}
export const PlayerConnectCodec: NetCodec<PlayerConnect> = {
  name: "PlayerConnect",
  id: RPC.PlayerConnect,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VersionNumber = bs.readU32();
    const Modded = bs.readU8();
    const Name = bs.readDynStr8();
    const ChallengeResponse = bs.readU32();
    const Key = bs.readDynStr8();
    const VersionString = bs.readDynStr8();
    if (
      VersionNumber === null || Modded === null || Name === null ||
      ChallengeResponse === null || Key === null || VersionString === null
    ) {
      return null;
    }
    const out: PlayerConnect = { VersionNumber, Modded, Name, ChallengeResponse, Key, VersionString };
    // C++ quirk: IsUsingOfficialClient receives the *success flag* of reading
    // one extra UINT32, OmpVersion receives its value.
    const extra = bs.readU32();
    if (extra !== null) {
      out.IsUsingOfficialClient = true;
      out.OmpVersion = extra;
    }
    return out;
  },
  encode(p, bs = new BitStream()) {
    bs.writeU32(p.VersionNumber);
    bs.writeU8(p.Modded);
    bs.writeDynStr8(p.Name);
    bs.writeU32(p.ChallengeResponse);
    bs.writeDynStr8(p.Key);
    bs.writeDynStr8(p.VersionString);
    // Base write is plain 0.3.7.  open.mp clients additionally append one
    // UINT32: the raw OMP version (the server's read treats the whole u32 as
    // OmpVersion; `IsUsingOfficialClient` is just its read-success flag).
    if (p.OmpVersion !== undefined) {
      bs.writeU32(p.OmpVersion >>> 0);
    }
    return bs;
  },
};

export interface NPCConnect {
  VersionNumber: number;
  Modded: number;
  Name: string;
  ChallengeResponse: number;
}
export const NPCConnectCodec: NetCodec<NPCConnect> = {
  name: "NPCConnect",
  id: RPC.NPCConnect,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VersionNumber = bs.readU32();
    const Modded = bs.readU8();
    const Name = bs.readDynStr8();
    const ChallengeResponse = bs.readU32();
    if (VersionNumber === null || Modded === null || Name === null || ChallengeResponse === null) return null;
    return { VersionNumber, Modded, Name, ChallengeResponse };
  },
};

export interface PlayerJoin {
  PlayerID: number;
  Col: Colour;
  IsNPC: number;
  Name: string;
}
export const PlayerJoinCodec: NetCodec<PlayerJoin> = {
  name: "PlayerJoin",
  id: RPC.PlayerJoin,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const rgba = bs.readU32();
    const IsNPC = bs.readU8();
    const Name = bs.readDynStr8();
    if (PlayerID === null || rgba === null || IsNPC === null || Name === null) return null;
    return { PlayerID, Col: colourFromRGBA(rgba), IsNPC, Name };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeU32(colourToRGBA(p.Col));
    bs.writeU8(p.IsNPC);
    bs.writeDynStr8(p.Name);
    return bs;
  },
};

export interface PlayerQuit {
  PlayerID: number;
  Reason: number;
}
export const PlayerQuitCodec: NetCodec<PlayerQuit> = {
  name: "PlayerQuit",
  id: RPC.PlayerQuit,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const Reason = bs.readU8();
    if (PlayerID === null || Reason === null) return null;
    return { PlayerID, Reason };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeU8(p.Reason);
    return bs;
  },
};

export interface PlayerInit {
  EnableZoneNames: boolean;
  UsePlayerPedAnims: boolean;
  AllowInteriorWeapons: boolean;
  UseLimitGlobalChatRadius: boolean;
  LimitGlobalChatRadius: number;
  EnableStuntBonus: boolean;
  SetNameTagDrawDistance: number;
  DisableInteriorEnterExits: boolean;
  DisableNameTagLOS: boolean;
  ManualVehicleEngineAndLights: boolean;
  SetSpawnInfoCount: number;
  PlayerID: number;
  ShowNameTags: boolean;
  ShowPlayerMarkers: number;
  SetWorldTime: number;
  SetWeather: number;
  SetGravity: number;
  LanMode: boolean;
  SetDeathDropAmount: number;
  Instagib: boolean;
  OnFootRate: number;
  InCarRate: number;
  WeaponRate: number;
  Multiplier: number;
  LagCompensation: number;
  ServerName: string;
  VehicleModels: Uint8Array; // MAX_VEHICLE_MODELS (212) bytes
  EnableVehicleFriendlyFire: number;
}
export const PlayerInitCodec: NetCodec<PlayerInit> = {
  name: "PlayerInit",
  id: RPC.PlayerInit,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const EnableZoneNames = bs.readBit();
    const UsePlayerPedAnims = bs.readBit();
    const AllowInteriorWeapons = bs.readBit();
    const UseLimitGlobalChatRadius = bs.readBit();
    const LimitGlobalChatRadius = bs.readFLOAT();
    const EnableStuntBonus = bs.readBit();
    const SetNameTagDrawDistance = bs.readFLOAT();
    const DisableInteriorEnterExits = bs.readBit();
    const DisableNameTagLOS = bs.readBit();
    const ManualVehicleEngineAndLights = bs.readBit();
    const SetSpawnInfoCount = bs.readU32();
    const PlayerID = bs.readU16();
    const ShowNameTags = bs.readBit();
    const ShowPlayerMarkers = bs.readU32();
    const SetWorldTime = bs.readU8();
    const SetWeather = bs.readU8();
    const SetGravity = bs.readFLOAT();
    const LanMode = bs.readBit();
    const SetDeathDropAmount = bs.readU32();
    const Instagib = bs.readBit();
    const OnFootRate = bs.readU32();
    const InCarRate = bs.readU32();
    const WeaponRate = bs.readU32();
    const Multiplier = bs.readU32();
    const LagCompensation = bs.readU32();
    const ServerName = bs.readDynStr8();
    const VehicleModels = bs.readBytes(MAX_VEHICLE_MODELS);
    const EnableVehicleFriendlyFire = bs.readU32();
    if (
      EnableZoneNames === null || UsePlayerPedAnims === null || AllowInteriorWeapons === null ||
      UseLimitGlobalChatRadius === null || LimitGlobalChatRadius === null || EnableStuntBonus === null ||
      SetNameTagDrawDistance === null || DisableInteriorEnterExits === null || DisableNameTagLOS === null ||
      ManualVehicleEngineAndLights === null || SetSpawnInfoCount === null || PlayerID === null ||
      ShowNameTags === null || ShowPlayerMarkers === null || SetWorldTime === null || SetWeather === null ||
      SetGravity === null || LanMode === null || SetDeathDropAmount === null || Instagib === null ||
      OnFootRate === null || InCarRate === null || WeaponRate === null || Multiplier === null ||
      LagCompensation === null || ServerName === null || VehicleModels === null || EnableVehicleFriendlyFire === null
    ) {
      return null;
    }
    return {
      EnableZoneNames, UsePlayerPedAnims, AllowInteriorWeapons, UseLimitGlobalChatRadius,
      LimitGlobalChatRadius, EnableStuntBonus, SetNameTagDrawDistance, DisableInteriorEnterExits,
      DisableNameTagLOS, ManualVehicleEngineAndLights, SetSpawnInfoCount, PlayerID, ShowNameTags,
      ShowPlayerMarkers, SetWorldTime, SetWeather, SetGravity, LanMode, SetDeathDropAmount, Instagib,
      OnFootRate, InCarRate, WeaponRate, Multiplier, LagCompensation, ServerName, VehicleModels,
      EnableVehicleFriendlyFire,
    };
  },
  encode(p, bs = new BitStream()) {
    bs.writeBit(p.EnableZoneNames);
    bs.writeBit(p.UsePlayerPedAnims);
    bs.writeBit(p.AllowInteriorWeapons);
    bs.writeBit(p.UseLimitGlobalChatRadius);
    bs.writeF32(p.LimitGlobalChatRadius);
    bs.writeBit(p.EnableStuntBonus);
    bs.writeF32(p.SetNameTagDrawDistance);
    bs.writeBit(p.DisableInteriorEnterExits);
    bs.writeBit(p.DisableNameTagLOS);
    bs.writeBit(p.ManualVehicleEngineAndLights);
    bs.writeU32(p.SetSpawnInfoCount);
    bs.writeU16(p.PlayerID);
    bs.writeBit(p.ShowNameTags);
    bs.writeU32(p.ShowPlayerMarkers);
    bs.writeU8(p.SetWorldTime);
    bs.writeU8(p.SetWeather);
    bs.writeF32(p.SetGravity);
    bs.writeBit(p.LanMode);
    bs.writeU32(p.SetDeathDropAmount);
    bs.writeBit(p.Instagib);
    bs.writeU32(p.OnFootRate);
    bs.writeU32(p.InCarRate);
    bs.writeU32(p.WeaponRate);
    bs.writeU32(p.Multiplier);
    bs.writeU32(p.LagCompensation);
    bs.writeDynStr8(p.ServerName);
    bs.writeBytes(p.VehicleModels.subarray(0, MAX_VEHICLE_MODELS));
    bs.writeU32(p.EnableVehicleFriendlyFire);
    return bs;
  },
};

export interface GivePlayerWeapon { Weapon: number; Ammo: number; }
export const GivePlayerWeaponCodec: NetCodec<GivePlayerWeapon> = {
  name: "GivePlayerWeapon",
  id: RPC.GivePlayerWeapon,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Weapon = bs.readU32();
    const Ammo = bs.readU32();
    if (Weapon === null || Ammo === null) return null;
    return { Weapon, Ammo };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU32(p.Weapon);
    bs.writeU32(p.Ammo);
    return bs;
  },
};

export interface ResetPlayerWeapons {}
export const ResetPlayerWeaponsCodec: NetCodec<ResetPlayerWeapons> = {
  name: "ResetPlayerWeapons",
  id: RPC.ResetPlayerWeapons,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode() {
    return {};
  },
  encode(_p, bs = new BitStream()) {
    return bs;
  },
};

export interface SetPlayerArmedWeapon { Weapon: number; }
export const SetPlayerArmedWeaponCodec: NetCodec<SetPlayerArmedWeapon> = {
  name: "SetPlayerArmedWeapon",
  id: RPC.SetPlayerArmedWeapon,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Weapon = bs.readU32();
    return Weapon === null ? null : { Weapon };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU32(p.Weapon);
    return bs;
  },
};

export interface SetPlayerChatBubble {
  PlayerID: number;
  Col: Colour;
  DrawDistance: number;
  ExpireTime: number;
  Text: string;
}
export const SetPlayerChatBubbleCodec: NetCodec<SetPlayerChatBubble> = {
  name: "SetPlayerChatBubble",
  id: RPC.SetPlayerChatBubble,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const rgba = bs.readU32();
    const DrawDistance = bs.readFLOAT();
    const ExpireTime = bs.readU32();
    const Text = bs.readDynStr8();
    if (PlayerID === null || rgba === null || DrawDistance === null || ExpireTime === null || Text === null) return null;
    return { PlayerID, Col: colourFromRGBA(rgba), DrawDistance, ExpireTime, Text };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeU32(colourToRGBA(p.Col));
    bs.writeF32(p.DrawDistance);
    bs.writeU32(p.ExpireTime);
    bs.writeDynStr8(p.Text);
    return bs;
  },
};

export interface PlayerStreamIn {
  PlayerID: number;
  Team: number;
  Skin: number;
  CustomSkin?: number;
  Pos: Vector3;
  Angle: number;
  Col: Colour;
  FightingStyle: number;
  SkillLevel: number[];
  isDL: boolean;
}
/** PlayerStreamIn bytes after `Skin` for a 0.3.7 recipient: Pos 12 + Angle 4 + Col 4 + FightingStyle 1 + SkillLevel 22. */
const STREAM_IN_TAIL_BYTES = 12 + 4 + 4 + 1 + 22;

export const PlayerStreamInCodec: NetCodec<PlayerStreamIn> = {
  name: "PlayerStreamIn",
  id: RPC.PlayerStreamIn,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const Team = bs.readU8();
    const Skin = bs.readU32();
    // `CustomSkin` is written ONLY for 0.3.DL recipients (core.hpp PlayerStreamIn::write:
    // `if (isDL) bs.writeUINT32(CustomSkin)`; player.cpp passes the recipient's client
    // version). A 0.3.7 client (us) gets the 43-byte tail; reading the u32 unconditionally
    // made every stream-in decode null (remote skins never applied — 2026-10-16 fix).
    const tailBytes = bs.getNumberOfUnreadBits() >>> 3;
    const CustomSkin = tailBytes >= STREAM_IN_TAIL_BYTES + 4 ? bs.readU32() : null;
    const Pos = bs.readVEC3();
    const Angle = bs.readFLOAT();
    const rgba = bs.readU32();
    const FightingStyle = bs.readU8();
    const SkillLevel = bs.readU16Array(11);
    if (PlayerID === null || Team === null || Skin === null || Pos === null || Angle === null ||
      rgba === null || FightingStyle === null || SkillLevel === null) {
      return null;
    }
    return {
      PlayerID, Team, Skin,
      CustomSkin: CustomSkin ?? undefined,
      Pos, Angle,
      Col: colourFromRGBA(rgba),
      FightingStyle,
      SkillLevel,
      isDL: CustomSkin !== null,
    };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeU8(p.Team);
    bs.writeU32(p.Skin);
    if (p.isDL) bs.writeU32(p.CustomSkin ?? 0);
    bs.writeVec3(p.Pos);
    bs.writeF32(p.Angle);
    bs.writeU32(colourToRGBA(p.Col));
    bs.writeU8(p.FightingStyle);
    bs.writeU16Array(p.SkillLevel);
    return bs;
  },
};

export interface PlayerStreamOut { PlayerID: number; }
export const PlayerStreamOutCodec: NetCodec<PlayerStreamOut> = {
  name: "PlayerStreamOut",
  id: RPC.PlayerStreamOut,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    return bs;
  },
};

export interface SetPlayerName { PlayerID: number; Name: string; Success: number; }
export const SetPlayerNameCodec: NetCodec<SetPlayerName> = {
  name: "SetPlayerName",
  id: RPC.SetPlayerName,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const Name = bs.readDynStr8();
    const Success = bs.readU8();
    if (PlayerID === null || Name === null || Success === null) return null;
    return { PlayerID, Name, Success };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeDynStr8(p.Name);
    bs.writeU8(p.Success);
    return bs;
  },
};

export interface SendClientMessage { Message: string; Col: Colour; }
export const SendClientMessageCodec: NetCodec<SendClientMessage> = {
  name: "SendClientMessage",
  id: RPC.SendClientMessage,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const rgba = bs.readU32();
    const Message = bs.readDynStr32();
    if (rgba === null || Message === null) return null;
    return { Message, Col: colourFromRGBA(rgba) };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU32(colourToRGBA(p.Col));
    bs.writeDynStr32(p.Message);
    return bs;
  },
};

export interface PlayerRequestChatMessage { message: string; }
export const PlayerRequestChatMessageCodec: NetCodec<PlayerRequestChatMessage> = {
  name: "PlayerRequestChatMessage",
  id: RPC.PlayerRequestChatMessage,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const message = bs.readDynStr8();
    return message === null ? null : { message };
  },
};

export interface PlayerChatMessage { PlayerID: number; message: string; }
export const PlayerChatMessageCodec: NetCodec<PlayerChatMessage> = {
  name: "PlayerChatMessage",
  id: RPC.PlayerChatMessage,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const message = bs.readDynStr8();
    if (PlayerID === null || message === null) return null;
    return { PlayerID, message };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeDynStr8(p.message);
    return bs;
  },
};

export interface PlayerRequestCommandMessage { message: string; }
export const PlayerRequestCommandMessageCodec: NetCodec<PlayerRequestCommandMessage> = {
  name: "PlayerRequestCommandMessage",
  id: RPC.PlayerRequestCommandMessage,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const len = bs.readU32();
    if (len === null || len < 2 || len > 256) return null;
    if (len > Math.ceil(bs.getNumberOfUnreadBits() / 8)) return null;
    const data = bs.readBytes(len);
    if (!data) return null;
    return { message: latin1(data) };
  },
};

export interface PlayerCommandMessage { message: string; }
export const PlayerCommandMessageCodec: NetCodec<PlayerCommandMessage> = {
  name: "PlayerCommandMessage",
  id: RPC.PlayerCommandMessage,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const message = bs.readDynStr32();
    return message === null ? null : { message };
  },
  encode(p, bs = new BitStream()) {
    bs.writeDynStr32(p.message);
    return bs;
  },
};

export interface SendDeathMessage { HasKiller: boolean; KillerID: number; PlayerID: number; reason: number; }
export const SendDeathMessageCodec: NetCodec<SendDeathMessage> = {
  name: "SendDeathMessage",
  id: RPC.SendDeathMessage,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const KillerID = bs.readU16();
    const PlayerID = bs.readU16();
    const reason = bs.readU8();
    if (KillerID === null || PlayerID === null || reason === null) return null;
    return { HasKiller: KillerID !== 0xffff, KillerID, PlayerID, reason };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.HasKiller ? p.KillerID : 0xffff);
    bs.writeU16(p.PlayerID);
    bs.writeU8(p.reason);
    return bs;
  },
};

export interface SendGameTimeUpdate { Time: number; }
export const SendGameTimeUpdateCodec: NetCodec<SendGameTimeUpdate> = {
  name: "SendGameTimeUpdate",
  id: RPC.SendGameTimeUpdate,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Time = bs.readINT32();
    return Time === null ? null : { Time };
  },
  encode(p, bs = new BitStream()) {
    bs.writeI32(p.Time); // C++ truncates long long to INT32 here
    return bs;
  },
};

export interface SetPlayerWeather { WeatherID: number; }
export const SetPlayerWeatherCodec: NetCodec<SetPlayerWeather> = {
  name: "SetPlayerWeather",
  id: RPC.SetPlayerWeather,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const WeatherID = bs.readU8();
    return WeatherID === null ? null : { WeatherID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.WeatherID);
    return bs;
  },
};

export interface SetWorldBounds { coords: Vector4; }
export const SetWorldBoundsCodec: NetCodec<SetWorldBounds> = {
  name: "SetWorldBounds",
  id: RPC.SetWorldBounds,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const coords = bs.readVEC4();
    return coords === null ? null : { coords };
  },
  encode(p, bs = new BitStream()) {
    bs.writeVec4(p.coords);
    return bs;
  },
};

export interface SetPlayerColor { PlayerID: number; Col: Colour; }
export const SetPlayerColorCodec: NetCodec<SetPlayerColor> = {
  name: "SetPlayerColor",
  id: RPC.SetPlayerColor,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const rgba = bs.readU32();
    if (PlayerID === null || rgba === null) return null;
    return { PlayerID, Col: colourFromRGBA(rgba) };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeU32(colourToRGBA(p.Col));
    return bs;
  },
};

export interface SetPlayerPosition { Pos: Vector3; }
export const SetPlayerPositionCodec: NetCodec<SetPlayerPosition> = {
  name: "SetPlayerPosition",
  id: RPC.SetPlayerPosition,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Pos = bs.readVEC3();
    return Pos === null ? null : { Pos };
  },
  encode(p, bs = new BitStream()) {
    bs.writeVec3(p.Pos);
    return bs;
  },
};

export interface SetPlayerCameraPosition { Pos: Vector3; }
export const SetPlayerCameraPositionCodec: NetCodec<SetPlayerCameraPosition> = {
  name: "SetPlayerCameraPosition",
  id: RPC.SetPlayerCameraPosition,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Pos = bs.readVEC3();
    return Pos === null ? null : { Pos };
  },
  encode(p, bs = new BitStream()) {
    bs.writeVec3(p.Pos);
    return bs;
  },
};

export interface SetPlayerCameraLookAt { Pos: Vector3; CutType: number; }
export const SetPlayerCameraLookAtCodec: NetCodec<SetPlayerCameraLookAt> = {
  name: "SetPlayerCameraLookAt",
  id: RPC.SetPlayerCameraLookAt,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Pos = bs.readVEC3();
    const CutType = bs.readU8();
    if (Pos === null || CutType === null) return null;
    return { Pos, CutType };
  },
  encode(p, bs = new BitStream()) {
    bs.writeVec3(p.Pos);
    bs.writeU8(p.CutType);
    return bs;
  },
};

export interface SetPlayerCameraBehindPlayer {}
export const SetPlayerCameraBehindPlayerCodec: NetCodec<SetPlayerCameraBehindPlayer> = {
  name: "SetPlayerCameraBehindPlayer",
  id: RPC.SetPlayerCameraBehindPlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode() {
    return {};
  },
  encode(_p, bs = new BitStream()) {
    return bs;
  },
};

export interface InterpolateCamera {
  PosSet: boolean;
  From: Vector3;
  To: Vector3;
  Time: number;
  Cut: number;
}
export const InterpolateCameraCodec: NetCodec<InterpolateCamera> = {
  name: "InterpolateCamera",
  id: RPC.InterpolateCamera,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PosSet = bs.readBit();
    const From = bs.readVEC3();
    const To = bs.readVEC3();
    const Time = bs.readU32();
    const Cut = bs.readU8();
    if (PosSet === null || From === null || To === null || Time === null || Cut === null) return null;
    return { PosSet, From, To, Time, Cut };
  },
  encode(p, bs = new BitStream()) {
    bs.writeBit(p.PosSet);
    bs.writeVec3(p.From);
    bs.writeVec3(p.To);
    bs.writeU32(p.Time);
    bs.writeU8(p.Cut);
    return bs;
  },
};

export interface AttachCameraToObject { ObjectID: number; }
export const AttachCameraToObjectCodec: NetCodec<AttachCameraToObject> = {
  name: "AttachCameraToObject",
  id: RPC.AttachCameraToObject,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ObjectID = bs.readU16();
    return ObjectID === null ? null : { ObjectID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.ObjectID);
    return bs;
  },
};

export interface SetPlayerPositionFindZ { Pos: Vector3; }
export const SetPlayerPositionFindZCodec: NetCodec<SetPlayerPositionFindZ> = {
  name: "SetPlayerPositionFindZ",
  id: RPC.SetPlayerPositionFindZ,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Pos = bs.readVEC3();
    return Pos === null ? null : { Pos };
  },
  encode(p, bs = new BitStream()) {
    bs.writeVec3(p.Pos);
    return bs;
  },
};

export interface SetPlayerFacingAngle { Angle: number; }
export const SetPlayerFacingAngleCodec: NetCodec<SetPlayerFacingAngle> = {
  name: "SetPlayerFacingAngle",
  id: RPC.SetPlayerFacingAngle,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Angle = bs.readFLOAT();
    return Angle === null ? null : { Angle };
  },
  encode(p, bs = new BitStream()) {
    bs.writeF32(p.Angle);
    return bs;
  },
};

export interface SetPlayerTeam { PlayerID: number; Team: number; }
export const SetPlayerTeamCodec: NetCodec<SetPlayerTeam> = {
  name: "SetPlayerTeam",
  id: RPC.SetPlayerTeam,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const Team = bs.readU8();
    if (PlayerID === null || Team === null) return null;
    return { PlayerID, Team };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeU8(p.Team);
    return bs;
  },
};

export interface SetPlayerFightingStyle { PlayerID: number; Style: number; }
export const SetPlayerFightingStyleCodec: NetCodec<SetPlayerFightingStyle> = {
  name: "SetPlayerFightingStyle",
  id: RPC.SetPlayerFightingStyle,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const Style = bs.readU8();
    if (PlayerID === null || Style === null) return null;
    return { PlayerID, Style };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeU8(p.Style);
    return bs;
  },
};

export interface SetPlayerSkillLevel { PlayerID: number; SkillType: number; SkillLevel: number; }
export const SetPlayerSkillLevelCodec: NetCodec<SetPlayerSkillLevel> = {
  name: "SetPlayerSkillLevel",
  id: RPC.SetPlayerSkillLevel,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const SkillType = bs.readU32();
    const SkillLevel = bs.readU16();
    if (PlayerID === null || SkillType === null || SkillLevel === null) return null;
    return { PlayerID, SkillType, SkillLevel };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeU32(p.SkillType);
    bs.writeU16(p.SkillLevel);
    return bs;
  },
};

export interface SetPlayerSkin { PlayerID: number; Skin: number; CustomSkin: number; isDL: boolean; }
export const SetPlayerSkinCodec: NetCodec<SetPlayerSkin> = {
  name: "SetPlayerSkin",
  id: RPC.SetPlayerSkin,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    // Only the DL layout can be decoded unambiguously; mirrors C++ read absence
    // by decoding the 0.3.7 layout (u32 PlayerID + u32 Skin).
    const PlayerID = bs.readU32();
    const Skin = bs.readU32();
    if (PlayerID === null || Skin === null) return null;
    return { PlayerID, Skin, CustomSkin: 0, isDL: false };
  },
  encode(p, bs = new BitStream()) {
    if (!p.isDL) {
      // C++ quirk: the non-DL branch writes PlayerID as UINT32 (not UINT16).
      bs.writeU32(p.PlayerID);
      bs.writeU32(p.Skin);
      return bs;
    }
    bs.writeU16(p.PlayerID);
    bs.writeU32(p.Skin);
    bs.writeU32(p.CustomSkin);
    return bs;
  },
};

export interface SetPlayerHealth { Health: number; }
export const SetPlayerHealthCodec: NetCodec<SetPlayerHealth> = {
  name: "SetPlayerHealth",
  id: RPC.SetPlayerHealth,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Health = bs.readFLOAT();
    return Health === null ? null : { Health };
  },
  encode(p, bs = new BitStream()) {
    bs.writeF32(p.Health);
    return bs;
  },
};

export interface SetPlayerArmour { Armour: number; }
export const SetPlayerArmourCodec: NetCodec<SetPlayerArmour> = {
  name: "SetPlayerArmour",
  id: RPC.SetPlayerArmour,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Armour = bs.readFLOAT();
    return Armour === null ? null : { Armour };
  },
  encode(p, bs = new BitStream()) {
    bs.writeF32(p.Armour);
    return bs;
  },
};

export interface SetPlayerSpecialAction { Action: number; }
export const SetPlayerSpecialActionCodec: NetCodec<SetPlayerSpecialAction> = {
  name: "SetPlayerSpecialAction",
  id: RPC.SetPlayerSpecialAction,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Action = bs.readU8();
    return Action === null ? null : { Action };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.Action);
    return bs;
  },
};

export interface SetPlayerVelocity { Velocity: Vector3; }
export const SetPlayerVelocityCodec: NetCodec<SetPlayerVelocity> = {
  name: "SetPlayerVelocity",
  id: RPC.SetPlayerVelocity,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Velocity = bs.readVEC3();
    return Velocity === null ? null : { Velocity };
  },
  encode(p, bs = new BitStream()) {
    bs.writeVec3(p.Velocity);
    return bs;
  },
};

export interface ApplyPlayerAnimation { PlayerID: number; Anim: AnimationData; }
export const ApplyPlayerAnimationCodec: NetCodec<ApplyPlayerAnimation> = {
  name: "ApplyPlayerAnimation",
  id: RPC.ApplyPlayerAnimation,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const lib = bs.readDynStr8();
    const name = bs.readDynStr8();
    const delta = bs.readFLOAT();
    const loop = bs.readBit();
    const lockX = bs.readBit();
    const lockY = bs.readBit();
    const freeze = bs.readBit();
    const time = bs.readU32();
    if (PlayerID === null || lib === null || name === null || delta === null ||
      loop === null || lockX === null || lockY === null || freeze === null || time === null) {
      return null;
    }
    return { PlayerID, Anim: { delta, loop, lockX, lockY, freeze, time, lib, name } };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeDynStr8(p.Anim.lib);
    bs.writeDynStr8(p.Anim.name);
    bs.writeF32(p.Anim.delta);
    bs.writeBit(p.Anim.loop);
    bs.writeBit(p.Anim.lockX);
    bs.writeBit(p.Anim.lockY);
    bs.writeBit(p.Anim.freeze);
    bs.writeU32(p.Anim.time);
    return bs;
  },
};

export interface ClearPlayerTasks { PlayerID: number; }
export const ClearPlayerTasksCodec: NetCodec<ClearPlayerTasks> = {
  name: "ClearPlayerTasks",
  id: RPC.ClearPlayerTasks,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    return PlayerID === null ? null : { PlayerID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    return bs;
  },
};

export interface TogglePlayerControllable { Enable: boolean; }
export const TogglePlayerControllableCodec: NetCodec<TogglePlayerControllable> = {
  name: "TogglePlayerControllable",
  id: RPC.TogglePlayerControllable,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Enable = bs.readU8();
    return Enable === null ? null : { Enable: Enable !== 0 };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.Enable ? 1 : 0);
    return bs;
  },
};

export interface TogglePlayerSpectating { Enable: boolean; }
export const TogglePlayerSpectatingCodec: NetCodec<TogglePlayerSpectating> = {
  name: "TogglePlayerSpectating",
  id: RPC.TogglePlayerSpectating,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    // written as UINT32 by the server
    const Enable = bs.readU32();
    return Enable === null ? null : { Enable: Enable !== 0 };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU32(p.Enable ? 1 : 0);
    return bs;
  },
};

export interface PlayerPlaySound { SoundID: number; Position: Vector3; }
export const PlayerPlaySoundCodec: NetCodec<PlayerPlaySound> = {
  name: "PlayerPlaySound",
  id: RPC.PlayerPlaySound,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const SoundID = bs.readU32();
    const Position = bs.readVEC3();
    if (SoundID === null || Position === null) return null;
    return { SoundID, Position };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU32(p.SoundID);
    bs.writeVec3(p.Position);
    return bs;
  },
};

export interface GivePlayerMoney { Money: number; }
export const GivePlayerMoneyCodec: NetCodec<GivePlayerMoney> = {
  name: "GivePlayerMoney",
  id: RPC.GivePlayerMoney,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Money = bs.readINT32();
    return Money === null ? null : { Money };
  },
  encode(p, bs = new BitStream()) {
    bs.writeI32(p.Money);
    return bs;
  },
};

export interface ResetPlayerMoney {}
export const ResetPlayerMoneyCodec: NetCodec<ResetPlayerMoney> = {
  name: "ResetPlayerMoney",
  id: RPC.ResetPlayerMoney,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode() {
    return {};
  },
  encode(_p, bs = new BitStream()) {
    return bs;
  },
};

export interface SetPlayerTime { Hour: number; Minute: number; }
export const SetPlayerTimeCodec: NetCodec<SetPlayerTime> = {
  name: "SetPlayerTime",
  id: RPC.SetPlayerTime,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Hour = bs.readU8();
    const Minute = bs.readU8();
    if (Hour === null || Minute === null) return null;
    return { Hour, Minute };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.Hour);
    bs.writeU8(p.Minute);
    return bs;
  },
};

export interface TogglePlayerClock { Toggle: boolean; }
export const TogglePlayerClockCodec: NetCodec<TogglePlayerClock> = {
  name: "TogglePlayerClock",
  id: RPC.TogglePlayerClock,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Toggle = bs.readU8();
    return Toggle === null ? null : { Toggle: Toggle !== 0 };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.Toggle ? 1 : 0);
    return bs;
  },
};

export interface OnPlayerDeath { Reason: number; KillerID: number; }
export const OnPlayerDeathCodec: NetCodec<OnPlayerDeath> = {
  name: "OnPlayerDeath",
  id: RPC.OnPlayerDeath,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Reason = bs.readU8();
    const KillerID = bs.readU16();
    if (Reason === null || KillerID === null) return null;
    return { Reason, KillerID };
  },
};

export interface OnPlayerCameraTarget {
  TargetObjectID: number;
  TargetVehicleID: number;
  TargetPlayerID: number;
  TargetActorID: number;
}
export const OnPlayerCameraTargetCodec: NetCodec<OnPlayerCameraTarget> = {
  name: "OnPlayerCameraTarget",
  id: RPC.OnPlayerCameraTarget,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const TargetObjectID = bs.readU16();
    const TargetVehicleID = bs.readU16();
    const TargetPlayerID = bs.readU16();
    const TargetActorID = bs.readU16();
    if (TargetObjectID === null || TargetVehicleID === null || TargetPlayerID === null || TargetActorID === null) {
      return null;
    }
    return { TargetObjectID, TargetVehicleID, TargetPlayerID, TargetActorID };
  },
};

export interface PlayerDeath { PlayerID: number; }
export const PlayerDeathCodec: NetCodec<PlayerDeath> = {
  name: "PlayerDeath",
  id: RPC.PlayerDeath,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    return PlayerID === null ? null : { PlayerID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    return bs;
  },
};

export interface SetPlayerShopName { Name: string; } // fixed 32-byte array on the wire
export const SetPlayerShopNameCodec: NetCodec<SetPlayerShopName> = {
  name: "SetPlayerShopName",
  id: RPC.SetPlayerShopName,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const raw = bs.readBytes(0x20);
    if (!raw) return null;
    const nul = raw.indexOf(0);
    return { Name: latin1(nul === -1 ? raw : raw.subarray(0, nul)) };
  },
  encode(p, bs = new BitStream()) {
    // StaticString<0x20> is written as a fixed, zero-padded 32-byte array.
    const buf = new Uint8Array(0x20);
    const src = latin1BytesOf(p.Name);
    buf.set(src.subarray(0, 0x20 - 1));
    bs.writeBytes(buf);
    return bs;
  },
};

export interface SetPlayerDrunkLevel { Level: number; }
export const SetPlayerDrunkLevelCodec: NetCodec<SetPlayerDrunkLevel> = {
  name: "SetPlayerDrunkLevel",
  id: RPC.SetPlayerDrunkLevel,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Level = bs.readINT32();
    return Level === null ? null : { Level };
  },
  encode(p, bs = new BitStream()) {
    bs.writeI32(p.Level);
    return bs;
  },
};

export interface PlayAudioStreamForPlayer {
  URL: string;
  Position: Vector3;
  Distance: number;
  Usepos: boolean;
}
export const PlayAudioStreamForPlayerCodec: NetCodec<PlayAudioStreamForPlayer> = {
  name: "PlayAudioStreamForPlayer",
  id: RPC.PlayAudioStreamForPlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const URL = bs.readDynStr8();
    const Position = bs.readVEC3();
    const Distance = bs.readFLOAT();
    const Usepos = bs.readU8();
    if (URL === null || Position === null || Distance === null || Usepos === null) return null;
    return { URL, Position, Distance, Usepos: Usepos !== 0 };
  },
  encode(p, bs = new BitStream()) {
    bs.writeDynStr8(p.URL);
    bs.writeVec3(p.Position);
    bs.writeF32(p.Distance);
    bs.writeU8(p.Usepos ? 1 : 0);
    return bs;
  },
};

export interface PlayCrimeReport {
  Suspect: number;
  InVehicle: number;
  VehicleModel: number;
  VehicleColour: number;
  CrimeID: number;
  Position: Vector3;
}
export const PlayCrimeReportCodec: NetCodec<PlayCrimeReport> = {
  name: "PlayCrimeReport",
  id: RPC.PlayCrimeReport,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Suspect = bs.readU16();
    const InVehicle = bs.readU32();
    const VehicleModel = bs.readU32();
    const VehicleColour = bs.readU32();
    const CrimeID = bs.readU32();
    const Position = bs.readVEC3();
    if (Suspect === null || InVehicle === null || VehicleModel === null || VehicleColour === null ||
      CrimeID === null || Position === null) {
      return null;
    }
    return { Suspect, InVehicle, VehicleModel, VehicleColour, CrimeID, Position };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.Suspect);
    bs.writeU32(p.InVehicle);
    bs.writeU32(p.VehicleModel);
    bs.writeU32(p.VehicleColour);
    bs.writeU32(p.CrimeID);
    bs.writeVec3(p.Position);
    return bs;
  },
};

export interface StopAudioStreamForPlayer {}
export const StopAudioStreamForPlayerCodec: NetCodec<StopAudioStreamForPlayer> = {
  name: "StopAudioStreamForPlayer",
  id: RPC.StopAudioStreamForPlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode() {
    return {};
  },
  encode(_p, bs = new BitStream()) {
    return bs;
  },
};

export interface SetPlayerAmmo { Weapon: number; Ammo: number; }
export const SetPlayerAmmoCodec: NetCodec<SetPlayerAmmo> = {
  name: "SetPlayerAmmo",
  id: RPC.SetPlayerAmmo,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Weapon = bs.readU8();
    const Ammo = bs.readU16();
    if (Weapon === null || Ammo === null) return null;
    return { Weapon, Ammo };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.Weapon);
    bs.writeU16(p.Ammo);
    return bs;
  },
};

export interface ScorePingEntry { id: number; score: number; ping: number; }
export interface SendPlayerScoresAndPings { Players: ScorePingEntry[]; }
export const SendPlayerScoresAndPingsCodec: NetCodec<SendPlayerScoresAndPings> = {
  name: "SendPlayerScoresAndPings",
  id: RPC.SendPlayerScoresAndPings,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Players: ScorePingEntry[] = [];
    while (bs.getNumberOfUnreadBits() >= 80) {
      const id = bs.readU16();
      const score = bs.readI32();
      const ping = bs.readU32();
      if (id === null || score === null || ping === null) break;
      Players.push({ id, score, ping });
    }
    return { Players };
  },
  encode(p, bs = new BitStream()) {
    for (const e of p.Players) {
      bs.writeU16(e.id);
      bs.writeI32(e.score);
      bs.writeU32(e.ping);
    }
    return bs;
  },
};

export interface OnPlayerRequestScoresAndPings {}
export const OnPlayerRequestScoresAndPingsCodec: NetCodec<OnPlayerRequestScoresAndPings> = {
  name: "OnPlayerRequestScoresAndPings",
  id: RPC.OnPlayerRequestScoresAndPings,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode() {
    return {};
  },
};

export interface RemoveBuildingForPlayer { ModelID: number; Position: Vector3; Radius: number; }
export const RemoveBuildingForPlayerCodec: NetCodec<RemoveBuildingForPlayer> = {
  name: "RemoveBuildingForPlayer",
  id: RPC.RemoveBuildingForPlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ModelID = bs.readU32();
    const Position = bs.readVEC3();
    const Radius = bs.readFLOAT();
    if (ModelID === null || Position === null || Radius === null) return null;
    return { ModelID, Position, Radius };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU32(p.ModelID);
    bs.writeVec3(p.Position);
    bs.writeF32(p.Radius);
    return bs;
  },
};

export interface CreateExplosion { vec: Vector3; type: number; radius: number; }
export const CreateExplosionCodec: NetCodec<CreateExplosion> = {
  name: "CreateExplosion",
  id: RPC.CreateExplosion,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const vec = bs.readVEC3();
    const type = bs.readU32();
    const radius = bs.readFLOAT();
    if (vec === null || type === null || radius === null) return null;
    return { vec, type, radius };
  },
  encode(p, bs = new BitStream()) {
    bs.writeVec3(p.vec);
    bs.writeU32(p.type);
    bs.writeF32(p.radius);
    return bs;
  },
};

export interface SetPlayerInterior { Interior: number; }
export const SetPlayerInteriorCodec: NetCodec<SetPlayerInterior> = {
  name: "SetPlayerInterior",
  id: RPC.SetPlayerInterior,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Interior = bs.readU8();
    return Interior === null ? null : { Interior };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.Interior);
    return bs;
  },
};

export interface SetPlayerWantedLevel { Level: number; }
export const SetPlayerWantedLevelCodec: NetCodec<SetPlayerWantedLevel> = {
  name: "SetPlayerWantedLevel",
  id: RPC.SetPlayerWantedLevel,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Level = bs.readU8();
    return Level === null ? null : { Level };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.Level);
    return bs;
  },
};

export interface ToggleWidescreen { enable: boolean; }
export const ToggleWidescreenCodec: NetCodec<ToggleWidescreen> = {
  name: "ToggleWidescreen",
  id: RPC.ToggleWidescreen,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const enable = bs.readU8();
    return enable === null ? null : { enable: enable !== 0 };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.enable ? 1 : 0);
    return bs;
  },
};

export interface OnPlayerGiveTakeDamage {
  Taking: boolean;
  PlayerID: number;
  Damage: number;
  WeaponID: number;
  Bodypart: number;
}
export const OnPlayerGiveTakeDamageCodec: NetCodec<OnPlayerGiveTakeDamage> = {
  name: "OnPlayerGiveTakeDamage",
  id: RPC.OnPlayerGiveTakeDamage,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Taking = bs.readBit();
    const PlayerID = bs.readU16();
    const Damage = bs.readFLOAT();
    const WeaponID = bs.readU32();
    const Bodypart = bs.readU32();
    if (Taking === null || PlayerID === null || Damage === null || WeaponID === null || Bodypart === null) {
      return null;
    }
    return { Taking, PlayerID, Damage, WeaponID, Bodypart };
  },
};

export interface OnPlayerInteriorChange { Interior: number; }
export const OnPlayerInteriorChangeCodec: NetCodec<OnPlayerInteriorChange> = {
  name: "OnPlayerInteriorChange",
  id: RPC.OnPlayerInteriorChange,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Interior = bs.readU8();
    return Interior === null ? null : { Interior };
  },
};

export interface SetPlayerCameraTargeting { Enabled: boolean; }
export const SetPlayerCameraTargetingCodec: NetCodec<SetPlayerCameraTargeting> = {
  name: "SetPlayerCameraTargeting",
  id: RPC.SetPlayerCameraTargeting,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Enabled = bs.readBit();
    return Enabled === null ? null : { Enabled };
  },
  encode(p, bs = new BitStream()) {
    bs.writeBit(p.Enabled);
    return bs;
  },
};

export interface SCMEvent {
  PlayerID: number;
  VehicleID: number;
  Arg1: number;
  Arg2: number;
  EventType: number;
}
export const SCMEventCodec: NetCodec<SCMEvent> = {
  name: "SCMEvent",
  id: RPC.SCMEvent,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    // NOTE: C++ read does NOT read PlayerID (it is implicit in the sender).
    const VehicleID = bs.readU32();
    const Arg1 = bs.readU32();
    const Arg2 = bs.readU32();
    const EventType = bs.readU32();
    if (VehicleID === null || Arg1 === null || Arg2 === null || EventType === null) return null;
    return { PlayerID: 0, VehicleID, Arg1, Arg2, EventType };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeU32(p.EventType);
    bs.writeU32(p.VehicleID);
    bs.writeU32(p.Arg1);
    bs.writeU32(p.Arg2);
    return bs;
  },
};

export interface SendGameText { Time: number; Style: number; Text: string; }
export const SendGameTextCodec: NetCodec<SendGameText> = {
  name: "SendGameText",
  id: RPC.SendGameText,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Style = bs.readU32();
    const Time = bs.readU32();
    const Text = bs.readDynStr32();
    if (Style === null || Time === null || Text === null) return null;
    return { Time, Style, Text };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU32(p.Style);
    bs.writeU32(p.Time);
    bs.writeDynStr32(p.Text);
    return bs;
  },
};

export interface SetPlayerGravity { Gravity: number; }
export const SetPlayerGravityCodec: NetCodec<SetPlayerGravity> = {
  name: "SetPlayerGravity",
  id: RPC.SetPlayerGravity,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Gravity = bs.readFLOAT();
    return Gravity === null ? null : { Gravity };
  },
  encode(p, bs = new BitStream()) {
    bs.writeF32(p.Gravity);
    return bs;
  },
};

export interface SetPlayerMapIcon {
  IconID: number;
  Pos: Vector3;
  Type: number;
  Col: Colour;
  Style: number;
}
export const SetPlayerMapIconCodec: NetCodec<SetPlayerMapIcon> = {
  name: "SetPlayerMapIcon",
  id: RPC.SetPlayerMapIcon,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const IconID = bs.readU8();
    const Pos = bs.readVEC3();
    const Type = bs.readU8();
    const rgba = bs.readU32();
    const Style = bs.readU8();
    if (IconID === null || Pos === null || Type === null || rgba === null || Style === null) return null;
    return { IconID, Pos, Type, Col: colourFromRGBA(rgba), Style };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.IconID);
    bs.writeVec3(p.Pos);
    bs.writeU8(p.Type);
    bs.writeU32(colourToRGBA(p.Col));
    bs.writeU8(p.Style);
    return bs;
  },
};

export interface RemovePlayerMapIcon { IconID: number; }
export const RemovePlayerMapIconCodec: NetCodec<RemovePlayerMapIcon> = {
  name: "RemovePlayerMapIcon",
  id: RPC.RemovePlayerMapIcon,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const IconID = bs.readU8();
    return IconID === null ? null : { IconID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.IconID);
    return bs;
  },
};

export interface ShowPlayerNameTagForPlayer { PlayerID: number; Show: boolean; }
export const ShowPlayerNameTagForPlayerCodec: NetCodec<ShowPlayerNameTagForPlayer> = {
  name: "ShowPlayerNameTagForPlayer",
  id: RPC.ShowPlayerNameTagForPlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const Show = bs.readU8();
    if (PlayerID === null || Show === null) return null;
    return { PlayerID, Show: Show !== 0 };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeU8(p.Show ? 1 : 0);
    return bs;
  },
};

export interface EnableStuntBonusForPlayer { Enable: boolean; }
export const EnableStuntBonusForPlayerCodec: NetCodec<EnableStuntBonusForPlayer> = {
  name: "EnableStuntBonusForPlayer",
  id: RPC.EnableStuntBonusForPlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Enable = bs.readBit();
    return Enable === null ? null : { Enable };
  },
  encode(p, bs = new BitStream()) {
    bs.writeBit(p.Enable);
    return bs;
  },
};

export interface OnPlayerClickMap { Pos: Vector3; }
export const OnPlayerClickMapCodec: NetCodec<OnPlayerClickMap> = {
  name: "OnPlayerClickMap",
  id: RPC.OnPlayerClickMap,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Pos = bs.readPosVEC3();
    return Pos === null ? null : { Pos };
  },
};

export interface OnPlayerClickPlayer { PlayerID: number; Source: number; }
export const OnPlayerClickPlayerCodec: NetCodec<OnPlayerClickPlayer> = {
  name: "OnPlayerClickPlayer",
  id: RPC.OnPlayerClickPlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const Source = bs.readU8();
    if (PlayerID === null || Source === null) return null;
    return { PlayerID, Source };
  },
};

export interface DisableRemoteVehicleCollisions { Disable: boolean; }
export const DisableRemoteVehicleCollisionsCodec: NetCodec<DisableRemoteVehicleCollisions> = {
  name: "DisableRemoteVehicleCollisions",
  id: RPC.DisableRemoteVehicleCollisions,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Disable = bs.readBit();
    return Disable === null ? null : { Disable };
  },
  encode(p, bs = new BitStream()) {
    bs.writeBit(p.Disable);
    return bs;
  },
};

export interface PlayerSpawn {}
export const PlayerSpawnCodec: NetCodec<PlayerSpawn> = {
  name: "PlayerSpawn",
  id: RPC.PlayerSpawn,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode() {
    return {};
  },
};

export interface ForcePlayerClassSelection {}
export const ForcePlayerClassSelectionCodec: NetCodec<ForcePlayerClassSelection> = {
  name: "ForcePlayerClassSelection",
  id: RPC.ForcePlayerClassSelection,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode() {
    return null; // C++ read returns false
  },
  encode(_p, bs = new BitStream()) {
    return bs;
  },
};

export interface PlayerSpectatePlayer { PlayerID: number; SpecCamMode: number; }
export const PlayerSpectatePlayerCodec: NetCodec<PlayerSpectatePlayer> = {
  name: "PlayerSpectatePlayer",
  id: RPC.PlayerSpectatePlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const SpecCamMode = bs.readU8();
    if (PlayerID === null || SpecCamMode === null) return null;
    return { PlayerID, SpecCamMode };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeU8(p.SpecCamMode);
    return bs;
  },
};

export interface PlayerSpectateVehicle { VehicleID: number; SpecCamMode: number; }
export const PlayerSpectateVehicleCodec: NetCodec<PlayerSpectateVehicle> = {
  name: "PlayerSpectateVehicle",
  id: RPC.PlayerSpectateVehicle,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VehicleID = bs.readU16();
    const SpecCamMode = bs.readU8();
    if (VehicleID === null || SpecCamMode === null) return null;
    return { VehicleID, SpecCamMode };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.VehicleID);
    bs.writeU8(p.SpecCamMode);
    return bs;
  },
};

export interface SetPlayerWorldTime { Time: number; }
export const SetPlayerWorldTimeCodec: NetCodec<SetPlayerWorldTime> = {
  name: "SetPlayerWorldTime",
  id: RPC.SetPlayerWorldTime,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Time = bs.readU8();
    return Time === null ? null : { Time };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.Time);
    return bs;
  },
};

export interface ClientCheck {
  Type: number;
  Address: number;
  Offset: number;
  Count: number;
  Results: number;
}
export const ClientCheckCodec: NetCodec<ClientCheck> = {
  name: "ClientCheck",
  id: RPC.ClientCheck,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    // C++ read (client response): u8 Type, u32 Address, u8 Results.
    const Type = bs.readU8();
    const Address = bs.readU32();
    const Results = bs.readU8();
    if (Type === null || Address === null || Results === null) return null;
    return { Type, Address, Offset: 0, Count: 0, Results };
  },
  encode(p, bs = new BitStream()) {
    // C++ write (server request): u8 Type, u32 Address, u16 Offset, u16 Count.
    bs.writeU8(p.Type);
    bs.writeU32(p.Address);
    bs.writeU16(p.Offset);
    bs.writeU16(p.Count);
    return bs;
  },
};

export interface PlayerClose {}
export const PlayerCloseCodec: NetCodec<PlayerClose> = {
  name: "PlayerClose",
  id: RPC.PlayerClose,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode() {
    return null;
  },
  encode(_p, bs = new BitStream()) {
    return bs;
  },
};

export interface SetPlayerVirtualWorld { worldId: number; }
export const SetPlayerVirtualWorldCodec: NetCodec<SetPlayerVirtualWorld> = {
  name: "SetPlayerVirtualWorld",
  id: RPC.SetPlayerVirtualWorld,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const worldId = bs.readI32();
    return worldId === null ? null : { worldId };
  },
  encode(p, bs = new BitStream()) {
    bs.writeI32(p.worldId);
    return bs;
  },
};

// ---------------------------------------------------------------------------
// Packets
// ---------------------------------------------------------------------------

export interface WeaponSlotEntry { slot: number; id: number; ammo: number; }

export interface PlayerFootSync {
  PlayerID: number;
  LeftRight: number;
  UpDown: number;
  Keys: number;
  /** Union: low 6 bits weapon, high 2 bits additional key. */
  WeaponAdditionalKey: number;
  SpecialAction: number;
  Position: Vector3;
  Rotation: Quat;
  HealthArmour: Vector2;
  Velocity: Vector3;
  AnimationID: number;
  AnimationFlags: number;
  SurfingData: PlayerSurfingData;
}
export const PlayerFootSyncCodec: NetCodec<PlayerFootSync> = {
  name: "PlayerFootSync",
  id: PACKET.PlayerFootSync,
  kind: PKT_KIND,
  channel: OrderingChannel.SyncPacket,
  /** Client -> server form (raw quaternion, 2-byte health/armour, ...). */
  decode(bs) {
    const LeftRight = bs.readU16();
    const UpDown = bs.readU16();
    const Keys = bs.readU16();
    const Position = bs.readPosVEC3();
    const Rotation = bs.readGTAQuat();
    const HealthArmour = bs.readCompressedPercentPair();
    const WeaponAdditionalKey = bs.readU8();
    const SpecialAction = bs.readU8();
    const Velocity = bs.readVelVEC3();
    const surfOffset = bs.readVEC3();
    const surfingID = bs.readU16();
    const AnimationID = bs.readU16();
    const AnimationFlags = bs.readU16();
    if (LeftRight === null || UpDown === null || Keys === null || Position === null || Rotation === null ||
      HealthArmour === null || WeaponAdditionalKey === null || SpecialAction === null || Velocity === null ||
      surfOffset === null || surfingID === null || AnimationID === null || AnimationFlags === null) {
      return null;
    }
    let surfType: SurfingType = SurfingType.None;
    let surfId = surfingID;
    if (surfingID < 1) {
      surfType = SurfingType.None;
    } else if (surfingID < VEHICLE_POOL_SIZE) {
      surfType = SurfingType.Vehicle;
    } else if (surfingID < VEHICLE_POOL_SIZE + OBJECT_POOL_SIZE) {
      surfId = surfingID - VEHICLE_POOL_SIZE;
      surfType = SurfingType.Object;
    } else {
      surfType = SurfingType.None;
    }
    return {
      PlayerID: 0,
      LeftRight,
      UpDown,
      Keys,
      WeaponAdditionalKey,
      SpecialAction,
      Position,
      Rotation,
      HealthArmour,
      Velocity,
      AnimationID,
      AnimationFlags,
      SurfingData: { type: surfType, id: surfId, offset: surfOffset },
    };
  },
  /** Server -> client form (compressed quaternion, nibble health/armour, ...). */
  encode(p, bs = new BitStream()) {
    bs.writeU8(PACKET.PlayerFootSync);
    bs.writeU16(p.PlayerID);
    bs.writeBit(p.LeftRight > 0);
    if (p.LeftRight) bs.writeU16(p.LeftRight);
    bs.writeBit(p.UpDown > 0);
    if (p.UpDown) bs.writeU16(p.UpDown);
    bs.writeU16(p.Keys);
    bs.writeVec3(p.Position);
    bs.writeGTAQuat(p.Rotation);
    bs.writeCompressedPercentPair(p.HealthArmour);
    bs.writeU8(p.WeaponAdditionalKey);
    bs.writeU8(p.SpecialAction);
    bs.writeCompressedVec3(p.Velocity);
    const sendSurfing = p.SurfingData.type !== SurfingType.None && p.SurfingData.type !== SurfingType.PlayerObject;
    bs.writeBit(sendSurfing);
    if (sendSurfing) {
      let id = 0;
      if (p.SurfingData.type === SurfingType.Vehicle) id = p.SurfingData.id;
      else if (p.SurfingData.type === SurfingType.Object) id = p.SurfingData.id + VEHICLE_POOL_SIZE;
      bs.writeU16(id);
      bs.writeVec3(p.SurfingData.offset);
    }
    bs.writeBit(p.AnimationID > 0);
    if (p.AnimationID) {
      bs.writeU16(p.AnimationID);
      bs.writeU16(p.AnimationFlags);
    }
    return bs;
  },
};

export interface PlayerAimSync {
  PlayerID: number;
  AimZ: number;
  CamFrontVector: Vector3;
  CamPos: Vector3;
  /** Union: low 6 bits cam zoom, high 2 bits weapon state. */
  ZoomWepState: number;
  AspectRatio: number;
  CamMode: number;
}
export const PlayerAimSyncCodec: NetCodec<PlayerAimSync> = {
  name: "PlayerAimSync",
  id: PACKET.PlayerAimSync,
  kind: PKT_KIND,
  channel: OrderingChannel.SyncPacket,
  decode(bs) {
    const CamMode = bs.readU8();
    const CamFrontVector = bs.readVEC3();
    const CamPos = bs.readPosVEC3();
    const AimZ = bs.readFLOAT();
    const ZoomWepState = bs.readU8();
    const AspectRatio = bs.readU8();
    if (CamMode === null || CamFrontVector === null || CamPos === null || AimZ === null ||
      ZoomWepState === null || AspectRatio === null) {
      return null;
    }
    return { PlayerID: 0, AimZ, CamFrontVector, CamPos, ZoomWepState, AspectRatio, CamMode };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(PACKET.PlayerAimSync);
    bs.writeU16(p.PlayerID);
    bs.writeU8(p.CamMode);
    bs.writeVec3(p.CamFrontVector);
    bs.writeVec3(p.CamPos);
    bs.writeF32(p.AimZ);
    bs.writeU8(p.ZoomWepState);
    bs.writeU8(p.AspectRatio);
    return bs;
  },
};

export interface PlayerBulletSync {
  PlayerID: number;
  HitType: number;
  HitID: number;
  Origin: Vector3;
  HitPos: Vector3;
  Offset: Vector3;
  WeaponID: number;
}
export const PlayerBulletSyncCodec: NetCodec<PlayerBulletSync> = {
  name: "PlayerBulletSync",
  id: PACKET.PlayerBulletSync,
  kind: PKT_KIND,
  channel: OrderingChannel.SyncPacket,
  decode(bs) {
    const HitType = bs.readU8();
    const HitID = bs.readU16();
    const Origin = bs.readVEC3();
    const HitPos = bs.readVEC3();
    const Offset = bs.readVEC3();
    const WeaponID = bs.readU8();
    if (HitType === null || HitID === null || Origin === null || HitPos === null || Offset === null || WeaponID === null) {
      return null;
    }
    return { PlayerID: 0, HitType, HitID, Origin, HitPos, Offset, WeaponID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(PACKET.PlayerBulletSync);
    bs.writeU16(p.PlayerID);
    bs.writeU8(p.HitType);
    bs.writeU16(p.HitID);
    bs.writeVec3(p.Origin);
    bs.writeVec3(p.HitPos);
    bs.writeVec3(p.Offset);
    bs.writeU8(p.WeaponID);
    return bs;
  },
};

export interface PlayerStatsSync { Money: number; DrunkLevel: number; }
export const PlayerStatsSyncCodec: NetCodec<PlayerStatsSync> = {
  name: "PlayerStatsSync",
  id: PACKET.PlayerStatsSync,
  kind: PKT_KIND,
  channel: OrderingChannel.SyncPacket,
  decode(bs) {
    const Money = bs.readI32();
    const DrunkLevel = bs.readI32();
    if (Money === null || DrunkLevel === null) return null;
    return { Money, DrunkLevel };
  },
  encode(p, bs = new BitStream()) {
    bs.writeI32(p.Money);
    bs.writeI32(p.DrunkLevel);
    return bs;
  },
};

export interface PlayerWeaponsUpdate {
  TargetPlayer: number;
  TargetActor: number;
  WeaponData: WeaponSlotEntry[];
}
export const PlayerWeaponsUpdateCodec: NetCodec<PlayerWeaponsUpdate> = {
  name: "PlayerWeaponsUpdate",
  id: PACKET.PlayerWeaponsUpdate,
  kind: PKT_KIND,
  channel: OrderingChannel.SyncPacket,
  decode(bs) {
    const TargetPlayer = bs.readU16();
    const TargetActor = bs.readU16();
    if (TargetPlayer === null || TargetActor === null) return null;
    const WeaponData: WeaponSlotEntry[] = [];
    while (WeaponData.length < MAX_WEAPON_SLOTS) {
      const slot = bs.readU8();
      if (slot === null) break;
      if (slot >= MAX_WEAPON_SLOTS) return null; // malformed
      const id = bs.readU8();
      const ammo = bs.readU16();
      if (id === null || ammo === null) return null;
      WeaponData.push({ slot, id, ammo });
    }
    return { TargetPlayer, TargetActor, WeaponData };
  },
};

export interface PlayerMarkersSyncEntry {
  id: number;
  streamMarker: boolean;
  x: number;
  y: number;
  z: number;
}
export interface PlayerMarkersSync { Players: PlayerMarkersSyncEntry[]; }
export const PlayerMarkersSyncCodec: NetCodec<PlayerMarkersSync> = {
  name: "PlayerMarkersSync",
  id: PACKET.PlayerMarkersSync,
  kind: PKT_KIND,
  channel: OrderingChannel.SyncPacket,
  decode(bs) {
    const count = bs.readU32();
    if (count === null) return null;
    const Players: PlayerMarkersSyncEntry[] = [];
    for (let i = 0; i < count; i++) {
      const id = bs.readU16();
      const streamMarker = bs.readBit();
      if (id === null || streamMarker === null) return null;
      const e: PlayerMarkersSyncEntry = { id, streamMarker, x: 0, y: 0, z: 0 };
      if (streamMarker) {
        const x = bs.readI16();
        const y = bs.readI16();
        const z = bs.readI16();
        if (x === null || y === null || z === null) return null;
        e.x = x;
        e.y = y;
        e.z = z;
      }
      Players.push(e);
    }
    return { Players };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(PACKET.PlayerMarkersSync);
    bs.writeU32(p.Players.length);
    for (const e of p.Players) {
      bs.writeU16(e.id);
      bs.writeBit(e.streamMarker);
      if (e.streamMarker) {
        bs.writeI16(Math.trunc(e.x));
        bs.writeI16(Math.trunc(e.y));
        bs.writeI16(Math.trunc(e.z));
      }
    }
    return bs;
  },
};

export interface PlayerSpectatorSync {
  LeftRight: number;
  UpDown: number;
  Keys: number;
  Position: Vector3;
}
export const PlayerSpectatorSyncCodec: NetCodec<PlayerSpectatorSync> = {
  name: "PlayerSpectatorSync",
  id: PACKET.PlayerSpectatorSync,
  kind: PKT_KIND,
  channel: OrderingChannel.SyncPacket,
  decode(bs) {
    const LeftRight = bs.readU16();
    const UpDown = bs.readU16();
    const Keys = bs.readU16();
    const Position = bs.readPosVEC3();
    if (LeftRight === null || UpDown === null || Keys === null || Position === null) return null;
    return { LeftRight, UpDown, Keys, Position };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(PACKET.PlayerSpectatorSync);
    bs.writeBit(p.LeftRight > 0);
    if (p.LeftRight) bs.writeU16(p.LeftRight);
    bs.writeBit(p.UpDown > 0);
    if (p.UpDown) bs.writeU16(p.UpDown);
    bs.writeU16(p.Keys);
    bs.writeVec3(p.Position);
    return bs;
  },
};

/** Registry of every core codec (used by index.ts). */
export const coreCodecs: NetCodec<never>[] = [
  InvalidCodec,
  PlayerConnectCodec,
  NPCConnectCodec,
  PlayerJoinCodec,
  PlayerQuitCodec,
  PlayerInitCodec,
  GivePlayerWeaponCodec,
  ResetPlayerWeaponsCodec,
  SetPlayerArmedWeaponCodec,
  SetPlayerChatBubbleCodec,
  PlayerStreamInCodec,
  PlayerStreamOutCodec,
  SetPlayerNameCodec,
  SendClientMessageCodec,
  PlayerRequestChatMessageCodec,
  PlayerChatMessageCodec,
  PlayerRequestCommandMessageCodec,
  PlayerCommandMessageCodec,
  SendDeathMessageCodec,
  SendGameTimeUpdateCodec,
  SetPlayerWeatherCodec,
  SetWorldBoundsCodec,
  SetPlayerColorCodec,
  SetPlayerPositionCodec,
  SetPlayerCameraPositionCodec,
  SetPlayerCameraLookAtCodec,
  SetPlayerCameraBehindPlayerCodec,
  InterpolateCameraCodec,
  AttachCameraToObjectCodec,
  SetPlayerPositionFindZCodec,
  SetPlayerFacingAngleCodec,
  SetPlayerTeamCodec,
  SetPlayerFightingStyleCodec,
  SetPlayerSkillLevelCodec,
  SetPlayerSkinCodec,
  SetPlayerHealthCodec,
  SetPlayerArmourCodec,
  SetPlayerSpecialActionCodec,
  SetPlayerVelocityCodec,
  ApplyPlayerAnimationCodec,
  ClearPlayerTasksCodec,
  TogglePlayerControllableCodec,
  TogglePlayerSpectatingCodec,
  PlayerPlaySoundCodec,
  GivePlayerMoneyCodec,
  ResetPlayerMoneyCodec,
  SetPlayerTimeCodec,
  TogglePlayerClockCodec,
  OnPlayerDeathCodec,
  OnPlayerCameraTargetCodec,
  PlayerDeathCodec,
  SetPlayerShopNameCodec,
  SetPlayerDrunkLevelCodec,
  PlayAudioStreamForPlayerCodec,
  PlayCrimeReportCodec,
  StopAudioStreamForPlayerCodec,
  SetPlayerAmmoCodec,
  SendPlayerScoresAndPingsCodec,
  OnPlayerRequestScoresAndPingsCodec,
  RemoveBuildingForPlayerCodec,
  CreateExplosionCodec,
  SetPlayerInteriorCodec,
  SetPlayerWantedLevelCodec,
  ToggleWidescreenCodec,
  OnPlayerGiveTakeDamageCodec,
  OnPlayerInteriorChangeCodec,
  SetPlayerCameraTargetingCodec,
  SCMEventCodec,
  SendGameTextCodec,
  SetPlayerGravityCodec,
  SetPlayerMapIconCodec,
  RemovePlayerMapIconCodec,
  ShowPlayerNameTagForPlayerCodec,
  EnableStuntBonusForPlayerCodec,
  OnPlayerClickMapCodec,
  OnPlayerClickPlayerCodec,
  DisableRemoteVehicleCollisionsCodec,
  PlayerSpawnCodec,
  ForcePlayerClassSelectionCodec,
  PlayerSpectatePlayerCodec,
  PlayerSpectateVehicleCodec,
  SetPlayerWorldTimeCodec,
  ClientCheckCodec,
  PlayerCloseCodec,
  SetPlayerVirtualWorldCodec,
  PlayerFootSyncCodec,
  PlayerAimSyncCodec,
  PlayerBulletSyncCodec,
  PlayerStatsSyncCodec,
  PlayerWeaponsUpdateCodec,
  PlayerMarkersSyncCodec,
  PlayerSpectatorSyncCodec,
] as unknown as NetCodec<never>[];

function latin1BytesOf(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}
