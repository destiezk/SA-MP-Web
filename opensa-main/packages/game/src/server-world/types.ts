/**
 * The server-world event contract: the exact payloads SA-MP servers put on the
 * wire for script-created world objects (RPC 44 CreateObject and friends) and
 * pickups (RPC 95/63/131), in GTA Z-up protocol space. Field names mirror the
 * frozen samp-web codecs (`../samp-web/src/netcode/object.ts`, `pickup.ts`)
 * one-to-one, so the future session wiring relays decoded RPCs straight into
 * {@link ServerObjectsSystem} / {@link PickupsSystem} without remapping.
 */

/** `samp-web` `ObjectAttachmentType` (SDK objects.hpp). */
export enum ObjectAttachmentType {
  None = 0,
  Vehicle = 1,
  Object = 2,
  Player = 3,
}

/** `samp-web` `ObjectMaterialType`. */
export enum ObjectMaterialType {
  None = 0,
  Default = 1,
  Text = 2,
}

/** `samp-web` `Colour` (straight RGBA bytes; wire order differs per RPC). */
export interface GtaColour {
  a: number;
  b: number;
  g: number;
  r: number;
}

/** GTA Z-up vector as it arrives on the wire (`samp-web` `Vector3`). */
export interface GtaVector3 {
  x: number;
  y: number;
  z: number;
}

/**
 * RPC 44 CreateObject. `Position`/`Rotation` are GTA Z-up (Rotation in GTA
 * Euler degrees). Attachments resolve in native GTA world space. `DrawDistance` is not yet
 * enforced; `CameraCollision` controls follow-camera obstruction independently of character collision.
 */
export interface ServerObject {
  AttachmentData: ServerObjectAttachmentData;
  CameraCollision: boolean;
  DrawDistance: number;
  isDL: boolean;
  /** MAX_OBJECT_MATERIAL_SLOTS (16), sparse slot indices; entries with used=false skipped. */
  Materials: ServerObjectMaterialData[];
  MaterialsCount: number;
  ModelID: number;
  ObjectID: number;
  Position: GtaVector3;
  Rotation: GtaVector3;
}

/** `samp-web` `ObjectAttachmentData` (SDK objects.hpp) — what an object is stuck to. */
export interface ServerObjectAttachmentData {
  id: number;
  offset: GtaVector3;
  rotation: GtaVector3;
  syncRotation: boolean;
  type: ObjectAttachmentType;
}

/** RPC 75 AttachObjectToPlayer — player root attachment, separate from RPC 113 bone slots. */
export interface ServerObjectAttachToPlayer {
  ObjectID: number;
  Offset: GtaVector3;
  PlayerID: number;
  Rotation: GtaVector3;
}

/** RPC 47 DestroyObject. */
export interface ServerObjectDestroy {
  ObjectID: number;
}

/** `samp-web` `ObjectMaterialData` — one material-texture/text slot (16 max). */
export interface ServerObjectMaterialData {
  alignment: number;
  backgroundColour: GtaColour;
  bold: boolean;
  fontColour: GtaColour;
  /** Default: texture name; Text: font name. */
  fontOrTexture: string;
  fontSize: number;
  /** Default: material colour; Text: font colour. */
  materialColour: GtaColour;
  materialSize: number;
  /** Default: model id; Text: materialSize. */
  model: number;
  /** Default: TXD name; Text: the text. */
  textOrTXD: string;
  type: ObjectMaterialType;
  used: boolean;
}

/** RPC 99 MoveObject. `Speed` is the wire value (GTA units per second). */
export interface ServerObjectMove {
  CurrentPosition: GtaVector3;
  ObjectID: number;
  Speed: number;
  TargetPos: GtaVector3;
  TargetRot: GtaVector3;
}

/** RPC 45 SetObjectPosition. */
export interface ServerObjectSetPosition {
  ObjectID: number;
  Position: GtaVector3;
}

/** RPC 46 SetObjectRotation (GTA Euler degrees). */
export interface ServerObjectSetRotation {
  ObjectID: number;
  Rotation: GtaVector3;
}

/** RPC 122 StopObject. */
export interface ServerObjectStop {
  ObjectID: number;
}

/** Object lifecycle updates after creation — the RPC 45/46/47/99/122 payloads verbatim. */
export type ServerObjectUpdate =
  | ServerObjectDestroy
  | ServerObjectMove
  | ServerObjectSetPosition
  | ServerObjectSetRotation
  | ServerObjectStop;

/** RPC 95 PlayerCreatePickup. `Position` is GTA Z-up; `Model`/`Type` pick the pickup. */
export interface ServerPickup {
  Model: number;
  PickupID: number;
  Position: GtaVector3;
  Type: number;
}

/** RPC 63 PlayerDestroyPickup. */
export interface ServerPickupDestroy {
  PickupID: number;
}

/** RPC 131 OnPlayerPickUpPickup (the local player walked into it). */
export interface ServerPickupPickUp {
  PickupID: number;
}

/** Pickup lifecycle updates after spawn — the RPC 63/131 payloads verbatim. */
export type ServerPickupUpdate = ServerPickupDestroy | ServerPickupPickUp;
