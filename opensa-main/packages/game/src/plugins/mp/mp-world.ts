import type {
  AnimationEvent,
  ChatBubbleEvent,
  LocalPlayerState,
  LocalVehicleState,
  RemoteUpdate,
  RemoteVehicle,
  VehicleEvent,
} from '@samp-web/client/samp-session.js';

import { passengerSeatId } from '@samp-web/mp-sync/incoming-passenger.js';
import { type Object3D, Quaternion, Vector3 } from 'three';

import type { PoseSample } from './interpolation';
import type { LoadedPed } from './remote-ped-rig';

import { ChatBubbleStore, withinDrawDistance } from './chat-bubble';
import { type PendingStats, PendingUpdateQueue } from './pending-updates';
import { RemoteEffects } from './remote-effects';
import { RemotePlayerEntity } from './remote-player';
import {
  headingQuaternion,
  type RemoteVehicleBody,
  RemoteVehicleEntity,
  type VehicleClaimMode,
} from './remote-vehicle';
import { type DecodedVehicleDamageStatus, decodeVehicleDamageStatus } from './vehicle-damage-status';
import { type VehicleTuningController } from './vehicle-tuning-controller';

/** Keep a remote briefly while its first sync and player-pool snapshot catch up. */
const INFO_GRACE_MS = 10_000;

/** Safety net for missed stream-outs; tolerate short pauses from unfocused clients. */
const STALE_MS = 30_000;

/** The session surface the world consumes (the app layer bridges MpConnection into it). */
export interface MpSessionSource {
  /** Server-forced local seating (RPC 70/71); polled each tick. */
  localSeatingOf(): null | { seat: number; vehicleId: number };
  /** Global PlayerInit permission. Sources without server settings retain the default enabled policy. */
  nameTagsEnabled?(): boolean;
  /** PlayerInit nametag draw radius (RPC 139; absent = the vanilla 70). */
  nameTagDrawDistance?(): number;
  /** PlayerInit LOS rule (RPC 139 DisableNameTagLOS inverted; absent = vanilla LOS on). */
  nameTagLosEnabled?(): boolean;
  onRemoteUpdate(cb: (update: RemoteUpdate) => void): () => void;
  setLocalState(state: LocalPlayerState): void;
  /** The driven vehicle's state while the local player drives (null = on foot). */
  setVehicleState(state: LocalVehicleState | null): void;
  /** Server vehicles currently streamed in (RPC 164/165 pool); polled and diffed each tick. */
  vehiclesOf(): ReadonlyMap<number, RemoteVehicle>;
}

/** One remote's last computed nametag verdict (the `__opensaNametags` gate diagnostic). */
export interface NametagTagState {
  anchorWorld: { x: number; y: number; z: number };
  armour: number;
  barFillPx: number;
  cameraDistance: number;
  distance: number;
  health: number;
  id: number;
  losBlocked: boolean;
  losEnabled: boolean;
  name: string;
  permission: boolean;
  /** The sprite's own visible flag and world height after this tick (null = no sprite built). */
  spriteScaleY: null | number;
  spriteVisible: boolean | null;
  tagVisible: boolean;
  withinRadius: boolean;
}

/** A world-collision raycast the nametag LOS borrows (`body` is set only for vehicle chassis hits; map and server-object hits omit it). */
type WorldRaycast = (
  origin: readonly [number, number, number],
  dir: readonly [number, number, number],
  maxToi: number,
) => null | { body?: number; toi: number };

/** Everything the multiplayer world needs from the host app. */
export interface MpWorldDeps {
  connection: MpSessionSource;
  /**
   * Builds the chat bubble sprite for a remote (RPC 59; canvas/DOM — provided
   * by the app layer like the nametag; `color` is 0xRRGGBBAA). Absent = bubbles
   * are tracked but not drawn.
   */
  createBubble?: (text: string, color: number) => null | Object3D;
  /** Builds the floating nametag for a remote (canvas/DOM — provided by the app layer; null = none). */
  createNametag: (name: string, color: null | number, id: number) => null | Object3D;
  /** The live camera position (GTA Z-up): the nametag LOS origin and screen-size distance. Absent = the local player's position stands in. */
  cameraPosition?: () => { x: number; y: number; z: number };
  /** Root for remote entities (native GTA Z-up; `game.getEntityRoot()`). */
  entityRoot: Object3D;
  /**
   * Loads a fresh ped wrapper for a remote (oriented like the local player)
   * plus its animation rig (O2) — `rig` null when the model has no skeleton,
   * which keeps the procedural stand-ins.
   */
  loadPed: (skin: null | number) => Promise<LoadedPed>;
  /** Loads a server vehicle body (RPC 164 data → model/colour/seat), physics included. */
  loadVehicle: (vehicle: RemoteVehicle) => Promise<RemoteVehicleBody>;
  /** Active native GTA interior; server vehicles in other areas must not collide locally. */
  localInterior?: () => number;
  /** The local player pose, pushed into the session every tick. */
  localState: () => LocalPlayerState | null;
  /** The vehicle the local player currently drives (null = on foot), pushed every tick. */
  localVehicle: () => LocalVehicleState | null;
  /**
   * An RPC 106 arrived for a vehicle the local player claims (drives): its remote
   * entity stays hidden, so the host applies the decoded state to the physics twin
   * instead (wheel squash + panel/door damage). Absent = claimed-vehicle damage
   * stays undrawn (the stored remote state still re-applies on release).
   */
  claimedVehicleDamageStatus?: (vehicleId: number, decoded: DecodedVehicleDamageStatus, ack?: { revision: number; streamGeneration: number }) => void;
  /** Session pool lookup for a remote player (name/colour/skin); polled every tick, so pool changes reach live entities. */
  playerInfoOf: (playerId: number) => null | RemotePlayerInfo;
  /** World-collision rays for the nametag LOS (map and server-object hits block, vehicle chassis do not — R2). Absent = LOS reads clear. */
  raycastWorld?: WorldRaycast;
  /** The server forced the local player into a vehicle (RPC 70 PutPlayerInVehicle). */
  seatLocalPlayer: (seating: { seat: number; vehicleId: number }) => void;
  /** Vehicle components and paintjobs (RPC 96 / 57 / stream-in mods); absent = cars stay stock. */
  tuning?: VehicleTuningController;
}

/** What a remote playerId resolves to in the session pool (undefined = gone). */
export interface RemotePlayerInfo {
  color: null | number;
  name: string;
  /** RPC 80 ShowPlayerNameTagForPlayer hid this remote's nametag for us (pool `nametagHidden`). */
  nametagHidden?: boolean;
  /** peds.ide ModelID when known (per-skin ped loading). */
  skin: null | number;
}

/** What a remote's ped/nametag were last built from — the per-tick pool diff compares against it. */
interface Appearance {
  color: null | number;
  name: string;
  /** The skin last requested from `loadPed` (loaded or in flight). */
  skin: null | number;
}

/** The M5-10 presence announcements (RPC 32 / 163 / 26 / 154) on the remote-update bus. */
type PresenceUpdate = Extract<RemoteUpdate, { type: 'enterVehicle' | 'exitVehicle' | 'streamIn' | 'streamOut' }>;

/**
 * Remote-player world state: consumes `onRemoteUpdate`, spawns one ped per
 * remote playerId (async model load; snapshots buffer meanwhile), interpolates
 * each entity between the last two sync packets, and pushes the local player's
 * pose into the session every tick. Server vehicles (RPC 164 pool, polled) get
 * the same treatment — an interpolated entity + an app-loaded body — with
 * remote drivers and passengers (packet 211 relays, M4.3) seated at the
 * vehicle's seat anchors and the local player's driving state forwarded to the
 * session. Remote weapon fire rides the same
 * stream (M4.2b): aim syncs pose the aimer, relayed bullets draw pooled
 * tracers, and RPC 166 deaths topple the corpse until sync resumes.
 *
 * M5-10: RPC 32 stream-in spawns the ped at its wire pose at once and RPC 163
 * stream-out disposes it; the pool is diffed each tick so skin/name/colour/
 * nametag changes reach live entities; script vehicle state
 * ({@link applyVehicleEvent}) and chat bubbles ({@link applyChatBubble}) are
 * fed in by the host. Driven per frame by {@link MpPlugin}.
 */
export class MpWorld {
  private readonly appearances = new Map<number, Appearance>();
  private readonly bubbles = new ChatBubbleStore();
  private readonly claimedVehicles = new Map<number, VehicleClaimMode>();
  /** Built on the first relayed bullet — no scene cost until combat happens. */
  private effects: null | RemoteEffects = null;
  private readonly entities = new Map<number, RemotePlayerEntity>();
  private readonly failedPeds = new Set<number>();
  private readonly failedVehicles = new Set<number>();
  private lastLocalSeating: null | { seat: number; vehicleId: number } = null;
  /** The clock the last tick ran on (release seeds stamp into the same domain). */
  private lastTickMs = 0;
  private sessionGeneration = 0;
  /** One load per player id, including across stream-out/re-entry and skin changes. */
  private readonly loadingPeds = new Set<number>();
  private readonly loadingVehicles = new Set<number>();
  private readonly offRemoteUpdate: () => void;
  /** Bounded without a visibility signal: see {@link PendingUpdateQueue} for the merge invariants. */
  private readonly pending = new PendingUpdateQueue();
  /** Scratch for the per-tick tag anchor (`syncNametag` never re-enters). */
  private readonly tagAnchor = new Vector3();
  /** The last nametag verdict per remote — the `__opensaNametags` gate diagnostic; dropped with the entity. */
  private readonly tagStates = new Map<number, NametagTagState>();
  private readonly vehicleLifetimes = new Map<number, { generation: number | undefined; modelId: number }>();
  private readonly vehicles = new Map<number, RemoteVehicleEntity>();

  constructor(private readonly deps: MpWorldDeps) {
    this.offRemoteUpdate = deps.connection.onRemoteUpdate((update) => {
      if (update.type === 'incomingBullet' || update.type === 'incomingVehicleBullet') {
        // applyUpdate ignores these; the app's health model reads them straight from mp.onRemoteUpdate.
        return;
      }
      const vehicleId =
        update.type === 'vehicle' ||
        update.type === 'passenger' ||
        update.type === 'unoccupied' ||
        update.type === 'trailer'
          ? update.data.VehicleID
          : null;
      const remote = vehicleId === null ? undefined : deps.connection.vehiclesOf().get(vehicleId);
      this.pending.push({
        update,
        // Capture scalars now: a pool snapshot can replace this id before the
        // next frame drains the queue. Reading its lifetime then is too late.
        vehicleLifetime:
          vehicleId === null ? null : { generation: remote?.StreamGeneration, modelId: remote?.ModelID, vehicleId },
      });
    });
  }

  /**
   * RPC 86 ApplyAnimation / 87 ClearAnimations (O2): play a ped.ifp clip on a
   * rendered remote through its rig (an unrendered player is a no-op — SA-MP
   * never replays animations to late streamers either).
   */
  applyAnimation(event: AnimationEvent, nowMs: number): void {
    if (event.type === 'clear') {
      this.entities.get(event.playerId)?.clearScriptedAnimation();

      return;
    }
    this.entities.get(event.data.PlayerID)?.applyScriptedAnimation(event.data.Anim, nowMs);
  }

  /**
   * RPC 59 SetPlayerChatBubble: text above a remote for `ExpireTime` ms, culled
   * past `DrawDistance` from the local player. Stored for every player; the
   * sprite is attached when the remote is rendered.
   */
  applyChatBubble(event: ChatBubbleEvent, nowMs: number): void {
    const bubble = this.bubbles.set(event, nowMs);
    const entity = this.entities.get(event.PlayerID);
    if (entity === undefined) {
      return;
    }
    const sprite = nowMs < bubble.expireAtMs ? (this.deps.createBubble?.(bubble.text, bubble.color) ?? null) : null;
    entity.setBubble(sprite);
  }

  /**
   * Script vehicle state (RPC 147/159/160/24/123/106/136/65/57) into the
   * rendered entity: position/zAngle teleport it, health/death drive the
   * smoking/wrecked flags, the rest is stored verbatim. A vehicle not rendered
   * yet is skipped — the session patched its pool entry, so the RPC 164 spawn
   * seeds the new values. RPC 91 SetVehicleVelocity names no vehicle (it
   * targets the one WE drive): the host applies it to the physics twin.
   */
  applyVehicleEvent(event: VehicleEvent, nowMs: number): void {
    if (event.type === 'velocity') {
      return;
    }
    const vehicle = this.vehicles.get(event.data.VehicleID);
    if (vehicle === undefined) {
      return;
    }
    this.deps.tuning?.onEvent(event);
    switch (event.type) {
      case 'colour':
        vehicle.setColour(event.data.Colour1, event.data.Colour2);
        break;
      case 'component':
      case 'paintjob':
        break; // drawn by the tuning controller (above)
      case 'damageStatus': {
        vehicle.setDamageStatus(event.data);
        if (this.claimedVehicles.has(event.data.VehicleID)) {
          this.deps.claimedVehicleDamageStatus?.(event.data.VehicleID, decodeVehicleDamageStatus(event.data), event.localDamageAck);
        }
        break;
      }
      case 'death':
        vehicle.applyDeath();
        break;
      case 'health':
        vehicle.setHealth(event.data.health);
        break;
      case 'interior':
        vehicle.setInterior(event.data.InteriorID);
        break;
      case 'params':
        vehicle.setParams(event.data.params);
        break;
      case 'plate':
        vehicle.setPlate(event.data.plate);
        break;
      case 'position':
        vehicle.applyPosition(event.data.position, nowMs);
        break;
      case 'removeComponent':
        vehicle.removeComponent(event.data.Component);
        break;
      case 'zAngle':
        vehicle.applyZAngle(event.data.angle, nowMs);
        break;
    }
  }

  /**
   * The local player takes over a server vehicle through a physics twin: the
   * remote entity hides until {@link releaseVehicle}. Drivers take simulation
   * authority; passengers keep receiving the remote driver's pose. Unknown ids
   * retain the mode until the entity arrives on the next RPC 164/sync.
   */
  claimVehicle(vehicleId: number, mode: VehicleClaimMode = 'driver'): void {
    this.claimedVehicles.set(vehicleId, mode);
    this.vehicles.get(vehicleId)?.claim(mode);
  }

  dispose(): void {
    this.offRemoteUpdate();
    this.resetSession();
  }

  /** Dispose the previous server world without removing the live event subscription. */
  resetSession(): void {
    this.sessionGeneration++;
    this.loadingPeds.clear();
    this.loadingVehicles.clear();
    this.failedPeds.clear();
    this.failedVehicles.clear();
    this.lastLocalSeating = null;
    this.pending.clear();
    this.effects?.dispose();
    this.effects = null;
    for (const entity of this.entities.values()) {
      entity.dispose();
    }
    this.entities.clear();
    this.appearances.clear();
    this.tagStates.clear();
    this.bubbles.clear();
    for (const vehicle of this.vehicles.values()) {
      vehicle.dispose();
    }
    this.vehicles.clear();
    this.deps.tuning?.dispose();
    this.vehicleLifetimes.clear();
    this.claimedVehicles.clear();
  }

  /** Whether a local driver or passenger twin currently replaces this vehicle. */
  isVehicleClaimed(vehicleId: number): boolean {
    return this.claimedVehicles.has(vehicleId);
  }

  /** Queue depth and merge counters of the remote-update queue (diagnostics for sustained-play runs). */
  pendingStats(): PendingStats {
    return this.pending.stats();
  }

  /** The rendered entity of a remote player (null = not rendered); read its state, the world drives it. */
  playerEntityOf(playerId: number): null | RemotePlayerEntity {
    return this.entities.get(playerId) ?? null;
  }

  /**
   * Release a claimed vehicle back to server sync. `resume` (the twin's final
   * pose) re-seeds the entity so it reappears exactly where driving stopped;
   * without it, the entity reappears at its last rendered transform. Either
   * way the next server snapshot takes over from there. Passenger claims retain
   * received history and never apply the twin's `resume` pose.
   */
  releaseVehicle(
    vehicleId: number,
    resume?: {
      position: { x: number; y: number; z: number };
      rotation?: { w: number; x: number; y: number; z: number };
    },
  ): void {
    if (!this.claimedVehicles.delete(vehicleId)) {
      return; // never claimed (or the vehicle vanished meanwhile)
    }
    this.vehicles.get(vehicleId)?.release(this.lastTickMs, resume);
  }

  tick(nowMs: number): void {
    this.lastTickMs = nowMs;
    const local = this.deps.localState();
    if (local !== null) {
      this.deps.connection.setLocalState(local);
    }
    const localVehicle = this.deps.localVehicle();
    this.deps.connection.setVehicleState(localVehicle);
    while (this.pending.length > 0) {
      const { update, vehicleLifetime } = this.pending.shift()!;
      if (vehicleLifetime !== null) {
        const remote = this.deps.connection.vehiclesOf().get(vehicleLifetime.vehicleId);
        if (
          vehicleLifetime.generation !== remote?.StreamGeneration ||
          (vehicleLifetime.modelId !== undefined && vehicleLifetime.modelId !== remote?.ModelID)
        )
          continue;
        // Unknown-lifetime packets can still precede a legacy pool row. Once
        // a versioned RPC164 arrives, its own seed wins over unidentifiable sync.
      }
      this.applyUpdate(update, nowMs);
    }
    this.syncVehiclePool(nowMs);
    this.dropVanishedClaims();
    this.applyLocalSeating();
    if (localVehicle !== null) {
      // The physics twin stands in for a claimed vehicle: its live pose is what
      // seated remotes (passengers riding with us) anchor against.
      this.vehicles.get(localVehicle.vehicleId)?.setTwinPose(localVehicle.position, localVehicle.rotation);
    }
    // Vehicles first: seated players sample the vehicle's freshly updated pose.
    for (const vehicle of this.vehicles.values()) {
      vehicle.update(nowMs, this.deps.localInterior?.() ?? 0);
    }
    for (const [playerId, entity] of this.entities) {
      const info = this.deps.playerInfoOf(playerId);
      const age = entity.age(nowMs);
      // A sync can beat its pool snapshot. Null info alone must not trigger
      // the create/reap loop that loads a ped on every subsequent relay.
      if (age > STALE_MS || (info === null && age >= INFO_GRACE_MS)) {
        this.removeEntity(playerId, entity);

        continue;
      }
      if (info !== null) {
        this.syncAppearance(playerId, entity, info);
      } else {
        this.retryModellessPed(playerId, entity);
      }
      this.syncBubble(playerId, entity, nowMs, local);
      entity.update(nowMs);
      if (info !== null) {
        // After the pose/rig update so the jaw-bone anchor reads this frame's skeleton.
        this.syncNametag(playerId, entity, info, local);
      }
    }
    this.effects?.update(nowMs);
  }

  /** The rendered entity of a server vehicle (null = not streamed in) — the FX hooks read its health/params/flags. */
  /** The tuning controller (components / paintjobs), for a host body it draws itself (the driving twin). */
  tuningOf(): null | VehicleTuningController {
    return this.deps.tuning ?? null;
  }

  vehicleEntityOf(vehicleId: number): null | RemoteVehicleEntity {
    return this.vehicles.get(vehicleId) ?? null;
  }

  /**
   * The rendered pose of a server vehicle — the anchor where a physics twin
   * spawns on claim. Null while the vehicle isn't rendered (not streamed in).
   * Writes into `out` when given (per-frame callers: no allocation).
   */
  vehiclePoseOf(vehicleId: number, out?: PoseSample): null | PoseSample {
    const entity = this.vehicles.get(vehicleId);
    if (entity === undefined) {
      return null;
    }
    const pose = out ?? { position: new Vector3(), rotation: new Quaternion() };
    pose.position.copy(entity.wrapper.position);
    pose.rotation.copy(entity.wrapper.quaternion);

    return pose;
  }

  /**
   * The cab driver's own rigid tow display: the driver's packet-210 stream never
   * relays back to it, so the driver applies the same rigid pose to its local
   * trailer copy that the observers receive from the relay.
   */
  applyLocalTowPose(vehicleId: number, position: Vector3, quaternion: Quaternion, nowMs: number): void {
    this.vehicles.get(vehicleId)?.applyTrailerSync(
      {
        PlayerID: 0,
        VehicleID: vehicleId,
        Position: { x: position.x, y: position.y, z: position.z },
        Quat: { x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w },
        TurnVelocity: { x: 0, y: 0, z: 0 },
        Velocity: { x: 0, y: 0, z: 0 },
      },
      nowMs,
    );
  }

  /** Fire the app's forced-seating hook when the polled RPC 70 state changes. */
  private applyLocalSeating(): void {
    const seating = this.deps.connection.localSeatingOf();
    const same =
      (seating === null && this.lastLocalSeating === null) ||
      (seating !== null &&
        this.lastLocalSeating !== null &&
        seating.vehicleId === this.lastLocalSeating.vehicleId &&
        seating.seat === this.lastLocalSeating.seat);
    if (same) {
      return;
    }
    this.lastLocalSeating = seating === null ? null : { ...seating };
    if (seating !== null) {
      this.deps.seatLocalPlayer(seating);
    }
  }

  /**
   * M5-10 presence announcements. RPC 32 stream-in spawns the ped at the wire
   * pose right away (`Angle` is DEGREES) — a stationary remote used to stay
   * invisible until its first sync packet; RPC 163 stream-out disposes it at
   * once (the session keeps the pool entry — they are still on the server);
   * RPC 26/154 enter/exit broadcasts are tracked on the entity for the anims
   * (O2) — seating itself follows the sync packets (200/211 seat, 207 unseats).
   */
  private applyPresence(update: PresenceUpdate, nowMs: number): void {
    if (update.type === 'streamIn') {
      this.ensureEntity(update.playerId)?.seedPose(update.data.Pos, headingQuaternion(update.data.Angle), nowMs);

      return;
    }
    if (update.type === 'streamOut') {
      const entity = this.entities.get(update.playerId);
      if (entity !== undefined) {
        this.removeEntity(update.playerId, entity);
      }
      this.failedPeds.delete(update.playerId); // a re-stream retries the ped (the skin may differ by then)
      this.bubbles.remove(update.playerId);

      return;
    }
    this.entities
      .get(update.playerId)
      ?.setEnteringVehicle(update.type === 'enterVehicle' ? update.data.vehicleId : null);
  }

  private applyUpdate(update: RemoteUpdate, nowMs: number): void {
    if (update.type === 'incomingBullet' || update.type === 'incomingVehicleBullet') {
      return; // combat data for the app's health model (the session pre-filtered it to us)
    }
    // Remote weapon FX (M4.2b): aim (203) poses the aimer, bullet relays (206) draw tracers,
    // death (RPC 166) topples the corpse. Aim/death only touch players we already render
    // (a remote with no entity yet has no pose to override — their next sync spawns them);
    // tracers are world-space and draw regardless.
    if (update.type === 'aim') {
      this.entities.get(update.playerId)?.applyAim(update.data, nowMs);

      return;
    }
    if (update.type === 'remoteBullet') {
      (this.effects ??= new RemoteEffects(this.deps.entityRoot)).tracer(
        { from: update.data.Origin, to: update.data.HitPos, weaponId: update.data.WeaponID },
        nowMs,
      );

      return;
    }
    if (update.type === 'death') {
      this.entities.get(update.playerId)?.applyDeath(nowMs);

      return;
    }
    if (
      update.type === 'streamIn' ||
      update.type === 'streamOut' ||
      update.type === 'enterVehicle' ||
      update.type === 'exitVehicle'
    ) {
      this.applyPresence(update, nowMs);

      return;
    }
    if (update.type === 'unoccupied' || update.type === 'trailer') {
      // Vehicle-scoped relays (packets 209/210): a driverless car moved (the
      // prefix names whose client simulates it) / the cab driver's trailer
      // stream. No player entity — route straight into the vehicle entity and
      // skip driver claims (our own pushes never relay back to us).
      const vehicle = this.ensureVehicle(update.data.VehicleID, nowMs);
      if (vehicle.isDriverClaimed()) {
        return;
      }
      if (update.type === 'unoccupied') {
        vehicle.applyUnoccupiedSync(update.data, nowMs);
      } else {
        vehicle.applyTrailerSync(update.data, nowMs);
      }

      return;
    }
    const entity = this.ensureEntity(update.playerId);
    if (update.type === 'foot') {
      entity?.setSeated(null);
      entity?.applyFoot(update.data, nowMs);

      return;
    }
    // A missing ped model cannot revoke the vehicle's received authority.
    const vehicle = this.ensureVehicle(update.data.VehicleID, nowMs);
    if (update.type === 'passenger') {
      // A passenger rides a seat the driver sync never names: the 211 relay's
      // union low bits carry the SA-MP seat index (1+ — the server rejects
      // seat 0). The vehicle entity owns the motion; while our own twin claims
      // the car (WE drive), the ped anchors against the twin's live pose.
      entity?.setSeated(vehicle, passengerSeatId(update.data));
      entity?.applyPassenger(update.data, nowMs); // refreshes the stale clock (riders send no foot sync)
      vehicle.applyPassengerSync(update.data, nowMs); // position-only fallback when no driver sync flows

      return;
    }
    // Driving: the vehicle entity owns the motion, the ped rides its seat.
    // Only a driver's twin suppresses foreign simulation. A local passenger
    // still needs the received driver and its seat presentation.
    if (vehicle.isDriverClaimed()) {
      return;
    }
    entity?.setSeated(vehicle, 0);
    entity?.applyVehicle(update.data, nowMs);
    vehicle.applySync(update.data, nowMs);
  }

  /** Claims whose vehicle vanished (RPC 165 stream-out / destroy) end; the host watches this to exit its twin. */
  private dropVanishedClaims(): void {
    for (const vehicleId of this.claimedVehicles.keys()) {
      if (!this.vehicles.has(vehicleId)) {
        this.claimedVehicles.delete(vehicleId);
      }
    }
  }

  /** The entity for a remote player, spawning it (and loading its ped) on first sight. */
  private ensureEntity(playerId: number): null | RemotePlayerEntity {
    const existing = this.entities.get(playerId);
    if (existing !== undefined) {
      return existing;
    }
    if (this.failedPeds.has(playerId)) {
      return null;
    }
    const info = this.deps.playerInfoOf(playerId);
    const name = info?.name ?? `player ${playerId}`;
    const entity = new RemotePlayerEntity(
      name,
      info === null ? null : this.deps.createNametag(info.name, info.color, playerId),
    );
    entity.setNametagVisible(info?.nametagHidden !== true);
    this.deps.entityRoot.add(entity.wrapper);
    this.entities.set(playerId, entity);
    const appearance: Appearance = { color: info?.color ?? null, name, skin: null };
    this.appearances.set(playerId, appearance);
    this.requestPed(playerId, entity, appearance, info === null ? null : info.skin);

    return entity;
  }

  /** The entity for a server vehicle (spawned on first sight, body loaded by the pool diff). */
  private ensureVehicle(vehicleId: number, nowMs: number): RemoteVehicleEntity {
    const remote = this.deps.connection.vehiclesOf().get(vehicleId);
    const lifetime = this.vehicleLifetimes.get(vehicleId);
    if (
      lifetime !== undefined &&
      remote !== undefined &&
      (lifetime.modelId !== remote.ModelID || lifetime.generation !== remote.StreamGeneration)
    ) {
      // RPC164 generations survive worker snapshot coalescing, including
      // identical models/poses destroyed and recreated between render frames.
      this.vehicles.get(vehicleId)?.dispose();
      this.deps.tuning?.drop(vehicleId);
      this.vehicles.delete(vehicleId);
      this.claimedVehicles.delete(vehicleId);
      this.failedVehicles.delete(vehicleId);
    }
    if (remote !== undefined)
      this.vehicleLifetimes.set(vehicleId, { generation: remote.StreamGeneration, modelId: remote.ModelID });
    const existing = this.vehicles.get(vehicleId);
    if (existing !== undefined) {
      return existing;
    }
    const entity = new RemoteVehicleEntity(vehicleId);
    const claimMode = this.claimedVehicles.get(vehicleId);
    if (claimMode !== undefined) {
      entity.claim(claimMode);
    }
    this.deps.entityRoot.add(entity.wrapper);
    this.vehicles.set(vehicleId, entity);
    if (remote !== undefined) {
      entity.applyStreamIn(remote, nowMs);
    }

    return entity;
  }

  private removeEntity(playerId: number, entity: RemotePlayerEntity): void {
    this.entities.delete(playerId);
    this.appearances.delete(playerId);
    this.tagStates.delete(playerId);
    entity.dispose();
  }

  /**
   * Load (or reload, on a skin change) the ped for an entity. A load that
   * lands after the player vanished or after a newer skin request is dropped;
   * a FIRST load that fails drops the entity (and blocks the id until its
   * stream-out), a reload that fails keeps the previous ped.
   */
  private requestPed(playerId: number, entity: RemotePlayerEntity, appearance: Appearance, skin: null | number): void {
    if (this.loadingPeds.has(playerId)) {
      return;
    }
    appearance.skin = skin;
    this.loadingPeds.add(playerId);
    const generation = this.sessionGeneration;
    this.deps
      .loadPed(skin)
      .then((ped) => {
        const info = this.deps.playerInfoOf(playerId);
        if (this.entities.get(playerId) === entity && (info === null || info.skin === skin)) {
          entity.attach(ped.object, ped.rig, ped.release);
        } else {
          ped.rig?.dispose();
          ped.release?.();
        }
      })
      .catch(() => {
        const info = this.deps.playerInfoOf(playerId);
        if (this.entities.get(playerId) !== entity || (info !== null && info.skin !== skin) || entity.hasModel()) {
          return;
        }
        this.failedPeds.add(playerId);
        this.removeEntity(playerId, entity);
      })
      .finally(() => {
        if (generation !== this.sessionGeneration) return;
        this.loadingPeds.delete(playerId);
        // The id may now belong to a new entity, or its desired skin changed
        // during this load. Retry only after the previous load has settled.
        const current = this.entities.get(playerId);
        if (current !== undefined) {
          const info = this.deps.playerInfoOf(playerId);
          if (info === null) {
            this.retryModellessPed(playerId, current);
          } else {
            this.syncAppearance(playerId, current, info);
          }
        }
      });
  }

  /**
   * Load the body for the entity's current paint (the pool row's colours may lag an
   * RPC 96 SetColour). With a body already attached this is a repaint: the new body
   * replaces the old on success and a failure keeps the old paint, never the car.
   */
  private requestVehicleBody(vehicleId: number, entity: RemoteVehicleEntity, remote: RemoteVehicle): void {
    const colour = entity.colourOf();
    const painted =
      colour === null || (colour.colour1 === remote.Colour1 && colour.colour2 === remote.Colour2)
        ? remote
        : { ...remote, Colour1: colour.colour1, Colour2: colour.colour2 };
    const repaint = entity.hasBody();
    this.loadingVehicles.add(vehicleId);
    const generation = this.sessionGeneration;
    this.deps
      .loadVehicle(painted)
      .then((body) => {
        // The vehicle may have streamed out while the model loaded.
        if (this.vehicles.get(vehicleId) === entity) {
          entity.attach(body, colour);
        } else {
          body.despawn();
        }
      })
      .catch(() => {
        if (this.vehicles.get(vehicleId) !== entity) {
          return;
        }
        if (repaint) {
          if (colour !== null) entity.keepBodyColour(colour);

          return;
        }
        this.failedVehicles.add(vehicleId);
        this.vehicles.delete(vehicleId);
        this.deps.tuning?.drop(vehicleId);
        entity.dispose();
      })
      .finally(() => {
        if (generation !== this.sessionGeneration) return;
        this.loadingVehicles.delete(vehicleId);
      });
  }

  /** Retry an initial load deferred behind a previous incarnation of this player id. */
  private retryModellessPed(playerId: number, entity: RemotePlayerEntity): void {
    if (entity.hasModel()) {
      return;
    }
    const appearance = this.appearances.get(playerId);
    if (appearance === undefined || this.loadingPeds.has(playerId)) {
      return;
    }
    this.requestPed(playerId, entity, appearance, appearance.skin);
  }

  /** Pool → entity diff (cheap compares, once per entity per tick): skin reload, nametag rebuild, RPC 80 visibility. */
  private syncAppearance(playerId: number, entity: RemotePlayerEntity, info: RemotePlayerInfo): void {
    const appearance = this.appearances.get(playerId);
    if (appearance === undefined) {
      return;
    }
    if (info.skin !== appearance.skin || !entity.hasModel()) {
      this.requestPed(playerId, entity, appearance, info.skin);
    }
    if (info.name !== appearance.name || info.color !== appearance.color) {
      appearance.name = info.name;
      appearance.color = info.color;
      entity.setNametag(info.name, this.deps.createNametag(info.name, info.color, playerId));
    }
    entity.setNametagVisible(info.nametagHidden !== true);
  }

  /**
   * The samp-web/docs/NATIVE_EVIDENCE.md#nametag-native-2026-10-29 per-frame rules, composed per tick: the tag
   * draws while the global permission holds, RPC 80 has not hidden this remote,
   * the remote is within the received draw radius (R1) and the camera→anchor
   * ray is clear of STATIC world collision when the server enabled LOS (R2;
   * vehicles and peds never block). The anchor is the animated jaw bone raised
   * `0.2 + 0.0475 × distance` (R3), and the sprite holds a constant screen
   * size for the camera distance (R8).
   */
  private syncNametag(
    playerId: number,
    entity: RemotePlayerEntity,
    info: RemotePlayerInfo,
    local: LocalPlayerState | null,
  ): void {
    const connection = this.deps.connection;
    const global = connection.nameTagsEnabled?.() !== false;
    const permission = global && info.nametagHidden !== true;
    const origin = this.deps.cameraPosition?.() ?? (local === null ? { x: 0, y: 0, z: 0 } : local.position);
    const anchor = entity.tagAnchorWorld(this.tagAnchor);
    const distance = Math.hypot(
      local === null ? 0 : local.position.x - entity.wrapper.position.x,
      local === null ? 0 : local.position.y - entity.wrapper.position.y,
      local === null ? 0 : local.position.z - entity.wrapper.position.z,
    );
    const withinRadius = distance <= (connection.nameTagDrawDistance?.() ?? 70);
    anchor.z += 0.2 + 0.0475 * distance;
    const losEnabled = connection.nameTagLosEnabled?.() !== false;
    // Native order: the distance cull first, the ray only for a tag that could still draw (R1 → R2).
    const losBlocked = losEnabled && permission && withinRadius && this.losBlocked(origin, anchor);
    const cameraDistance = Math.hypot(origin.x - anchor.x, origin.y - anchor.y, origin.z - anchor.z);
    const visible = permission && withinRadius && !losBlocked;
    entity.setTagWorldVisible(visible);
    entity.updateTag(anchor, cameraDistance);
    const vitals = entity.vitalsOf();
    const sprite = entity.nametagObject();
    this.tagStates.set(playerId, {
      anchorWorld: { x: anchor.x, y: anchor.y, z: anchor.z },
      armour: vitals.armour,
      barFillPx: Math.max(0, Math.min(vitals.health, 100)) / 2.6,
      cameraDistance,
      distance,
      health: vitals.health,
      id: playerId,
      losBlocked,
      losEnabled,
      name: info.name,
      permission,
      spriteScaleY: sprite === null ? null : sprite.scale.y,
      spriteVisible: sprite === null ? null : sprite.visible,
      tagVisible: visible,
      withinRadius,
    });
  }

  /**
   * The R2 ray: world collision (buildings, server objects) blocks, vehicle
   * chassis hits (the host marks them with `body`) are skipped by re-casting
   * past them. [JUDGEMENT] our trimesh classes are not the native
   * sector lists 1:1; the gate checks the observable behaviour, and a missing
   * `raycastWorld` dep reads as clear.
   */
  private losBlocked(origin: { x: number; y: number; z: number }, anchor: Vector3): boolean {
    const raycast = this.deps.raycastWorld;
    if (raycast === undefined) {
      return false;
    }
    let ox = origin.x;
    let oy = origin.y;
    let oz = origin.z;
    for (let hop = 0; hop < 8; hop += 1) {
      const dx = anchor.x - ox;
      const dy = anchor.y - oy;
      const dz = anchor.z - oz;
      const span = Math.hypot(dx, dy, dz);
      if (span < 1e-3) {
        return false;
      }
      const hit = raycast([ox, oy, oz], [dx / span, dy / span, dz / span], span);
      if (hit === null) {
        return false;
      }
      if (hit.body === undefined) {
        return true; // map/object collider: native solids + objects block (flags 1,0,0,1,0)
      }
      const step = hit.toi + 0.01;
      ox += (dx / span) * step;
      oy += (dy / span) * step;
      oz += (dz / span) * step;
    }

    return false;
  }

  /** The last computed verdict per streamed remote (the gate diagnostic; the map tracks live entities). */
  nametagDiagnostics(): NametagTagState[] {
    const rows: NametagTagState[] = [];
    for (const [id, state] of this.tagStates) {
      if (this.entities.has(id)) rows.push(state);
    }

    return rows;
  }

  /** Expire the entity's chat bubble, or cull it past its DrawDistance from the local player. */
  private syncBubble(
    playerId: number,
    entity: RemotePlayerEntity,
    nowMs: number,
    local: LocalPlayerState | null,
  ): void {
    if (!entity.hasBubble()) {
      return;
    }
    const bubble = this.bubbles.get(playerId, nowMs);
    if (bubble === null) {
      entity.setBubble(null);

      return;
    }
    entity.setBubbleVisible(
      local === null || withinDrawDistance(local.position, entity.wrapper.position, bubble.drawDistance),
    );
  }

  /** Diff the session's vehicle pool against the rendered set (spawn/despawn/body load). */
  private syncVehiclePool(nowMs: number): void {
    const pool = this.deps.connection.vehiclesOf();
    for (const [vehicleId, remote] of pool) {
      const entity = this.ensureVehicle(vehicleId, nowMs);
      entity.applyStreamIn(remote, nowMs);
      entity.followPoolColour(remote);
      this.deps.tuning?.sync(vehicleId, remote, entity.bodyOf());
      if (
        (!entity.hasBody() || entity.needsRepaint()) &&
        !this.loadingVehicles.has(vehicleId) &&
        !this.failedVehicles.has(vehicleId)
      ) {
        this.requestVehicleBody(vehicleId, entity, remote);
      }
    }
    for (const [vehicleId, vehicle] of this.vehicles) {
      if (!pool.has(vehicleId)) {
        this.vehicles.delete(vehicleId);
        this.failedVehicles.delete(vehicleId); // ids are reused after stream-out
        this.deps.tuning?.drop(vehicleId);
        vehicle.dispose();
      }
    }
    for (const vehicleId of this.vehicleLifetimes.keys()) {
      if (!pool.has(vehicleId)) {
        this.vehicleLifetimes.delete(vehicleId);
        this.failedVehicles.delete(vehicleId);
      }
    }
  }
}
