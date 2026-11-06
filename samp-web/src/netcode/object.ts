/**
 * Port of Shared/NetCode/object.hpp (open.mp).
 */
import { BitStream, colourFromABGR, colourFromARGB, colourToABGR, colourToARGB } from "./bitstream.js";
import type { ObjectAttachmentData, ObjectAttachmentSlotData, ObjectMaterialData, NetCodec } from "./common.js";
import { ObjectAttachmentType, ObjectMaterialType } from "./common.js";
import type { Vector3 } from "./bitstream.js";
import { INVALID_OBJECT_ID, INVALID_VEHICLE_ID, MAX_OBJECT_MATERIAL_SLOTS, NetworkPacketType, OrderingChannel, QUESTION_MARK_MODEL_ID, RPC } from "./ids.js";

const RPC_KIND = NetworkPacketType.RPC;

/** Encode ObjectMaterialData body (after type+slot are written by the caller). */
function writeMaterialBody(bs: BitStream, data: ObjectMaterialData): void {
  if (data.type === ObjectMaterialType.Default) {
    bs.writeU16(data.model);
    bs.writeDynStr8(data.textOrTXD);
    bs.writeDynStr8(data.fontOrTexture);
    bs.writeU32(colourToABGR(data.materialColour));
  } else if (data.type === ObjectMaterialType.Text) {
    bs.writeU8(data.materialSize);
    bs.writeDynStr8(data.fontOrTexture);
    bs.writeU8(data.fontSize);
    bs.writeU8(data.bold ? 1 : 0);
    bs.writeU32(colourToARGB(data.fontColour));
    bs.writeU32(colourToARGB(data.backgroundColour));
    bs.writeU8(data.alignment);
    bs.writeCompressedStr(data.textOrTXD);
  }
}

function readMaterialBody(bs: BitStream, type: ObjectMaterialType): ObjectMaterialData | null {
  const base: ObjectMaterialData = {
    used: true,
    type,
    model: 0,
    materialSize: 0,
    fontSize: 0,
    alignment: 0,
    bold: false,
    materialColour: { r: 0, g: 0, b: 0, a: 0 },
    fontColour: { r: 0, g: 0, b: 0, a: 0 },
    backgroundColour: { r: 0, g: 0, b: 0, a: 0 },
    textOrTXD: "",
    fontOrTexture: "",
  };
  if (type === ObjectMaterialType.Default) {
    const model = bs.readU16();
    const textOrTXD = bs.readDynStr8();
    const fontOrTexture = bs.readDynStr8();
    const abgr = bs.readU32();
    if (model === null || textOrTXD === null || fontOrTexture === null || abgr === null) return null;
    return { ...base, model, textOrTXD, fontOrTexture, materialColour: colourFromABGR(abgr) };
  }
  if (type === ObjectMaterialType.Text) {
    const materialSize = bs.readU8();
    const fontOrTexture = bs.readDynStr8();
    const fontSize = bs.readU8();
    const bold = bs.readU8();
    const fontARGB = bs.readU32();
    const bgARGB = bs.readU32();
    const alignment = bs.readU8();
    const textOrTXD = bs.readCompressedStr(1024);
    if (materialSize === null || fontOrTexture === null || fontSize === null || bold === null ||
      fontARGB === null || bgARGB === null || alignment === null || textOrTXD === null) {
      return null;
    }
    return {
      ...base,
      materialSize,
      fontOrTexture,
      fontSize,
      bold: bold !== 0,
      fontColour: colourFromARGB(fontARGB),
      backgroundColour: colourFromARGB(bgARGB),
      alignment,
      textOrTXD,
    };
  }
  return null;
}

export interface SetPlayerObjectMaterial {
  ObjectID: number;
  MaterialID: number;
  MaterialData: ObjectMaterialData;
}
export const SetPlayerObjectMaterialCodec: NetCodec<SetPlayerObjectMaterial> = {
  name: "SetPlayerObjectMaterial",
  id: RPC.SetPlayerObjectMaterial,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ObjectID = bs.readU16();
    const type = bs.readU8();
    const MaterialID = bs.readU8();
    if (ObjectID === null || type === null || MaterialID === null) return null;
    if (type !== ObjectMaterialType.Default && type !== ObjectMaterialType.Text) return null;
    const MaterialData = readMaterialBody(bs, type);
    if (!MaterialData) return null;
    return { ObjectID, MaterialID, MaterialData };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.ObjectID);
    bs.writeU8(p.MaterialData.type);
    bs.writeU8(p.MaterialID);
    writeMaterialBody(bs, p.MaterialData);
    return bs;
  },
};

export interface CreateObject {
  ObjectID: number;
  ModelID: number;
  Position: Vector3;
  Rotation: Vector3;
  DrawDistance: number;
  CameraCollision: boolean;
  AttachmentData: ObjectAttachmentData;
  Materials: ObjectMaterialData[]; // MAX_OBJECT_MATERIAL_SLOTS (16), entries with used=false skipped
  MaterialsCount: number;
  isDL: boolean;
}
export const CreateObjectCodec: NetCodec<CreateObject> = {
  name: "CreateObject",
  id: RPC.CreateObject,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ObjectID = bs.readU16();
    const ModelID = bs.readI32();
    const Position = bs.readVEC3();
    const Rotation = bs.readVEC3();
    const DrawDistance = bs.readFLOAT();
    const noCamCollision = bs.readU8();
    const attachVehicle = bs.readU16();
    const attachObject = bs.readU16();
    if (ObjectID === null || ModelID === null || Position === null || Rotation === null ||
      DrawDistance === null || noCamCollision === null || attachVehicle === null || attachObject === null) {
      return null;
    }
    const AttachmentData: ObjectAttachmentData = {
      type: ObjectAttachmentType.None,
      syncRotation: false,
      id: 0,
      offset: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
    };
    if (attachVehicle !== INVALID_VEHICLE_ID) {
      AttachmentData.type = ObjectAttachmentType.Vehicle;
      AttachmentData.id = attachVehicle;
    } else if (attachObject !== INVALID_OBJECT_ID) {
      AttachmentData.type = ObjectAttachmentType.Object;
      AttachmentData.id = attachObject;
    }
    if (AttachmentData.type !== ObjectAttachmentType.None) {
      const offset = bs.readVEC3();
      const rot = bs.readVEC3();
      const syncRotation = bs.readU8();
      if (offset === null || rot === null || syncRotation === null) return null;
      AttachmentData.offset = offset;
      AttachmentData.rotation = rot;
      AttachmentData.syncRotation = syncRotation !== 0;
    }
    const MaterialsCount = bs.readU8();
    if (MaterialsCount === null) return null;
    const Materials: ObjectMaterialData[] = [];
    for (let i = 0; i < MaterialsCount; i++) {
      const type = bs.readU8();
      const slot = bs.readU8();
      if (type === null || slot === null) return null;
      if (type !== ObjectMaterialType.Default && type !== ObjectMaterialType.Text) return null;
      const data = readMaterialBody(bs, type);
      if (!data) return null;
      Materials[slot] = data;
    }
    return {
      ObjectID,
      ModelID,
      Position,
      Rotation,
      DrawDistance,
      CameraCollision: noCamCollision === 0,
      AttachmentData,
      Materials,
      MaterialsCount,
      isDL: true,
    };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.ObjectID);
    if (!p.isDL) {
      bs.writeI32(p.ModelID < 0 ? QUESTION_MARK_MODEL_ID : p.ModelID);
    } else {
      bs.writeI32(p.ModelID);
    }
    bs.writeVec3(p.Position);
    bs.writeVec3(p.Rotation);
    bs.writeF32(p.DrawDistance);
    bs.writeU8(p.CameraCollision ? 0 : 1); // writes !CameraCollision
    const a = p.AttachmentData;
    bs.writeU16(a.type === ObjectAttachmentType.Vehicle ? a.id : INVALID_VEHICLE_ID);
    bs.writeU16(a.type === ObjectAttachmentType.Object ? a.id : INVALID_OBJECT_ID);
    if (a.type === ObjectAttachmentType.Vehicle || a.type === ObjectAttachmentType.Object) {
      bs.writeVec3(a.offset);
      bs.writeVec3(a.rotation);
      bs.writeU8(a.syncRotation ? 1 : 0);
    }
    bs.writeU8(p.MaterialsCount);
    for (let i = 0; i < MAX_OBJECT_MATERIAL_SLOTS; i++) {
      const data = p.Materials[i];
      if (!data || !data.used) continue;
      bs.writeU8(data.type);
      bs.writeU8(i);
      writeMaterialBody(bs, data);
    }
    return bs;
  },
};

export interface DestroyObject { ObjectID: number; }
export const DestroyObjectCodec: NetCodec<DestroyObject> = {
  name: "DestroyObject",
  id: RPC.DestroyObject,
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

export interface MoveObject {
  ObjectID: number;
  CurrentPosition: Vector3;
  TargetPos: Vector3;
  Speed: number;
  TargetRot: Vector3;
}
export const MoveObjectCodec: NetCodec<MoveObject> = {
  name: "MoveObject",
  id: RPC.MoveObject,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ObjectID = bs.readU16();
    const CurrentPosition = bs.readVEC3();
    const targetPos = bs.readVEC3();
    const speed = bs.readFLOAT();
    const targetRot = bs.readVEC3();
    if (ObjectID === null || CurrentPosition === null || targetPos === null || speed === null || targetRot === null) {
      return null;
    }
    return { ObjectID, CurrentPosition, TargetPos: targetPos, Speed: speed, TargetRot: targetRot };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.ObjectID);
    bs.writeVec3(p.CurrentPosition);
    bs.writeVec3(p.TargetPos);
    bs.writeF32(p.Speed);
    bs.writeVec3(p.TargetRot);
    return bs;
  },
};

export interface StopObject { ObjectID: number; }
export const StopObjectCodec: NetCodec<StopObject> = {
  name: "StopObject",
  id: RPC.StopObject,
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

export interface SetObjectPosition { ObjectID: number; Position: Vector3; }
export const SetObjectPositionCodec: NetCodec<SetObjectPosition> = {
  name: "SetObjectPosition",
  id: RPC.SetObjectPosition,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ObjectID = bs.readU16();
    const Position = bs.readVEC3();
    if (ObjectID === null || Position === null) return null;
    return { ObjectID, Position };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.ObjectID);
    bs.writeVec3(p.Position);
    return bs;
  },
};

export interface SetObjectRotation { ObjectID: number; Rotation: Vector3; }
export const SetObjectRotationCodec: NetCodec<SetObjectRotation> = {
  name: "SetObjectRotation",
  id: RPC.SetObjectRotation,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ObjectID = bs.readU16();
    const Rotation = bs.readVEC3();
    if (ObjectID === null || Rotation === null) return null;
    return { ObjectID, Rotation };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.ObjectID);
    bs.writeVec3(p.Rotation);
    return bs;
  },
};

export interface AttachObjectToPlayer {
  ObjectID: number;
  PlayerID: number;
  Offset: Vector3;
  Rotation: Vector3;
}
export const AttachObjectToPlayerCodec: NetCodec<AttachObjectToPlayer> = {
  name: "AttachObjectToPlayer",
  id: RPC.AttachObjectToPlayer,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const ObjectID = bs.readU16();
    const PlayerID = bs.readU16();
    const Offset = bs.readVEC3();
    const Rotation = bs.readVEC3();
    if (ObjectID === null || PlayerID === null || Offset === null || Rotation === null) return null;
    return { ObjectID, PlayerID, Offset, Rotation };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.ObjectID);
    bs.writeU16(p.PlayerID);
    bs.writeVec3(p.Offset);
    bs.writeVec3(p.Rotation);
    return bs;
  },
};

export interface SetPlayerAttachedObject {
  PlayerID: number;
  Index: number;
  Create: boolean;
  AttachmentData: ObjectAttachmentSlotData;
}
export const SetPlayerAttachedObjectCodec: NetCodec<SetPlayerAttachedObject> = {
  name: "SetPlayerAttachedObject",
  id: RPC.SetPlayerAttachedObject,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerID = bs.readU16();
    const Index = bs.readU32();
    const Create = bs.readBit();
    if (PlayerID === null || Index === null || Create === null) return null;
    const model = bs.readU32();
    const bone = bs.readU32();
    const offset = bs.readVEC3();
    const rotation = bs.readVEC3();
    const scale = bs.readVEC3();
    const c1 = bs.readU32();
    const c2 = bs.readU32();
    if (model === null || bone === null || offset === null || rotation === null || scale === null || c1 === null || c2 === null) {
      return null;
    }
    return {
      PlayerID,
      Index,
      Create,
      AttachmentData: {
        model,
        bone,
        offset,
        rotation,
        scale,
        colour1: colourFromABGR(c1),
        colour2: colourFromABGR(c2),
      },
    };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU16(p.PlayerID);
    bs.writeU32(p.Index);
    bs.writeBit(p.Create);
    if (p.Create) {
      const d = p.AttachmentData;
      bs.writeU32(d.model);
      bs.writeU32(d.bone);
      bs.writeVec3(d.offset);
      bs.writeVec3(d.rotation);
      bs.writeVec3(d.scale);
      bs.writeU32(colourToABGR(d.colour1));
      bs.writeU32(colourToABGR(d.colour2));
    }
    return bs;
  },
};

export interface PlayerBeginObjectSelect {}
export const PlayerBeginObjectSelectCodec: NetCodec<PlayerBeginObjectSelect> = {
  name: "PlayerBeginObjectSelect",
  id: RPC.PlayerBeginObjectSelect,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode() {
    return {};
  },
};

export interface OnPlayerSelectObject {
  SelectType: number;
  ObjectID: number;
  Model: number;
  Position: Vector3;
}
export const OnPlayerSelectObjectCodec: NetCodec<OnPlayerSelectObject> = {
  name: "OnPlayerSelectObject",
  id: RPC.OnPlayerSelectObject,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const SelectType = bs.readU32();
    const ObjectID = bs.readU16();
    const Model = bs.readU32();
    const Position = bs.readVEC3();
    if (SelectType === null || ObjectID === null || Model === null || Position === null) return null;
    return { SelectType, ObjectID, Model, Position };
  },
};

export interface PlayerCancelObjectEdit {}
export const PlayerCancelObjectEditCodec: NetCodec<PlayerCancelObjectEdit> = {
  name: "PlayerCancelObjectEdit",
  id: RPC.PlayerCancelObjectEdit,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode() {
    return {};
  },
};

export interface PlayerBeginObjectEdit { PlayerObject: boolean; ObjectID: number; }
export const PlayerBeginObjectEditCodec: NetCodec<PlayerBeginObjectEdit> = {
  name: "PlayerBeginObjectEdit",
  id: RPC.PlayerBeginObjectEdit,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerObject = bs.readBit();
    const ObjectID = bs.readU16();
    if (PlayerObject === null || ObjectID === null) return null;
    return { PlayerObject, ObjectID };
  },
  encode(p, bs = new BitStream()) {
    bs.writeBit(p.PlayerObject);
    bs.writeU16(p.ObjectID);
    return bs;
  },
};

export interface OnPlayerEditObject {
  PlayerObject: boolean;
  ObjectID: number;
  Response: number;
  Offset: Vector3;
  Rotation: Vector3;
}
export const OnPlayerEditObjectCodec: NetCodec<OnPlayerEditObject> = {
  name: "OnPlayerEditObject",
  id: RPC.OnPlayerEditObject,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const PlayerObject = bs.readBit();
    const ObjectID = bs.readU16();
    const Response = bs.readU32();
    const Offset = bs.readVEC3();
    const Rotation = bs.readVEC3();
    if (PlayerObject === null || ObjectID === null || Response === null || Offset === null || Rotation === null) {
      return null;
    }
    return { PlayerObject, ObjectID, Response, Offset, Rotation };
  },
};

export interface PlayerBeginAttachedObjectEdit { Index: number; }
export const PlayerBeginAttachedObjectEditCodec: NetCodec<PlayerBeginAttachedObjectEdit> = {
  name: "PlayerBeginAttachedObjectEdit",
  id: RPC.PlayerBeginAttachedObjectEdit,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Index = bs.readU32();
    return Index === null ? null : { Index };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU32(p.Index);
    return bs;
  },
};

export interface OnPlayerEditAttachedObject {
  Response: number;
  Index: number;
  AttachmentData: ObjectAttachmentSlotData;
}
export const OnPlayerEditAttachedObjectCodec: NetCodec<OnPlayerEditAttachedObject> = {
  name: "OnPlayerEditAttachedObject",
  id: RPC.OnPlayerEditAttachedObject,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const Response = bs.readU32();
    const Index = bs.readU32();
    const model = bs.readU32();
    const bone = bs.readU32();
    const offset = bs.readVEC3();
    const rotation = bs.readVEC3();
    const scale = bs.readVEC3();
    const c1 = bs.readU32();
    const c2 = bs.readU32();
    if (Response === null || Index === null || model === null || bone === null || offset === null ||
      rotation === null || scale === null || c1 === null || c2 === null) {
      return null;
    }
    // quirk: this read path parses the colours as ARGB (unlike the ABGR write
    // path of SetPlayerAttachedObject).
    return {
      Response,
      Index,
      AttachmentData: {
        model,
        bone,
        offset,
        rotation,
        scale,
        colour1: colourFromARGB(c1),
        colour2: colourFromARGB(c2),
      },
    };
  },
};

export const objectCodecs: NetCodec<never>[] = [
  SetPlayerObjectMaterialCodec,
  CreateObjectCodec,
  DestroyObjectCodec,
  MoveObjectCodec,
  StopObjectCodec,
  SetObjectPositionCodec,
  SetObjectRotationCodec,
  AttachObjectToPlayerCodec,
  SetPlayerAttachedObjectCodec,
  PlayerBeginObjectSelectCodec,
  OnPlayerSelectObjectCodec,
  PlayerCancelObjectEditCodec,
  PlayerBeginObjectEditCodec,
  OnPlayerEditObjectCodec,
  PlayerBeginAttachedObjectEditCodec,
  OnPlayerEditAttachedObjectCodec,
] as unknown as NetCodec<never>[];
