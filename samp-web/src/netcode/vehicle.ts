/**
 * Port of Shared/NetCode/vehicle.hpp (open.mp).
 */
import { BitStream } from "./bitstream.js";
import type { Quat, Vector2, Vector3, Vector4 } from "./bitstream.js";
import type { NetCodec, VehicleParams } from "./common.js";
import { NetworkPacketType, OrderingChannel, PACKET, RPC } from "./ids.js";

const RPC_KIND = NetworkPacketType.RPC;
const PKT_KIND = NetworkPacketType.Packet;

// ---------------------------------------------------------------------------
// RPCs
// ---------------------------------------------------------------------------

export interface PutPlayerInVehicle { VehicleID: number; SeatID: number; }
export const PutPlayerInVehicleCodec: NetCodec<PutPlayerInVehicle> = {
  name: "PutPlayerInVehicle",
  id: RPC.PutPlayerInVehicle,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VehicleID = bs.readU16();
    const SeatID = bs.readU8();
    if (VehicleID === null || SeatID === null) return null;
    return { VehicleID, SeatID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.VehicleID);
    bs.writeU8(p.SeatID);
    return bs;
  },
};

export interface SetVehicleHealth { VehicleID: number; health: number; }
export const SetVehicleHealthCodec: NetCodec<SetVehicleHealth> = {
  name: "SetVehicleHealth",
  id: RPC.SetVehicleHealth,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VehicleID = bs.readU16();
    const health = bs.readFLOAT();
    if (VehicleID === null || health === null) return null;
    return { VehicleID, health };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.VehicleID);
    bs.writeF32(p.health);
    return bs;
  },
};

export interface LinkVehicleToInterior { VehicleID: number; InteriorID: number; }
export const LinkVehicleToInteriorCodec: NetCodec<LinkVehicleToInterior> = {
  name: "LinkVehicleToInterior",
  id: RPC.LinkVehicleToInterior,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VehicleID = bs.readU16();
    const InteriorID = bs.readU8();
    if (VehicleID === null || InteriorID === null) return null;
    return { VehicleID, InteriorID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.VehicleID);
    bs.writeU8(p.InteriorID);
    return bs;
  },
};

export interface SetVehicleZAngle { VehicleID: number; angle: number; }
export const SetVehicleZAngleCodec: NetCodec<SetVehicleZAngle> = {
  name: "SetVehicleZAngle",
  id: RPC.SetVehicleZAngle,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VehicleID = bs.readU16();
    const angle = bs.readFLOAT();
    if (VehicleID === null || angle === null) return null;
    return { VehicleID, angle };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.VehicleID);
    bs.writeF32(p.angle);
    return bs;
  },
};

export interface RemovePlayerFromVehicle {}
export const RemovePlayerFromVehicleCodec: NetCodec<RemovePlayerFromVehicle> = {
  name: "RemovePlayerFromVehicle",
  id: RPC.RemovePlayerFromVehicle,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode() {
    return {};
  },
  encode(_p, bs = new BitStream()) {
    return bs;
  },
};

export interface StreamInVehicle {
  VehicleID: number;
  ModelID: number;
  Position: Vector3;
  Angle: number;
  Colour1: number;
  Colour2: number;
  Interior: number;
  Paintjob: number;
  Health: number;
  DoorDamage: number;
  PanelDamage: number;
  LightDamage: number;
  TyreDamage: number;
  Siren: number;
  Mods: number[]; // MAX_VEHICLE_COMPONENT_SLOT_IN_RPC (14) entries
  BodyColour1: number;
  BodyColour2: number;
}
export const StreamInVehicleCodec: NetCodec<StreamInVehicle> = {
  name: "StreamInVehicle",
  id: RPC.StreamInVehicle,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VehicleID = bs.readU16();
    const ModelID = bs.readU32();
    const Position = bs.readVEC3();
    const Angle = bs.readFLOAT();
    const Colour1 = bs.readU8();
    const Colour2 = bs.readU8();
    const Health = bs.readFLOAT();
    const Interior = bs.readU8();
    const DoorDamage = bs.readU32();
    const PanelDamage = bs.readU32();
    const LightDamage = bs.readU8();
    const TyreDamage = bs.readU8();
    const Siren = bs.readU8();
    if (VehicleID === null || ModelID === null || Position === null || Angle === null || Colour1 === null ||
      Colour2 === null || Health === null || Interior === null || DoorDamage === null || PanelDamage === null ||
      LightDamage === null || TyreDamage === null || Siren === null) {
      return null;
    }
    const Mods: number[] = [];
    for (let i = 0; i < 14; i++) {
      const m = bs.readU8();
      if (m === null) return null;
      Mods.push(m ? m + 999 : 0); // inverse of the server's `mod - 999` packing
    }
    const Paintjob = bs.readU8();
    const BodyColour1 = bs.readU32();
    const BodyColour2 = bs.readU32();
    if (Paintjob === null || BodyColour1 === null || BodyColour2 === null) return null;
    return { VehicleID, ModelID, Position, Angle, Colour1, Colour2, Interior, Paintjob, Health, DoorDamage, PanelDamage, LightDamage, TyreDamage, Siren, Mods, BodyColour1, BodyColour2 };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.VehicleID);
    bs.writeU32(p.ModelID);
    bs.writeVec3(p.Position);
    bs.writeF32(p.Angle);
    bs.writeU8(p.Colour1);
    bs.writeU8(p.Colour2);
    bs.writeF32(p.Health);
    bs.writeU8(p.Interior);
    bs.writeU32(p.DoorDamage);
    bs.writeU32(p.PanelDamage);
    bs.writeU8(p.LightDamage);
    bs.writeU8(p.TyreDamage);
    bs.writeU8(p.Siren);
    for (const mod of p.Mods) {
      // quirk: components are sent as `mod - 999` in a byte, 0 when unset.
      bs.writeU8(mod ? (mod - 999) & 0xff : 0);
    }
    bs.writeU8(p.Paintjob);
    bs.writeU32(p.BodyColour1);
    bs.writeU32(p.BodyColour2);
    return bs;
  },
};

export interface StreamOutVehicle { VehicleID: number; }
export const StreamOutVehicleCodec: NetCodec<StreamOutVehicle> = {
  name: "StreamOutVehicle",
  id: RPC.StreamOutVehicle,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VehicleID = bs.readU16();
    return VehicleID === null ? null : { VehicleID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.VehicleID);
    return bs;
  },
};

export interface OnPlayerEnterVehicle { VehicleID: number; Passenger: number; }
export const OnPlayerEnterVehicleCodec: NetCodec<OnPlayerEnterVehicle> = {
  name: "OnPlayerEnterVehicle",
  id: RPC.OnPlayerEnterVehicle,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VehicleID = bs.readU16();
    const Passenger = bs.readU8();
    if (VehicleID === null || Passenger === null) return null;
    return { VehicleID, Passenger };
  },
};

export interface EnterVehicle { PlayerID: number; VehicleID: number; Passenger: number; }
export const EnterVehicleCodec: NetCodec<EnterVehicle> = {
  name: "EnterVehicle",
  id: RPC.EnterVehicle,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const VehicleID = bs.readU16();
    const Passenger = bs.readU8();
    if (PlayerID === null || VehicleID === null || Passenger === null) return null;
    return { PlayerID, VehicleID, Passenger };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeU16(p.VehicleID);
    bs.writeU8(p.Passenger);
    return bs;
  },
};

export interface OnPlayerExitVehicle { VehicleID: number; }
export const OnPlayerExitVehicleCodec: NetCodec<OnPlayerExitVehicle> = {
  name: "OnPlayerExitVehicle",
  id: RPC.OnPlayerExitVehicle,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VehicleID = bs.readU16();
    return VehicleID === null ? null : { VehicleID };
  },
};

export interface ExitVehicle { PlayerID: number; VehicleID: number; }
export const ExitVehicleCodec: NetCodec<ExitVehicle> = {
  name: "ExitVehicle",
  id: RPC.ExitVehicle,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const VehicleID = bs.readU16();
    if (PlayerID === null || VehicleID === null) return null;
    return { PlayerID, VehicleID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeU16(p.VehicleID);
    return bs;
  },
};

export interface SetVehiclePlate { VehicleID: number; plate: string; }
export const SetVehiclePlateCodec: NetCodec<SetVehiclePlate> = {
  name: "SetVehiclePlate",
  id: RPC.SetVehiclePlate,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VehicleID = bs.readU16();
    const plate = bs.readDynStr8();
    if (VehicleID === null || plate === null) return null;
    return { VehicleID, plate };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.VehicleID);
    bs.writeDynStr8(p.plate);
    return bs;
  },
};

export interface SetVehiclePosition { VehicleID: number; position: Vector3; }
export const SetVehiclePositionCodec: NetCodec<SetVehiclePosition> = {
  name: "SetVehiclePosition",
  id: RPC.SetVehiclePosition,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VehicleID = bs.readU16();
    const position = bs.readVEC3();
    if (VehicleID === null || position === null) return null;
    return { VehicleID, position };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.VehicleID);
    bs.writeVec3(p.position);
    return bs;
  },
};

export interface SetVehicleDamageStatus {
  VehicleID: number;
  DoorStatus: number;
  PanelStatus: number;
  LightStatus: number;
  TyreStatus: number;
}
export const SetVehicleDamageStatusCodec: NetCodec<SetVehicleDamageStatus> = {
  name: "SetVehicleDamageStatus",
  id: RPC.SetVehicleDamageStatus,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VehicleID = bs.readU16();
    const PanelStatus = bs.readU32();
    const DoorStatus = bs.readU32();
    const LightStatus = bs.readU8();
    const TyreStatus = bs.readU8();
    if (VehicleID === null || PanelStatus === null || DoorStatus === null || LightStatus === null || TyreStatus === null) {
      return null;
    }
    return { VehicleID, DoorStatus, PanelStatus, LightStatus, TyreStatus };
  },
  encode(p, bs = new BitStream()) {
    // NOTE the order: Panel BEFORE Door (matches the header on both sides).
    bs.writeU16(p.VehicleID);
    bs.writeU32(p.PanelStatus);
    bs.writeU32(p.DoorStatus);
    bs.writeU8(p.LightStatus);
    bs.writeU8(p.TyreStatus);
    return bs;
  },
};

export interface RemoveVehicleComponent { VehicleID: number; Component: number; }
export const RemoveVehicleComponentCodec: NetCodec<RemoveVehicleComponent> = {
  name: "RemoveVehicleComponent",
  id: RPC.RemoveVehicleComponent,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VehicleID = bs.readU16();
    const Component = bs.readU16();
    if (VehicleID === null || Component === null) return null;
    return { VehicleID, Component };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.VehicleID);
    bs.writeU16(p.Component);
    return bs;
  },
};

export interface VehicleDeath { VehicleID: number; }
export const VehicleDeathCodec: NetCodec<VehicleDeath> = {
  name: "VehicleDeath",
  id: RPC.VehicleDeath,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VehicleID = bs.readU16();
    return VehicleID === null ? null : { VehicleID };
  },
};

export interface AttachTrailer { VehicleID: number; TrailerID: number; }
export const AttachTrailerCodec: NetCodec<AttachTrailer> = {
  name: "AttachTrailer",
  id: RPC.AttachTrailer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const TrailerID = bs.readU16();
    const VehicleID = bs.readU16();
    if (TrailerID === null || VehicleID === null) return null;
    return { VehicleID, TrailerID };
  },
  encode(p, bs = new BitStream()) {
    // quirk: TrailerID is written FIRST.
    bs.writeU16(p.TrailerID);
    bs.writeU16(p.VehicleID);
    return bs;
  },
};

export interface DetachTrailer { VehicleID: number; }
export const DetachTrailerCodec: NetCodec<DetachTrailer> = {
  name: "DetachTrailer",
  id: RPC.DetachTrailer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VehicleID = bs.readU16();
    return VehicleID === null ? null : { VehicleID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.VehicleID);
    return bs;
  },
};

export interface SetVehicleVelocity { Type: number; Velocity: Vector3; }
export const SetVehicleVelocityCodec: NetCodec<SetVehicleVelocity> = {
  name: "SetVehicleVelocity",
  id: RPC.SetVehicleVelocity,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Type = bs.readU8();
    const Velocity = bs.readVEC3();
    if (Type === null || Velocity === null) return null;
    return { Type, Velocity };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(p.Type);
    bs.writeVec3(p.Velocity);
    return bs;
  },
};

export interface SetVehicleParams { VehicleID: number; params: VehicleParams; }
export const SetVehicleParamsCodec: NetCodec<SetVehicleParams> = {
  name: "SetVehicleParams",
  id: RPC.SetVehicleParams,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const VehicleID = bs.readU16();
    if (VehicleID === null) return null;
    const keys: (keyof VehicleParams)[] = [
      "engine", "lights", "alarm", "doors", "bonnet", "boot", "objective", "siren",
      "doorDriver", "doorPassenger", "doorBackLeft", "doorBackRight",
      "windowDriver", "windowPassenger", "windowBackLeft", "windowBackRight",
    ];
    const params = {} as VehicleParams;
    for (const k of keys) {
      const v = bs.readI8();
      if (v === null) return null;
      params[k] = v;
    }
    return { VehicleID, params };
  },
  encode(p, bs = new BitStream()) {
    const q = p.params;
    bs.writeU16(p.VehicleID);
    bs.writeI8(q.engine);
    bs.writeI8(q.lights);
    bs.writeI8(q.alarm);
    bs.writeI8(q.doors);
    bs.writeI8(q.bonnet);
    bs.writeI8(q.boot);
    bs.writeI8(q.objective);
    bs.writeI8(q.siren);
    bs.writeI8(q.doorDriver);
    bs.writeI8(q.doorPassenger);
    bs.writeI8(q.doorBackLeft);
    bs.writeI8(q.doorBackRight);
    bs.writeI8(q.windowDriver);
    bs.writeI8(q.windowPassenger);
    bs.writeI8(q.windowBackLeft);
    bs.writeI8(q.windowBackRight);
    return bs;
  },
};

// ---------------------------------------------------------------------------
// Packets
// ---------------------------------------------------------------------------

export interface PlayerVehicleSync {
  PlayerID: number;
  VehicleID: number;
  LeftRight: number;
  UpDown: number;
  Keys: number;
  Rotation: Quat;
  Position: Vector3;
  Velocity: Vector3;
  Health: number;
  PlayerHealthArmour: Vector2;
  /** Union: low 6 bits weapon id, high 2 bits additional key. */
  AdditionalKeyWeapon: number;
  Siren: number;
  LandingGear: number;
  TrailerID: number;
  HasTrailer: boolean;
  HydraThrustAngle: number;
}
export const PlayerVehicleSyncCodec: NetCodec<PlayerVehicleSync> = {
  name: "PlayerVehicleSync",
  id: PACKET.PlayerVehicleSync,
  kind: PKT_KIND,
  channel: OrderingChannel.SyncPacket,
  /** Client -> server form. */
  decode(bs) {
    const VehicleID = bs.readU16();
    const LeftRight = bs.readU16();
    const UpDown = bs.readU16();
    const Keys = bs.readU16();
    const Rotation = bs.readGTAQuat();
    const Position = bs.readPosVEC3();
    const Velocity = bs.readVelVEC3();
    const Health = bs.readFLOAT(); // NOTE: float from client, u16 to client
    const PlayerHealthArmour = bs.readCompressedPercentPair();
    const AdditionalKeyWeapon = bs.readU8();
    const Siren = bs.readU8();
    const LandingGear = bs.readU8();
    const TrailerID = bs.readU16();
    const HydraThrustAngle = bs.readU32();
    if (VehicleID === null || LeftRight === null || UpDown === null || Keys === null || Rotation === null ||
      Position === null || Velocity === null || Health === null || PlayerHealthArmour === null ||
      AdditionalKeyWeapon === null || Siren === null || LandingGear === null || TrailerID === null ||
      HydraThrustAngle === null) {
      return null;
    }
    return {
      PlayerID: 0,
      VehicleID,
      LeftRight,
      UpDown,
      Keys,
      Rotation,
      Position,
      Velocity,
      Health,
      PlayerHealthArmour,
      AdditionalKeyWeapon,
      Siren,
      LandingGear,
      TrailerID,
      HasTrailer: TrailerID !== 0 && TrailerID !== 0xffff,
      HydraThrustAngle,
    };
  },
  /** Server -> client form. */
  encode(p, bs = new BitStream()) {
    bs.writeU8(PACKET.PlayerVehicleSync);
    bs.writeU16(p.PlayerID);
    bs.writeU16(p.VehicleID);
    bs.writeU16(p.LeftRight);
    bs.writeU16(p.UpDown);
    bs.writeU16(p.Keys);
    bs.writeGTAQuat(p.Rotation);
    bs.writeVec3(p.Position);
    bs.writeCompressedVec3(p.Velocity);
    bs.writeU16(Math.trunc(p.Health) & 0xffff);
    bs.writeCompressedPercentPair(p.PlayerHealthArmour);
    bs.writeU8(p.AdditionalKeyWeapon);
    bs.writeBit(p.Siren !== 0);
    bs.writeBit(p.LandingGear !== 0);
    bs.writeBit(p.HydraThrustAngle > 0);
    if (p.HydraThrustAngle) bs.writeU32(p.HydraThrustAngle);
    bs.writeBit(p.HasTrailer);
    if (p.HasTrailer) bs.writeU16(p.TrailerID);
    return bs;
  },
};

export interface PlayerPassengerSync {
  PlayerID: number;
  VehicleID: number;
  /** Union: seatID/driveBy/cuffed (low byte) + weaponID/additionalKey (high byte). */
  DriveBySeatAdditionalKeyWeapon: number;
  HealthArmour: Vector2;
  LeftRight: number;
  UpDown: number;
  Keys: number;
  Position: Vector3;
}
export const PlayerPassengerSyncCodec: NetCodec<PlayerPassengerSync> = {
  name: "PlayerPassengerSync",
  id: PACKET.PlayerPassengerSync,
  kind: PKT_KIND,
  channel: OrderingChannel.SyncPacket,
  /** Client -> server form. */
  decode(bs) {
    const VehicleID = bs.readU16();
    const DriveBySeatAdditionalKeyWeapon = bs.readU16();
    const HealthArmour = bs.readCompressedPercentPair();
    const LeftRight = bs.readU16();
    const UpDown = bs.readU16();
    const Keys = bs.readU16();
    const Position = bs.readPosVEC3();
    if (VehicleID === null || DriveBySeatAdditionalKeyWeapon === null || HealthArmour === null ||
      LeftRight === null || UpDown === null || Keys === null || Position === null) {
      return null;
    }
    return { PlayerID: 0, VehicleID, DriveBySeatAdditionalKeyWeapon, HealthArmour, LeftRight, UpDown, Keys, Position };
  },
  /** Server -> client form. */
  encode(p, bs = new BitStream()) {
    bs.writeU8(PACKET.PlayerPassengerSync);
    bs.writeU16(p.PlayerID);
    bs.writeU16(p.VehicleID);
    bs.writeU16(p.DriveBySeatAdditionalKeyWeapon);
    // quirk: passenger sync writes health/armour as TWO full bytes (not the
    // nibble pair used by the other sync packets).
    bs.writeU8(Math.trunc(p.HealthArmour.x));
    bs.writeU8(Math.trunc(p.HealthArmour.y));
    bs.writeU16(p.LeftRight);
    bs.writeU16(p.UpDown);
    bs.writeU16(p.Keys);
    bs.writeVec3(p.Position);
    return bs;
  },
};

export interface PlayerUnoccupiedSync {
  VehicleID: number;
  PlayerID: number;
  SeatID: number;
  Roll: Vector3;
  Rotation: Vector3;
  Position: Vector3;
  Velocity: Vector3;
  AngularVelocity: Vector3;
  Health: number;
}
export const PlayerUnoccupiedSyncCodec: NetCodec<PlayerUnoccupiedSync> = {
  name: "PlayerUnoccupiedSync",
  id: PACKET.PlayerUnoccupiedSync,
  kind: PKT_KIND,
  channel: OrderingChannel.SyncPacket,
  decode(bs) {
    const VehicleID = bs.readU16();
    const SeatID = bs.readU8();
    const Roll = bs.readVEC3();
    const Rotation = bs.readVEC3();
    const Position = bs.readPosVEC3();
    const Velocity = bs.readVelVEC3();
    const AngularVelocity = bs.readVEC3();
    const Health = bs.readFLOAT();
    if (VehicleID === null || SeatID === null || Roll === null || Rotation === null || Position === null ||
      Velocity === null || AngularVelocity === null || Health === null) {
      return null;
    }
    return { VehicleID, PlayerID: 0, SeatID, Roll, Rotation, Position, Velocity, AngularVelocity, Health };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(PACKET.PlayerUnoccupiedSync);
    bs.writeU16(p.PlayerID);
    bs.writeU16(p.VehicleID);
    bs.writeU8(p.SeatID);
    bs.writeVec3(p.Roll);
    bs.writeVec3(p.Rotation);
    bs.writeVec3(p.Position);
    bs.writeVec3(p.Velocity);
    bs.writeVec3(p.AngularVelocity);
    bs.writeF32(p.Health);
    return bs;
  },
};

export interface PlayerTrailerSync {
  VehicleID: number;
  PlayerID: number;
  Position: Vector3;
  Quat: Vector4;
  Velocity: Vector3;
  TurnVelocity: Vector3;
}
export const PlayerTrailerSyncCodec: NetCodec<PlayerTrailerSync> = {
  name: "PlayerTrailerSync",
  id: PACKET.PlayerTrailerSync,
  kind: PKT_KIND,
  channel: OrderingChannel.SyncPacket,
  decode(bs) {
    const VehicleID = bs.readU16();
    const Position = bs.readPosVEC3();
    const Quat = bs.readGTAQuat(); // raw (w, x, y, z): vehicle.cpp glm::quat(Quat[0..3]) is the w-first ctor
    const Velocity = bs.readVelVEC3();
    const TurnVelocity = bs.readVEC3();
    if (VehicleID === null || Position === null || Quat === null || Velocity === null || TurnVelocity === null) {
      return null;
    }
    return { VehicleID, PlayerID: 0, Position, Quat, Velocity, TurnVelocity };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(PACKET.PlayerTrailerSync);
    bs.writeU16(p.PlayerID);
    bs.writeU16(p.VehicleID);
    bs.writeVec3(p.Position);
    bs.writeRawQuat(p.Quat); // relay echoes the raw (w, x, y, z) slots
    bs.writeVec3(p.Velocity);
    bs.writeVec3(p.TurnVelocity);
    return bs;
  },
};

export const vehicleCodecs: NetCodec<never>[] = [
  PutPlayerInVehicleCodec,
  SetVehicleHealthCodec,
  LinkVehicleToInteriorCodec,
  SetVehicleZAngleCodec,
  RemovePlayerFromVehicleCodec,
  StreamInVehicleCodec,
  StreamOutVehicleCodec,
  OnPlayerEnterVehicleCodec,
  EnterVehicleCodec,
  OnPlayerExitVehicleCodec,
  ExitVehicleCodec,
  SetVehiclePlateCodec,
  SetVehiclePositionCodec,
  SetVehicleDamageStatusCodec,
  RemoveVehicleComponentCodec,
  VehicleDeathCodec,
  AttachTrailerCodec,
  DetachTrailerCodec,
  SetVehicleVelocityCodec,
  SetVehicleParamsCodec,
  PlayerVehicleSyncCodec,
  PlayerPassengerSyncCodec,
  PlayerUnoccupiedSyncCodec,
  PlayerTrailerSyncCodec,
] as unknown as NetCodec<never>[];
