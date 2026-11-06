/**
 * Shared codec machinery + SDK data types used by the netcode modules.
 */
import type { BitStream, Colour, Quat, Vector2, Vector3, Vector4 } from "./bitstream.js";
import { colourFromARGB, colourFromRGBA } from "./bitstream.js";
import { NetworkPacketType, OrderingChannel } from "./ids.js";

/**
 * A ported NetCode struct.  `decode` mirrors the C++ `read(NetworkBitStream&)`
 * and `encode` mirrors the C++ `write(NetworkBitStream&) const` — including
 * their asymmetries (some structs only exist in one direction).
 *
 * NOTE on direction (client perspective):
 * - C++ `read`  = what a CLIENT sends to the server.
 * - C++ `write` = what a SERVER sends to a client.
 */
export interface NetCodec<T> {
  readonly name: string;
  readonly id: number;
  readonly kind: NetworkPacketType;
  readonly channel: OrderingChannel;
  /** Mirrors C++ read(); null when the struct has no read / parse failed. */
  decode?: (bs: BitStream) => T | null;
  /** Mirrors C++ write(); absent when the struct has no write. */
  encode?: (value: T, bs?: BitStream) => BitStream;
}

export type { BitStream, Colour, Quat, Vector2, Vector3, Vector4 };

/** AnimationData (SDK anim.hpp). */
export interface AnimationData {
  delta: number;
  loop: boolean;
  lockX: boolean;
  lockY: boolean;
  freeze: boolean;
  time: number;
  lib: string;
  name: string;
}

/** PlayerSurfingData (SDK player.hpp). */
export enum SurfingType {
  None = 0,
  Vehicle = 1,
  Object = 2,
  PlayerObject = 3,
}

export interface PlayerSurfingData {
  type: SurfingType;
  id: number;
  offset: Vector3;
}

/** VehicleParams (SDK vehicles.hpp). -1 = unset. */
export interface VehicleParams {
  engine: number;
  lights: number;
  alarm: number;
  doors: number;
  bonnet: number;
  boot: number;
  objective: number;
  siren: number;
  doorDriver: number;
  doorPassenger: number;
  doorBackLeft: number;
  doorBackRight: number;
  windowDriver: number;
  windowPassenger: number;
  windowBackLeft: number;
  windowBackRight: number;
}

/** ObjectMaterialData::Type. */
export enum ObjectMaterialType {
  None = 0,
  Default = 1,
  Text = 2,
}

/** ObjectMaterialData (SDK objects.hpp) — the `used` flag is local-only. */
export interface ObjectMaterialData {
  used: boolean;
  type: ObjectMaterialType;
  /** Default: model id; Text: materialSize. */
  model: number;
  materialSize: number;
  fontSize: number;
  alignment: number;
  bold: boolean;
  /** Default: material colour; Text: font colour. */
  materialColour: Colour;
  fontColour: Colour;
  backgroundColour: Colour;
  /** Default: TXD name; Text: the text. */
  textOrTXD: string;
  /** Default: texture name; Text: font name. */
  fontOrTexture: string;
}

export enum ObjectAttachmentType {
  None = 0,
  Vehicle = 1,
  Object = 2,
  Player = 3,
}

/** ObjectAttachmentData (SDK objects.hpp). */
export interface ObjectAttachmentData {
  type: ObjectAttachmentType;
  syncRotation: boolean;
  id: number;
  offset: Vector3;
  rotation: Vector3;
}

/** ObjectAttachmentSlotData (SDK objects.hpp). */
export interface ObjectAttachmentSlotData {
  model: number;
  bone: number;
  offset: Vector3;
  rotation: Vector3;
  scale: Vector3;
  colour1: Colour;
  colour2: Colour;
}

/** ObjectMoveData (SDK objects.hpp). */
export interface ObjectMoveData {
  targetPos: Vector3;
  targetRot: Vector3;
  speed: number;
}

/** Colour helpers re-exported for codec modules. */
export { colourFromARGB, colourFromRGBA };
