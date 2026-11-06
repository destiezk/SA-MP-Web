import type { RemoteVehicle } from '@samp-web/client/samp-session.js';
import type { RemotePassengerSync } from '@samp-web/mp-sync/incoming-passenger.js';
import type { RemoteTrailerSync } from '@samp-web/mp-sync/incoming-trailer.js';
import type { RemoteUnoccupiedSync } from '@samp-web/mp-sync/incoming-unoccupied.js';
import type { RemoteVehicleSync } from '@samp-web/mp-sync/incoming-vehicle.js';
import type { SetVehicleDamageStatus, VehicleParams } from '@samp-web/netcode/index.js';

import { Group, Matrix4, type Object3D, Quaternion, Vector3 } from 'three';

import { withoutPlaneTyreDamage } from '../../vehicle/aircraft-damage-rules';
import { type AircraftInputs, AircraftVisual } from '../../vehicle/aircraft-visual';
import { isTandemSeatKind, resolveSeatLocal, type SeatLocal } from '../../vehicle/vehicle-seats';
import { type PoseSample, SnapshotBuffer } from './interpolation';
import {
  applyVehicleDamageStatusVisual,
  type DecodedVehicleDamageStatus,
  decodeVehicleDamageStatus,
} from './vehicle-damage-status';

/** After this long without driver sync the physics body is released (local physics takes over). */
const REMOTE_HOLD_TIMEOUT_MS = 1_000;

/**
 * [JUDGEMENT] prediction seam: while no newer sync has arrived the displayed
 * pose keeps integrating the last synced velocity for at most this long, so an
 * incoming ram carries momentum into the local player's car (whose collision
 * damage follows its own-motion native rule) instead of stopping at the
 * stalled position. The next sync snaps the pose back to the server state.
 */
const REMOTE_EXTRAPOLATION_MS = 400;

/** Wire vehicle velocity is native m_vecMoveSpeed: GTA units per 1/50 s frame (local-player-sync). */
const WIRE_VELOCITY_MPS = 50;

/** Driver seat fallback when the model exposes no seat dummy (matches the local spawn path). */
const DEFAULT_SEAT_LOCAL: readonly [number, number, number] = [-0.4, 0, 0];

/** SA vehicle health (1000 = pristine): at or below this the engine smokes; 0 = wrecked. */
const SMOKING_HEALTH = 250;
/** Native vehicle keys in the 200 sync: accelerate 8 and service brake 32 (local-player-sync `driverControls`). */
const KEY_ACCELERATE = 8;
const KEY_BRAKE = 32;
const FULL_HEALTH = 1000;

/** What the host app returns for a spawned remote-vehicle body. */
export interface RemoteVehicleBody {
  /** Remove the vehicle from the scene/physics (stream-out). */
  despawn: () => void;
  /** Pin the authored chassis to the displayed server pose, including parked vehicles. */
  hold: (
    position: { x: number; y: number; z: number },
    rotation: { w: number; x: number; y: number; z: number },
  ) => void;
  /** vehicles.ide model name; lets aircraft models get their native rotor/prop/gear presentation. */
  model?: string;
  /** The car model (native GTA Z-up, oriented like the local vehicles). */
  object: Object3D;
  /**
   * First rear row offset (the model's `ped_backseat` dummy) in vehicle space,
   * when the host resolves one — rear passengers (seats 2+) seat here instead
   * of the shifted-front fallback {@link resolveSeatLocal} derives.
   */
  rearSeatLocal?: [number, number, number] | null;
  /** Driver seat offset in vehicle space `[x, y, z]` (mirrored to the −X driver side). */
  seatLocal: [number, number, number];
  /** Suspend the server chassis while a local physics twin owns the car or its interior is hidden. */
  setCollisionEnabled?: (enabled: boolean) => void;
}
/** Highest carcols palette index a server vehicle colour can take (the wire is a byte). */
const MAX_COLOUR_INDEX = 0xff;

/** Reused seat output (avoid per-frame allocations in `seatPose`). */
export interface SeatPose {
  position: Vector3;
  quaternion: Quaternion;
}
export type VehicleClaimMode = 'driver' | 'passenger';

/** Body paint as carcols palette indices (primary / secondary). */
export interface VehicleColour {
  colour1: number;
  colour2: number;
}

/** A wire-shaped rotation (`{x, y, z, w}` applies verbatim: the entity root is native GTA Z-up). */
export interface WireQuaternion {
  w: number;
  x: number;
  y: number;
  z: number;
}

export interface WireVector3 {
  x: number;
  y: number;
  z: number;
}

/**
 * One server vehicle in the world: a plain three.js wrapper positioned every
 * frame from the same two-snapshot interpolation the remote players use, in
 * native GTA Z-up under the engine's entity root — the protocol's own space.
 * While a remote drives it, the app-provided physics body is pinned to the
 * interpolated pose each frame (`hold`), so the car never falls to local
 * gravity between sync packets; when the sync stalls or the local player
 * takes the wheel, the body is released and local physics drives it.
 *
 * Local driving (M3.1): the host claims the entity while the local player
 * drives a spawned physics twin bound to this server vehicle — it hides and
 * ignores driver sync until the claim is released back into server sync.
 * A local passenger's claim hides the duplicate but keeps received pose authority.
 *
 * Passengers (M4.3): remote peds seat at the SA-MP seat anchor
 * ({@link RemoteVehicleEntity.seatPose}); while a claim's twin drives, the
 * anchor follows the twin's live pose, and passenger relays (packet 211)
 * keep a driverless ride's position from freezing.
 *
 * Script state (M5-10, `MpWorld.applyVehicleEvent`): RPC 159/160 teleport
 * the entity (the interpolation history is dropped), RPC 147/136 drive the
 * health → smoking/wrecked flags (FX hooks later), and params/plate/damage/
 * interior/removed components are stored verbatim for future rendering. A
 * driver-claimed vehicle ignores pose events (the twin owns the pose) but
 * still records the state. A passenger claim continues receiving pose events.
 */
export class RemoteVehicleEntity {
  /** Scratch for the unoccupied basis reconstruction (no per-packet allocations). */
  private static readonly UNOCCUPIED = {
    basis: new Matrix4(),
    cross: new Vector3(),
    quaternion: new Quaternion(),
    roll: new Vector3(),
    rotation: new Vector3(),
  };

  readonly wrapper = new Group();
  /** Rotor/prop/gear presentation of an aircraft body (null for every other vehicle). */
  private aircraft: AircraftVisual | null = null;
  private readonly aircraftInputs: AircraftInputs = { driven: false, gearRetracted: false, hydraWire: 0, throttle: 0 };
  private aircraftMs = 0;
  private body: null | RemoteVehicleBody = null;
  /** A rail carriage posed by the train chain (train-chain-links.ts): received sync is ignored while set. */
  private chainDriven = false;
  /** The paint the current body was built for (or the target a failed repaint gave up on). */
  private bodyColour: null | VehicleColour = null;
  private readonly buffer = new SnapshotBuffer();
  private claimMode: null | VehicleClaimMode = null;
  /** The paint the server wants now: RPC 164 seed, then RPC 96 SetColour. */
  private colour: null | VehicleColour = null;
  private damageStatus: null | SetVehicleDamageStatus = null;
  private health = FULL_HEALTH;
  private interior = 0;
  private initialRailApplied = false;
  /** When the last DRIVER sync (packet 200) landed (0 = never) — the passenger fallback yields to it. */
  private lastDriverSyncMs = 0;
  private lastSyncMs = 0;
  private localInterior = 0;
  private params: null | VehicleParams = null;
  private plate: null | string = null;
  /** The pool row's colours as last observed, to tell a changed row from an unchanged (possibly lagging) one. */
  private poolColour: null | VehicleColour = null;
  private posed = false;
  private readonly removedComponents = new Set<number>();
  private readonly sample: PoseSample = { position: new Vector3(), rotation: new Quaternion() };
  private readonly seatOffset = new Vector3();
  private seeded = false;
  /** Last synced velocity in m/s (wire × 50): the stalled-pose extrapolation source. */
  private readonly shoveMps = new Vector3();
  /** The local physics twin's live pose while it stands in for this vehicle (claimed). */
  private readonly twinPosition = new Vector3();
  private readonly twinQuaternion = new Quaternion();

  private twinSeeded = false;

  constructor(readonly vehicleId: number) {
    this.wrapper.name = `RemoteVehicle:${vehicleId}`;
  }

  /** RPC 136 VehicleDeath: wrecked where it stands (the pose holds; the respawn re-streams it). */
  applyDeath(): void {
    this.health = 0;
  }

  /**
   * Passenger sync (server->client packet 211): position-only fallback while
   * NO fresh driver sync flows (the passenger's client reports the vehicle's
   * position; rotation stays whatever was last rendered). Ignored while
   * driver-claimed and while a driver's 200 owns the pose — this only keeps a
   * driverless ride (parked/NPC-driven car) from freezing in place.
   */
  applyPassengerSync(data: RemotePassengerSync, nowMs: number): void {
    if (
      this.chainDriven ||
      this.isDriverClaimed() ||
      (this.lastDriverSyncMs !== 0 && nowMs - this.lastDriverSyncMs < REMOTE_HOLD_TIMEOUT_MS)
    ) {
      return;
    }
    this.lastSyncMs = nowMs;
    this.shoveMps.set(0, 0, 0); // no wire velocity on the passenger relay
    this.pushPose(data.Position, this.wrapper.quaternion, nowMs);
  }

  /**
   * RPC 159 SetVehiclePos: a script teleport — the interpolation history is
   * dropped so the entity jumps instead of sliding, the heading is kept.
   * Ignored while driver-claimed (the host moves the physics twin).
   */
  applyPosition(position: WireVector3, nowMs: number): void {
    if (this.chainDriven || this.isDriverClaimed()) {
      return;
    }
    this.teleport(position, this.latestPose(nowMs).rotation, nowMs);
  }

  /** Seed the pose from RPC 164 (idempotent — the pool is polled every tick). */
  applyStreamIn(data: RemoteVehicle, nowMs: number): void {
    if (this.seeded) {
      return;
    }
    this.seeded = true;
    this.colour ??= { colour1: data.Colour1, colour2: data.Colour2 };
    this.poolColour = { colour1: data.Colour1, colour2: data.Colour2 };
    // RPC24 may land in the session pool before this entity/model exists.
    if (this.params === null && data.Params) this.params = data.Params;
    // The pool row's damage bytes are the session's RPC 106 cache (samp-session patches them on
    // every damage update): seed pristine-until-proven damage so a vehicle that streams in
    // already damaged (e.g. a derby respawn) shows its burst tyres without a fresh RPC 106.
    if (
      this.damageStatus === null &&
      (data.PanelDamage !== 0 || data.DoorDamage !== 0 || data.LightDamage !== 0 || data.TyreDamage !== 0)
    ) {
      this.setDamageStatus({
        DoorStatus: data.DoorDamage,
        LightStatus: data.LightDamage,
        PanelStatus: data.PanelDamage,
        TyreStatus: data.TyreDamage,
        VehicleID: this.vehicleId,
      });
    }
    if (this.lastSyncMs !== 0) return;
    this.health = data.Health;
    this.interior = data.Interior;
    this.shoveMps.set(0, 0, 0); // the pool row is a parked seed
    this.pushPose(data.Position, headingQuaternion(data.Angle), nowMs); // `Angle` is DEGREES on the wire
  }

  /** Last DRIVER sync (packet 200) data for a train takeover seed (train-capture.ts). Null fields: never received. */
  trainCapture(nowMs: number): { ageMs: null | number; velocityMps: [number, number, number] | null; wireWord: null | number } {
    if (this.lastDriverSyncMs === 0) return { ageMs: null, velocityMps: null, wireWord: null };

    return {
      ageMs: nowMs - this.lastDriverSyncMs,
      velocityMps: [this.shoveMps.x, this.shoveMps.y, this.shoveMps.z],
      wireWord: this.aircraftInputs.hydraWire,
    };
  }

  /** One initial local train pose, while the original stream-in is still the
   * only authority. An async model/track load must not overwrite later sync,
   * teleports, claims, or a previous application during repaint. */
  applyInitialRailPose(position: WireVector3, rotation: WireQuaternion, nowMs: number): boolean {
    if (!this.seeded || this.initialRailApplied || this.lastSyncMs !== 0 || this.claimMode !== null) return false;
    this.initialRailApplied = true;
    this.buffer.clear();
    this.pushPose(position, rotation, nowMs);
    return true;
  }

  /**
   * Pose a rail carriage from its locomotive's chain (train-chain-links.ts). The pose replaces the interpolation
   * history so the carriage does not lag the locomotive by the interpolation delay, and received sync for it is
   * ignored until {@link releaseChainPose}. Refused while a local twin claims this vehicle.
   */
  applyChainPose(position: WireVector3, rotation: WireQuaternion, nowMs: number): boolean {
    if (this.isClaimed() || !this.seeded) return false;
    this.chainDriven = true;
    this.teleport(position, rotation, nowMs);

    return true;
  }

  /** The chain dissolved (leader streamed out): the next server sync takes over again from the last pose. */
  releaseChainPose(): void {
    this.chainDriven = false;
  }

  /** True while the train chain poses this vehicle. */
  isChainDriven(): boolean {
    return this.chainDriven;
  }

  /** Driver sync (server->client packet 200): authoritative except while our driver's twin simulates it. */
  applySync(data: RemoteVehicleSync, nowMs: number): void {
    if (this.chainDriven || this.isDriverClaimed()) {
      return; // the local physics twin owns the pose until releaseVehicle
    }
    this.lastDriverSyncMs = nowMs;
    this.lastSyncMs = nowMs;
    this.health = data.Health;
    this.aircraftInputs.throttle = (data.Keys & KEY_ACCELERATE ? 1 : 0) - (data.Keys & KEY_BRAKE ? 1 : 0);
    this.aircraftInputs.gearRetracted = data.LandingGear !== 0;
    this.aircraftInputs.hydraWire = data.HydraThrustAngle;
    this.shoveMps.set(data.Velocity.x, data.Velocity.y, data.Velocity.z).multiplyScalar(WIRE_VELOCITY_MPS);
    this.pushPose(data.Position, data.Rotation, nowMs);
  }

  /** Trailer sync (server->client packet 210): the linked trailer's pose from the cab driver's client. */
  applyTrailerSync(data: RemoteTrailerSync, nowMs: number): void {
    if (this.chainDriven || this.isDriverClaimed()) {
      return;
    }
    this.lastSyncMs = nowMs;
    this.shoveMps.set(0, 0, 0); // no wire velocity: the stalled pose stays put
    this.pushPose(data.Position, data.Quat, nowMs);
  }

  /**
   * Unoccupied sync (server->client packet 209): a driverless car moved — the
   * relayed `PlayerID`'s client simulates it. The orientation rides as two
   * orthonormal basis ROWS (Roll, Rotation): the true rotation matrix has
   * those rows (plus their cross), i.e. the TRANSPOSE of makeBasis(Roll,
   * Rotation, cross) — the same reconstruction the server applies.
   */
  applyUnoccupiedSync(data: RemoteUnoccupiedSync, nowMs: number): void {
    if (this.chainDriven || this.isDriverClaimed()) {
      return; // we simulate it ourselves — our own pushes never relay back
    }
    this.lastSyncMs = nowMs;
    this.health = data.Health;
    this.shoveMps.set(data.Velocity.x, data.Velocity.y, data.Velocity.z).multiplyScalar(WIRE_VELOCITY_MPS);
    const scratch = RemoteVehicleEntity.UNOCCUPIED;
    scratch.roll.set(data.Roll.x, data.Roll.y, data.Roll.z);
    scratch.rotation.set(data.Rotation.x, data.Rotation.y, data.Rotation.z);
    scratch.cross.crossVectors(scratch.roll, scratch.rotation);
    scratch.basis.makeBasis(scratch.roll, scratch.rotation, scratch.cross).transpose();
    scratch.quaternion.setFromRotationMatrix(scratch.basis);
    this.pushPose(data.Position, scratch.quaternion, nowMs); // copied into the snapshot
  }

  /** RPC 160 SetVehicleZAngle (DEGREES): keep the position; ignored only while driver-claimed. */
  applyZAngle(degrees: number, nowMs: number): void {
    if (this.chainDriven || this.isDriverClaimed()) {
      return;
    }
    this.teleport(this.latestPose(nowMs).position, headingQuaternion(degrees), nowMs);
  }

  /**
   * Add the loaded car model under the wrapper, replacing (and despawning) a
   * previous body. `colour` is the paint the body was built for; it defaults
   * to the current target.
   */
  attach(body: RemoteVehicleBody, colour: null | VehicleColour = this.colour): void {
    const replacing = this.body !== null;
    this.body?.despawn();
    this.body = body;
    this.aircraft = body.model === undefined ? null : AircraftVisual.create(body.object, body.model);
    this.bodyColour = colour === null ? null : { ...colour };
    this.wrapper.add(body.object);
    this.body.setCollisionEnabled?.(false);
    // A repaint swaps the chassis mid-drive: restore its collision now, not on the next frame.
    if (replacing) this.syncCollision();
    // A fresh build is pristine: re-apply any damage that arrived before this body loaded.
    this.applyDamageStatusVisuals();
  }

  /** The attached car model and the paint it was built for (the tuning layer draws on it); null before the first attach. */
  bodyOf(): null | { colour: null | VehicleColour; object: Object3D } {
    return this.body === null ? null : { colour: this.bodyColour, object: this.body.object };
  }

  /** Hide the duplicate chassis; only a driver's twin takes simulation authority. */
  claim(mode: VehicleClaimMode = 'driver'): void {
    this.claimMode = mode;
    this.wrapper.visible = false;
    this.body?.setCollisionEnabled?.(false);
    this.twinSeeded = false;
    if (mode === 'driver') {
      this.buffer.clear();
      this.lastDriverSyncMs = 0;
      this.lastSyncMs = 0;
      this.shoveMps.set(0, 0, 0);
    }
  }

  /** The paint the server wants (RPC 164 seed, then RPC 96); null before the first stream-in seed. */
  colourOf(): null | VehicleColour {
    return this.colour;
  }

  /** RPC 106 UpdateVehicleDamageStatus (door/panel/light/tyre bitfields), verbatim; null until the first one. */
  damageStatusOf(): null | SetVehicleDamageStatus {
    return this.damageStatus;
  }

  /** {@link damageStatusOf} decoded into per-part states (see {@link decodeVehicleDamageStatus}). */
  decodedDamageStatusOf(): DecodedVehicleDamageStatus | null {
    return this.damageStatus === null ? null : decodeVehicleDamageStatus(this.damageStatus);
  }

  dispose(): void {
    this.aircraft?.dispose();
    this.body?.despawn();
    this.body = null;
    this.wrapper.removeFromParent();
  }

  /**
   * Follow the session pool row after the seed: a row whose colours CHANGED since last seen (the
   * RPC 96 patch reached the snapshot, including an event that found no entity yet) becomes the
   * target. An unchanged row is ignored, so a snapshot lagging behind a newer event never reverts it.
   */
  followPoolColour(data: RemoteVehicle): void {
    const seen = this.poolColour;
    if (seen !== null && seen.colour1 === data.Colour1 && seen.colour2 === data.Colour2) {
      return;
    }
    this.poolColour = { colour1: data.Colour1, colour2: data.Colour2 };
    this.setColour(data.Colour1, data.Colour2);
  }

  /** Whether the car model is loaded and attached (the pool diff loads it once). */
  hasBody(): boolean {
    return this.body !== null;
  }

  /** SA vehicle health (1000 = pristine) — RPC 164 seed, then packet 200/209 and RPC 147/136. */
  healthOf(): number {
    return this.health;
  }

  /** RPC 164 `Interior` seed, then RPC 65 LinkVehicleToInterior. */
  interiorOf(): number {
    return this.interior;
  }

  /** True while a local driver or passenger twin replaces this vehicle's presentation. */
  isClaimed(): boolean {
    return this.claimMode !== null;
  }

  /** Only a driver's twin suppresses received simulation poses. */
  isDriverClaimed(): boolean {
    return this.claimMode === 'driver';
  }

  /** Health at or below {@link SMOKING_HEALTH} but not wrecked — the engine-smoke FX hook. */
  isSmoking(): boolean {
    return this.health > 0 && this.health <= SMOKING_HEALTH;
  }

  /** Health 0 (RPC 136 VehicleDeath or RPC 147 at 0) — the wreck tint/FX hook. */
  isWrecked(): boolean {
    return this.health <= 0;
  }

  /**
   * A repaint of `requested` failed to load: keep the old body and stop retrying that colour. A newer
   * target (an event that landed during the failed load) still differs and is retried.
   */
  keepBodyColour(requested: VehicleColour): void {
    this.bodyColour = { ...requested };
  }

  /** The body is loaded in a different paint than the server wants (a repaint is due). */
  needsRepaint(): boolean {
    const want = this.colour;
    const have = this.bodyColour;

    return (
      this.body !== null &&
      want !== null &&
      have !== null &&
      (want.colour1 !== have.colour1 || want.colour2 !== have.colour2)
    );
  }

  /** RPC 24 SetVehicleParamsEx (engine/lights/doors/… -1 = unset), verbatim; null until the first one. */
  paramsOf(): null | VehicleParams {
    return this.params;
  }

  /** RPC 123 SetVehicleNumberPlate text; null until the first one. */
  plateOf(): null | string {
    return this.plate;
  }

  /**
   * Hand the vehicle back to server sync: the entity reappears, seeded at
   * `resume` (the twin's final pose) — or its last rendered transform when
   * omitted — and holds there until the next server snapshot arrives.
   * Passenger release retains received snapshots and ignores `resume`.
   */
  release(
    nowMs: number,
    resume?: {
      position: { x: number; y: number; z: number };
      rotation?: { w: number; x: number; y: number; z: number };
    },
  ): void {
    const wasDriver = this.isDriverClaimed();
    this.claimMode = null;
    this.wrapper.visible = this.interior === this.localInterior;
    this.twinSeeded = false;
    if (wasDriver) {
      this.seeded = true;
      this.pushPose(resume?.position ?? this.wrapper.position, resume?.rotation ?? this.wrapper.quaternion, nowMs);
    }
    // A passenger never owns a resume pose: retain the received trajectory.
    if (this.buffer.sample(nowMs, this.sample)) {
      this.wrapper.position.copy(this.sample.position);
      this.wrapper.quaternion.copy(this.sample.rotation);
    }
    this.syncCollision();
  }

  /** RPC 57 RemoveVehicleComponent (stored here; the tuning controller draws the removal). */
  removeComponent(component: number): void {
    this.removedComponents.add(component);
  }

  /** RPC 57 RemoveVehicleComponent: the mod slots the script stripped since stream-in. */
  removedComponentsOf(): ReadonlySet<number> {
    return this.removedComponents;
  }

  /**
   * The driver's seat anchor in entity-root space — where a seated remote ped
   * is posed. `seat` is the SA-MP seat index (0 = driver, 1 = front passenger,
   * 2+ = rear rows); while the local physics twin claims this vehicle, the
   * anchor follows {@link setTwinPose} instead of the (hidden, stale) wrapper.
   */
  seatPose(out: SeatPose, seat = 0): void {
    if (this.isDriverClaimed() && this.twinSeeded) {
      out.position.copy(this.twinPosition);
      out.quaternion.copy(this.twinQuaternion);
    } else {
      out.position.copy(this.wrapper.position);
      out.quaternion.copy(this.wrapper.quaternion);
    }
    const seatLocal: SeatLocal = resolveSeatLocal(
      seat,
      this.body?.seatLocal ?? DEFAULT_SEAT_LOCAL,
      this.body?.rearSeatLocal ?? null,
      isTandemSeatKind(this.body?.model),
    );
    this.seatOffset.set(seatLocal[0], seatLocal[1], seatLocal[2]).applyQuaternion(out.quaternion);
    out.position.add(this.seatOffset);
  }

  /**
   * RPC 96 SCMEvent SetColour: the new carcols palette indices. Anything that is
   * not an integer 0-255 is ignored. The host repaints by reloading the body
   * ({@link needsRepaint}).
   */
  setColour(colour1: number, colour2: number): void {
    if (!isColourIndex(colour1) || !isColourIndex(colour2)) {
      return;
    }
    this.colour = { colour1, colour2 };
  }

  /**
   * RPC 106 UpdateVehicleDamageStatus: stored verbatim ({@link damageStatusOf}) and applied to
   * the attached model's expressible parts — burst tyres squash their wheel-rig spinners
   * ({@link applyVehicleDamageStatusVisual}); doors/panels/lights stay decoded state only.
   */
  setDamageStatus(status: SetVehicleDamageStatus): void {
    this.damageStatus = status;
    this.applyDamageStatusVisuals();
  }

  /** RPC 147 SetVehicleHealth: ≤ {@link SMOKING_HEALTH} smokes, 0 wrecks (see {@link isSmoking}/{@link isWrecked}). */
  setHealth(health: number): void {
    this.health = health;
  }

  /** RPC 65 LinkVehicleToInterior (stored; interiors are not rendered yet). */
  setInterior(interiorId: number): void {
    this.interior = interiorId;
    this.wrapper.visible = !this.isClaimed() && this.interior === this.localInterior;
    this.syncCollision();
  }

  /** RPC 24 SetVehicleParamsEx (stored; no engine/light/door rendering yet). */
  setParams(params: VehicleParams): void {
    this.params = params;
  }

  /** RPC 123 SetVehicleNumberPlate (stored; plates are not rendered yet). */
  setPlate(plate: string): void {
    this.plate = plate;
  }

  /**
   * The local physics twin's live pose (the host pushes the driving state each
   * tick while claiming this vehicle). Only {@link seatPose} consumes it — the
   * entity itself stays hidden and ignores server sync until {@link release}.
   */
  setTwinPose(
    position: { x: number; y: number; z: number },
    rotation?: { w: number; x: number; y: number; z: number },
  ): void {
    this.twinPosition.set(position.x, position.y, position.z);
    if (rotation !== undefined) {
      this.twinQuaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);
    }
    this.twinSeeded = true;
  }

  /** Sample the interpolation buffer, write the wrapper transform, pin the body while driven. */
  update(nowMs: number, localInterior = 0): void {
    this.localInterior = localInterior;
    this.wrapper.visible = !this.isClaimed() && this.interior === localInterior;
    this.updateAircraft(nowMs);
    if (!this.buffer.sample(nowMs, this.sample)) {
      this.body?.setCollisionEnabled?.(false);

      return;
    }
    this.wrapper.position.copy(this.sample.position);
    this.wrapper.quaternion.copy(this.sample.rotation);
    const staleMs = this.buffer.age(nowMs);
    if (this.shoveMps.lengthSq() > 0 && staleMs > 0) {
      const seconds = Math.min(staleMs, REMOTE_EXTRAPOLATION_MS) / 1000;
      this.wrapper.position.addScaledVector(this.shoveMps, seconds);
    }
    this.syncCollision();
  }

  /** A driver whose 200 sync is fresh powers the rotors/props; the rest follows the last synced state. */
  private updateAircraft(nowMs: number): void {
    if (this.aircraft === null) return;
    const dtSeconds = this.aircraftMs === 0 ? 0 : (nowMs - this.aircraftMs) / 1000;
    this.aircraftMs = nowMs;
    this.aircraftInputs.driven = this.lastDriverSyncMs !== 0 && nowMs - this.lastDriverSyncMs < REMOTE_HOLD_TIMEOUT_MS;
    this.aircraftInputs.health = this.health;
    this.aircraft.update(dtSeconds, this.aircraftInputs);
  }

  /** Redraw the known damage on the current body (no-op until both a body and a status exist). */
  private applyDamageStatusVisuals(): void {
    if (this.body === null || this.damageStatus === null) return;
    applyVehicleDamageStatusVisual(
      this.body.object,
      withoutPlaneTyreDamage(decodeVehicleDamageStatus(this.damageStatus), this.body.model ?? ''),
    );
  }

  /**
   * The newest known pose into the scratch sample: the interpolation buffer's
   * latest snapshot, or the wrapper's transform when nothing was pushed yet.
   */
  private latestPose(nowMs: number): PoseSample {
    if (!this.buffer.sample(nowMs, this.sample)) {
      this.sample.position.copy(this.wrapper.position);
      this.sample.rotation.copy(this.wrapper.quaternion);
    }

    return this.sample;
  }

  private pushPose(position: WireVector3, rotation: WireQuaternion, nowMs: number): void {
    this.posed = true;
    this.buffer.push({
      position: new Vector3(position.x, position.y, position.z),
      receivedMs: nowMs,
      rotation: new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w),
    });
  }

  private syncCollision(): void {
    if (this.body === null) return;
    const enabled = !this.isClaimed() && this.posed && this.interior === this.localInterior;
    if (enabled) this.body.hold(this.wrapper.position, this.wrapper.quaternion);
    this.body.setCollisionEnabled?.(enabled);
  }

  /**
   * Replace the interpolation history with one snapshot (a jump, not a slide).
   * Counts as sync so the next update pins the physics body at the new pose
   * before the usual hold timeout hands it back to local physics.
   */
  private teleport(position: WireVector3, rotation: WireQuaternion, nowMs: number): void {
    this.seeded = true;
    this.lastSyncMs = nowMs;
    this.buffer.clear();
    this.shoveMps.set(0, 0, 0);
    this.pushPose(position, rotation, nowMs);
  }
}

/**
 * The quaternion of an SA heading given in DEGREES — the wire unit of RPC 164
 * `Angle`, RPC 32 `Angle`, RPC 160 `angle`, RPC 171/175 `Angle` and the class
 * `ZAngle` (open.mp `rot.ToEuler().z`; verified live 2026-10-16: the derby cars
 * stream in at 324.5 / 270.0). 0 = facing +Y, positive = counter-clockwise
 * about +Z, so the rotation is about the GTA up axis only.
 */
export function headingQuaternion(degrees: number): WireQuaternion {
  const half = (degrees * Math.PI) / 360;

  return { w: Math.cos(half), x: 0, y: 0, z: Math.sin(half) };
}

function isColourIndex(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= MAX_COLOUR_INDEX;
}
