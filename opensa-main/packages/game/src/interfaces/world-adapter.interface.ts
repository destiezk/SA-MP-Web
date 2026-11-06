import type { AnimationClip, Bone, Matrix4, MeshStandardMaterial, Object3D, Skeleton } from 'three';

import type { CellCoord } from '../streaming/grid';
import type { VehicleDoor } from '../vehicle/vehicle-door';
import type { VehiclePart } from '../vehicle/vehicle-part';
import type { VehicleRig } from '../vehicle/vehicle-rig';
import type { ModelColliders } from './collider.interface';

export interface BikeHandling {
  desiredLean: number;
  fullAnimationLeanDegrees: number;
  leanBackwardCenterOfMass: number;
  leanBackwardForce: number;
  leanForwardCenterOfMass: number;
  leanForwardForce: number;
  maxLeanDegrees: number;
  noPlayerCenterOfMassZ: number;
  slipSteer: number;
  speedSteer: number;
  stoppieAngleDegrees: number;
  stoppieStability: number;
  wheelieAngleDegrees: number;
  wheelieStability: number;
  wheelieSteer: number;
}

export interface BoatHandling {
  aquaplaneForce: number;
  aquaplaneLimit: number;
  aquaplaneOffset: number;
  lookBehindCameraHeight: number;
  moveResistance: Vec3;
  thrustAppZ: number;
  thrustY: number;
  thrustZ: number;
  turnResistance: Vec3;
  waveAudioMultiplier: number;
}

/** Request for one streamed grid cell's HD (`lod=false`) or LOD (`lod=true`) meshes. */
export interface CellRequest {
  cx: number;
  cy: number;
  lod: boolean;
}

/** A loaded character: the renderable plus its skeleton (null if the model isn't skinned). */
export interface CharacterModel {
  /** Bones keyed by name, for the animation manager. */
  bonesByName: Map<string, Bone>;
  object: Object3D;
  skeleton: null | Skeleton;
}

export interface RegionRequest {
  center: Vec3;
  geometry: 'lods' | 'map';
  radius: number;
}

export type Vec3 = [number, number, number];

/** Raw driving feel from `handling.cfg` (the gameplay layer scales these into its model). */
export interface VehicleHandling {
  bike?: BikeHandling;
  boat?: BoatHandling;
  /** Braking deceleration. */
  brakeDecel: number;
  centerOfMass?: Vec3;
  /** Raw native handling.cfg field 28; present only with valid source mass/turn mass/COM. */
  collisionDamageMultiplier?: number;
  dragMultiplier?: number;
  /** Native `$` flying row (aircraft only). */
  flying?: FlyingHandling;
  /** Engine acceleration. */
  engineAccel: number;
  /** Mass (kg) — heavier = less agile. */
  mass: number;
  /** Top speed (GTA units). */
  maxVelocity: number;
  percentSubmerged?: number;
  /** Steering lock, degrees. */
  steeringLock: number;
  /** Native handling.cfg suspension limits (car-row columns 23/24); absent in older fixtures. */
  suspensionLowerLimit?: number;
  suspensionUpperLimit?: number;
  tractionMultiplier?: number;
  turnMass?: number;
}

/** Native `$` flying row of handling.cfg, in source units (forces per native 1/50 s frame). */
export type FlyingHandling = {
  attackLift: number;
  formLift: number;
  gearDownL: number;
  gearUpR: number;
  id: string;
  moveRes: number;
  pitch: number;
  pitchStab: number;
  roll: number;
  rollStab: number;
  sideSlip: number;
  speedRes: [number, number, number];
  thrust: number;
  thrustFallOff: number;
  turnRes: [number, number, number];
  windMult: number;
  yaw: number;
  yawStab: number;
};

export type VehicleKind = 'bicycle' | 'bike' | 'boat' | 'car' | 'heli' | 'plane' | 'quad' | 'train' | 'unsupported';

/** A loaded vehicle: the renderable, its model-space collision, wheel rig, doors and seats. */
export interface VehicleModel {
  animationGroup?: string;
  /** Collision in model space (`transforms` empty — the caller sets the placement). The convex
   * hull of its vertices is the dynamic chassis collider; the full COL is kept for damage. */
  colliders: ModelColliders | null;
  /** Authored COL bounds before the symmetric half-extents approximation. */
  collisionBounds?: { min: [number, number, number]; max: [number, number, number] } | null;
  /** Swinging doors (open/close about the hinge). */
  doors: VehicleDoor[];
  /** Half-extents `[hx, hy, hz]` (vehicle space) from the collision bounds (door/seat routing). */
  halfExtents: [number, number, number];
  /** Driving feel from handling.cfg. */
  handling: VehicleHandling;
  kind?: VehicleKind;
  /** Low-detail LOD group (hidden `*_vlo` meshes under `object`), shown at distance, or null. */
  lod: null | Object3D;
  object: Object3D;
  /** Damageable body parts (`_ok`/`_dam` panels + doors) for the collision-damage system. */
  parts: VehiclePart[];
  /** Env-map-reflective materials (for the vehicle-reflection plugin to apply the active preset). */
  reflectiveMaterials: MeshStandardMaterial[];
  /** Animatable wheels (spin/steer); register with the vehicle system. */
  rig: VehicleRig;
  /** Seat dummy local transforms in vehicle space (null if absent). */
  seats: { backseat: Matrix4 | null; frontseat: Matrix4 | null };
  /** Raycast-wheel placements (hub position, radius, front/rear) for the physics vehicle. */
  wheels: VehicleWheelPlacement[];
}

/** One raycast wheel for the physics vehicle: hub position in vehicle space, radius, axle. */
export interface VehicleWheelPlacement {
  /** Wheel hub position in vehicle space `[x, y, z]`. */
  connection: [number, number, number];
  /** Front wheels steer; all wheels are powered/braked per the drive type. */
  front: boolean;
  /** Rolling radius (world units). */
  radius: number;
}

/**
 * The seam between the generic `game` engine and a concrete world implementation
 * (GTA SA / renderware). Implemented only under `game/adapters/**`; returns plain
 * three.js objects so the engine never names a `.dff`/`.txd`/IPL.
 */
export interface WorldAdapter {
  /** Edge length of a streaming grid cell, in world units. */
  readonly cellSize: number;
  /** Map a picked object + instance back to its source info. */
  describe(object: Object3D, instanceId?: number): null | WorldObjectInfo;
  /** Every grid cell that holds content (for the debug section inspector). */
  listCells(): CellCoord[];
  /** Load an IFP file directly (e.g. `anim/ped.ifp`) into clips keyed by lowercased name. */
  loadAnimations(ifpUrl: string): Promise<Map<string, AnimationClip>>;
  /** Build one grid cell's meshes (native Z-up; the streaming root applies the −90°X). */
  loadCell(request: CellRequest): Promise<Object3D[]>;
  /** Build one grid cell's collision (its HD instances), for streaming the physics colliders. */
  loadCellColliders(cx: number, cy: number): Promise<ModelColliders[]>;
  /** Load a character model (DFF + TXD) into a renderable object (native GTA Z-up). */
  loadCharacter(dffUrl: string, txdUrl: string): Promise<CharacterModel>;
  /** TEMP: load a character by its `peds.ide` model name (e.g. `BMYPOL1`), resolving the archive DFF/TXD. */
  loadCharacterByModel(modelName: string): Promise<CharacterModel>;
  /** Build a debug wireframe overlay of the region's collision (empty if unsupported). */
  loadCollisionDebug(request: RegionRequest): Promise<Object3D[]>;
  /**
   * Load a painted, wheeled vehicle by model name (native Z-up; place under the streaming root).
   * `colour` overrides the paint with carcols palette indices (e.g. `'34,34'` or `'1,31,1,0'`); the
   * first two indices become the primary/secondary paint. Omit to use the car's default carcol combo.
   */
  loadVehicle(modelName: string, colour?: string): Promise<VehicleModel>;
  /** Build the flat water surface from `water.dat`, textured from the given TXD (native Z-up). */
  loadWater(waterUrl: string, txdUrl: string): Promise<Object3D>;
  /** Download/parse everything needed; reports progress 0..1. */
  prepare(onProgress?: (fraction: number) => void): Promise<void>;
  /** Called after cell detachment; adapters may free permanently evicted, formerly cached cells. */
  releaseCell?(objects: readonly Object3D[]): void;
  /** Persistently remove native map placements matching a model/origin/radius (SA-MP RPC 43). */
  removeBuilding?(modelId: number, position: readonly [number, number, number], radius: number): void;
  /** Restore native map placements when the multiplayer connection ends. */
  resetBuildingRemovals?(): void;
  /** Switch the native world area; implementations without interiors omit this seam. */
  setInterior?(interior: number): void;
  /** Changes on area/removal changes; streaming drops old geometry and collision. */
  worldRevision?(): number;
}

/** What a picked instance is (debug click-inspect). */
export interface WorldObjectInfo {
  modelName: string;
  position: Vec3;
  txdName: string;
}
