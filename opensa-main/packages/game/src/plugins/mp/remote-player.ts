import type { RemoteAimSync } from '@samp-web/mp-sync/incoming-aim.js';
import type { RemoteFootSync } from '@samp-web/mp-sync/incoming-foot.js';
import type { RemotePassengerSync } from '@samp-web/mp-sync/incoming-passenger.js';
import type { RemoteVehicleSync } from '@samp-web/mp-sync/incoming-vehicle.js';
import type { AnimationData } from '@samp-web/netcode/index.js';

import { BoxGeometry, Group, Matrix4, Mesh, MeshBasicMaterial, type Object3D, Quaternion, Sprite, Vector3 } from 'three';

import { resolvePedBoneWorldMatrix } from '../../adapters/gta-sa-ped-bones';
import { canopyDeployedOf, PARACHUTE_MOTION, PARACHUTE_WEAPON_ID, parachuteWireIdOf } from '../../character/parachute';
import { ParachuteCanopyPresentation } from '../../player-attachments/parachute-canopy';

import type { RemotePedRig, SeatRole } from './remote-ped-rig';
import type { RemoteVehicleEntity, SeatPose, WireQuaternion, WireVector3 } from './remote-vehicle';

import { type PoseSample, SnapshotBuffer } from './interpolation';
import { isWeaponAimCameraMode } from './remote-weapon-task-state';

/** Structural view of the app-built nametag sprite (apps/web/src/ui/mp/nametag.ts). */
interface NametagHandle {
  applyCameraDistance?(distance: number): void;
  setVitals?(health: number, armour: number): void;
}

/** SA-MP attachment id of the jaw = GTA bone tag 8, the native nametag anchor bone (R3); attach id 8 is the right thigh. */
const JAW_ATTACH_BONE = 18;
/** Nametag anchor height above the entity origin (the pelvis, like the local player). */
const NAMETAG_HEIGHT = 1.6;
/** Chat bubble anchor (RPC 59): above the nametag and the special-action cube (+0.45). */
const BUBBLE_HEIGHT = NAMETAG_HEIGHT + 0.75;

/** Aim sync (packet 203) stays "fresh" this long; past it the aim pose blends back out. */
const AIM_FRESH_MS = 500;
/** Aim pose blend in/out (ms) — a quick read on aim start, a softer release when it stops. */
const AIM_BLEND_IN_MS = 120;
const AIM_BLEND_OUT_MS = 180;
/** Max aim yaw turn rate (rad/s) toward the latest camera front — matches the local ped's turn. */
const AIM_TURN_SPEED = 12;

/** Death fall: how long the topple takes and how far the pelvis sinks so the corpse lies on the ground. */
const DEATH_FALL_MS = 500;
const DEATH_SINK = 0.7;

/** Scratch objects for the tag-anchor reads (`updateTag`/`tagAnchorWorld` never re-enter). */
const scratchMatrix = new Matrix4();
const scratchQuat = new Quaternion();
const scratchUp = new Vector3();

/** The GTA yaw axis (+Z up) and the wrapper-local axis the corpse tips about (the ped's right). */
const AXIS_X = new Vector3(1, 0, 0);
const AXIS_Z = new Vector3(0, 0, 1);

/** Ground speed derivation (O2 rig): per-tick rendered displacement, clamped, then smoothed. */
const MAX_SPEED = 12;
/** A rendered jump beyond this (per tick) is a teleport / stream-in seed, not motion. */
const TELEPORT_DISTANCE = 5;
const SPEED_SMOOTHING_MS = 120;
/** The rig's mixer never advances more than this per frame (a hidden tab's catch-up frame). */
const MAX_RIG_DELTA_MS = 250;

/**
 * One remote player in the world: a plain three.js wrapper (no physics)
 * positioned every frame from the two-snapshot interpolation buffer, in native
 * GTA Z-up under the engine's entity root — the same space the protocol uses.
 * While a remote drives (packet 200 relays) or rides as a passenger (packet
 * 211 relays, M4.3), their ped is posed at the vehicle's seat anchor each
 * frame instead (the vehicle entity owns the interpolated motion).
 *
 * Remote weapon FX (M4.2b): while aim sync (packet 203) is fresh the ped turns
 * to face the aim direction and raises a small weapon marker — remote peds have
 * no animation rig, so the pose is the facing plus the marker. On death
 * (RPC 166) the wrapper topples flat where they stood and holds the corpse;
 * the next pose sync (respawn) resets the state cleanly and interpolation
 * takes the transform back over.
 *
 * M5-10: RPC 32 PlayerStreamIn seeds the pose ({@link seedPose}) so the ped
 * renders at once; the ped model and nametag are replaceable (skin/name/colour
 * changes reach a live entity); a chat bubble sprite (RPC 59) hangs above the
 * nametag; RPC 26/154 enter/exit announcements are tracked for the rig.
 *
 * O2: a ped that comes with a {@link RemotePedRig} is animated through the
 * local character's IFP clips — locomotion from the speed the rendered
 * position implies, the sit clips while seated, `gun_stand` while aiming
 * (the yaw blend still turns the body), the KO clip on death, the special
 * action clips, and RPC 86 `ApplyAnimation` ({@link applyScriptedAnimation}).
 * The procedural stand-ins above (aim marker, topple, action cube) only
 * serve a rigless ped — or the rig's gaps (unknown clips).
 */
export class RemotePlayerEntity {
  readonly wrapper = new Group();

  private readonly aimMarker: Group;
  private readonly aimQuat = new Quaternion();
  private aimTargetYaw = 0;
  private aimWeight = 0;
  private aimYaw = 0;
  /** The foot-sync AnimationID last received (0 = none): kept so a rig that attaches later starts from it. */
  private animationId = 0;
  private readonly canopy = new ParachuteCanopyPresentation();
  private canopyStartMs: null | number = null;
  private canopySequence = 0;
  private bubble: null | Object3D = null;
  private readonly buffer = new SnapshotBuffer();
  private deadAtMs: null | number = null;
  private readonly deathBase = new Quaternion();
  private readonly deathPosition = new Vector3();
  /** The vehicle this remote announced entering (RPC 26) until they are seated; null otherwise. */
  private enteringVehicle: null | number = null;
  private readonly fallQuat = new Quaternion();
  private hasLastPosition = false;
  private lastAimMs = 0;
  /** The previously rendered position (speed derivation). */
  private readonly lastPosition = new Vector3();
  private lastRenderMs = 0;
  private lastUpdateMs = 0;
  /** Whether the rig played the special action's library clip last frame (the marker cube stands in until then). */
  private libraryActionReady = false;
  private readonly markerGeometry = new BoxGeometry(1, 1, 1);
  private readonly markerMaterial = new MeshBasicMaterial({ color: 0x232323 });
  private model: null | Object3D = null;
  private movingBackwards = false;
  private nametag: null | Object3D = null;
  /** RPC 80 ShowPlayerNameTagForPlayer permission only; the world composes distance/LOS into `tagWorldVisible`. */
  private nametagVisible = true;
  private releaseModel: (() => void) | null = null;
  private rig: null | RemotePedRig = null;
  private readonly sample: PoseSample = { position: new Vector3(), rotation: new Quaternion() };
  /** The RPC 86 animation in force (kept so a rig that attaches later still plays it). */
  private scripted: null | { anim: AnimationData; nowMs: number } = null;
  /** SA-MP seat index while seated (0 = driver, 1+ = passenger seats). */
  private seat = 0;
  private seated: null | RemoteVehicleEntity = null;
  private readonly seatSample: SeatPose = { position: new Vector3(), quaternion: new Quaternion() };
  /** The remote's current special action (foot-sync byte; 0 = none). */
  private specialAction = 0;
  private readonly specialMarker: Mesh;
  private readonly specialMaterial = new MeshBasicMaterial({ color: 0xffffff });
  /** Smoothed planar ground speed (units/s) the rendered position implies. */
  private speed = 0;
  /** The remote's last relayed health/armour percents (foot + vehicle sync); the tag's bar stack. */
  private vitals = { armour: 0, health: 100 };
  /** The world's per-tick nametag verdict (distance cull + LOS); the sprite shows permission AND this. */
  private tagWorldVisible = true;

  constructor(name: string, nametag: null | Object3D) {
    this.setNametag(name, nametag);
    this.aimMarker = buildAimMarker(this.markerGeometry, this.markerMaterial);
    this.aimMarker.visible = false;
    this.wrapper.add(this.aimMarker);
    // Special action (hands-up/cellphone/…): remote peds have no animation
    // rig, so a small tinted cube above the nametag stands in for the pose.
    this.specialMarker = new Mesh(this.markerGeometry, this.specialMaterial);
    this.specialMarker.scale.setScalar(0.14);
    this.specialMarker.position.set(0, 0, NAMETAG_HEIGHT + 0.45);
    this.specialMarker.visible = false;
    this.wrapper.add(this.specialMarker);
  }

  /** Milliseconds since the last received snapshot (Infinity before the first). */
  age(nowMs: number): number {
    return this.lastUpdateMs === 0 ? Number.POSITIVE_INFINITY : nowMs - this.lastUpdateMs;
  }

  /** Aim sync (packet 203 relay): remembers the aim direction + freshness for the pose blend. */
  applyAim(data: RemoteAimSync, nowMs: number): void {
    if (this.deadAtMs !== null) {
      return; // the corpse stays down
    }
    if (!isWeaponAimCameraMode(data.CamMode)) {
      this.lastAimMs = 0;

      return;
    }
    const wasStale = this.lastAimMs === 0 || nowMs - this.lastAimMs >= AIM_FRESH_MS;
    this.lastAimMs = nowMs;
    this.aimTargetYaw = aimYawFromFront(data.CamFrontVector);
    if (wasStale) {
      this.aimYaw = this.aimTargetYaw; // a new aim starts facing it (no long wind-up swing)
    }
  }

  /** Death (RPC 166): topple where they stand and hold the corpse until sync resumes. */
  applyDeath(nowMs: number): void {
    if (this.deadAtMs !== null) {
      return;
    }
    this.clearScriptedAnimation();
    this.clearCanopy();
    // Place at the freshest snapshot first, so the fall starts where they stood
    // even when the death lands before the entity ever rendered.
    if (this.seated === null && this.buffer.sample(nowMs, this.sample)) {
      this.wrapper.position.copy(this.sample.position);
      this.wrapper.quaternion.copy(this.sample.rotation);
    }
    this.deadAtMs = nowMs;
    this.deathPosition.copy(this.wrapper.position);
    this.deathBase.copy(this.wrapper.quaternion);
    this.lastAimMs = 0;
    this.aimWeight = 0;
    this.aimMarker.visible = false;
  }

  applyFoot(data: RemoteFootSync, nowMs: number): void {
    this.revive();
    this.pushPose(data.Position, data.Rotation, nowMs);
    this.setVitals(data.HealthArmour.x, data.HealthArmour.y);
    this.setSpecialAction(data.SpecialAction);
    this.animationId = data.AnimationID;
    if ((data.WeaponAdditionalKey & 0x3f) !== PARACHUTE_WEAPON_ID) {
      this.clearCanopy();
    } else if (this.canopyStartMs === null && canopyDeployedOf(data.AnimationID)) {
      // If stream-in starts at FLOAT/STEER rather than OPEN, the opening already happened.
      this.canopyStartMs = data.AnimationID === parachuteWireIdOf('para_open')
        ? nowMs : nowMs - PARACHUTE_MOTION.openRampSeconds * 1000;
      this.canopySequence += 1;
    }
    this.rig?.setAnimationId(data.AnimationID, nowMs);
  }

  /**
   * Passenger sync (packet 211 relay): position only (no rotation on the wire)
   * — buffered like vehicle sync so an exit is seamless, and it refreshes the
   * staleness clock: a rider sends 211 INSTEAD of foot sync, so without this a
   * long ride would hit the stale drop.
   */
  applyPassenger(data: RemotePassengerSync, nowMs: number): void {
    this.revive();
    this.pushPose(data.Position, this.wrapper.quaternion, nowMs);
  }

  /**
   * A relayed bullet this remote fired (packet 206): a one-shot recoil kick
   * through the rig (a rigless ped keeps the tracer + aim marker as its shot).
   */
  applyRecoil(nowMs: number): void {
    this.rig?.applyRecoil(nowMs);
  }

  /**
   * RPC 86 ApplyAnimation: play a ped.ifp clip through the rig (over every
   * pose-driven clip but death). Kept until {@link clearScriptedAnimation} so
   * a rig that attaches later (model still loading, or a skin change) plays it
   * too — with its ORIGINAL `nowMs`. A library animation whose library is still
   * loading counts as accepted (the rig holds it pending), so it is kept here too
   * and re-applied to a replacement rig; only a rig that rejects it for good
   * (unsupported library / unknown clip) makes this entity drop it.
   */
  applyScriptedAnimation(anim: AnimationData, nowMs: number): void {
    if (this.rig !== null && !this.rig.applyScripted(anim, nowMs)) {
      return; // unsupported library / unknown clip: nothing to keep for later either
    }
    this.scripted = { anim, nowMs };
  }

  applyVehicle(data: RemoteVehicleSync, nowMs: number): void {
    this.revive();
    // Buffered (not rendered) while seated: the pose is seamless if they exit.
    this.pushPose(data.Position, data.Rotation, nowMs);
    this.setVitals(data.PlayerHealthArmour.x, data.PlayerHealthArmour.y);
  }

  /**
   * Add the loaded ped model (already oriented like the local player's
   * placement) and its rig (null when the adapter found no skeleton),
   * replacing the previous pair on a skin change. The old model is only
   * detached and its optional exclusive-resource owner is released after the old rig stops.
   * Models without a release callback keep their borrowed/cached loader resources.
   */
  attach(model: Object3D, rig: null | RemotePedRig = null, release?: () => void): void {
    this.model?.removeFromParent();
    this.rig?.dispose();
    const previousRelease = this.releaseModel;
    this.releaseModel = null;
    previousRelease?.();
    this.model = model;
    this.rig = rig;
    this.releaseModel = release ?? null;
    this.wrapper.add(model);
    if (rig !== null && this.scripted !== null) {
      rig.applyScripted(this.scripted.anim, this.scripted.nowMs);
    }
    if (rig !== null && this.animationId !== 0) {
      rig.setAnimationId(this.animationId, this.lastUpdateMs);
    }
    this.libraryActionReady = false;
    this.refreshSpecialMarker();
  }

  /** RPC 87 ClearAnimations: back to the pose-driven clips. */
  clearScriptedAnimation(): void {
    this.scripted = null;
    this.rig?.clearScripted();
  }

  dispose(): void {
    this.canopy.dispose();
    this.wrapper.removeFromParent();
    this.rig?.dispose();
    this.rig = null;
    this.model?.removeFromParent();
    this.model = null;
    const release = this.releaseModel;
    this.releaseModel = null;
    release?.();
    this.markerGeometry.dispose();
    this.markerMaterial.dispose();
    this.specialMaterial.dispose();
    // The app-built nametag/bubble (canvas-textured sprites) are ours to free: one
    // texture + material per stream-in/out otherwise leaked (2026-10-16 review).
    disposeSprites(this.wrapper);
  }

  /** The vehicle id this remote announced entering (RPC 26); null once seated, exited (RPC 154) or never. */
  enteringVehicleOf(): null | number {
    return this.enteringVehicle;
  }

  /** Whether a chat bubble sprite is attached (its expiry lives in the world's store). */
  hasBubble(): boolean {
    return this.bubble !== null;
  }

  /** Whether a ped model is attached (false while the first load is in flight). */
  hasModel(): boolean {
    return this.model !== null;
  }

  /** Whether the attached ped is animated through a rig (false = procedural stand-ins). */
  hasRig(): boolean {
    return this.rig !== null;
  }

  /** Exact rendered seat source, including same-ID vehicle replacement lifetimes. */
  isSeatedIn(vehicle: RemoteVehicleEntity): boolean {
    return this.seated === vehicle;
  }

  rigOf(): null | RemotePedRig {
    return this.rig;
  }

  /**
   * Seed the pose from RPC 32 PlayerStreamIn: the ped renders here at once
   * instead of waiting for its first sync packet, and the snapshot counts as
   * fresh for the stale reaper. The interpolation history is replaced (a
   * stream-in is a jump, never a slide from an old pose).
   */
  seedPose(position: WireVector3, rotation: WireQuaternion, nowMs: number): void {
    this.revive();
    this.buffer.clear();
    this.pushPose(position, rotation, nowMs);
  }

  /**
   * Attach the app-built chat bubble sprite (RPC 59) above the nametag, or
   * remove it (null). The previous sprite's texture/material are disposed.
   */
  setBubble(bubble: null | Object3D): void {
    if (this.bubble !== null) {
      this.bubble.removeFromParent();
      disposeSprites(this.bubble);
    }
    this.bubble = bubble;
    if (bubble !== null) {
      bubble.position.set(0, 0, BUBBLE_HEIGHT);
      this.wrapper.add(bubble);
    }
  }

  /** Cull the chat bubble past its DrawDistance (the sprite stays attached until expiry). */
  setBubbleVisible(visible: boolean): void {
    if (this.bubble !== null) {
      this.bubble.visible = visible;
    }
  }

  /** RPC 26 EnterVehicle broadcast (vehicle id) / RPC 154 ExitVehicle (null) — anim hook state only. */
  setEnteringVehicle(vehicleId: null | number): void {
    this.enteringVehicle = vehicleId;
  }

  /**
   * Replace the floating nametag (name/colour change via the session pool —
   * RPC 11 SetPlayerName / 72 SetPlayerColor); the previous sprite is disposed
   * and the stored visibility (RPC 80) carries over.
   */
  setNametag(name: string, nametag: null | Object3D): void {
    this.wrapper.name = `RemotePlayer:${name}`;
    if (this.nametag !== null) {
      this.nametag.removeFromParent();
      disposeSprites(this.nametag);
    }
    this.nametag = nametag;
    if (nametag !== null) {
      nametag.position.set(0, 0, NAMETAG_HEIGHT);
      nametag.visible = this.nametagVisible && this.tagWorldVisible;
      this.wrapper.add(nametag);
      this.pushVitalsToTag();
    }
  }

  /** RPC 80 ShowPlayerNameTagForPlayer: the server's per-remote permission; the world verdict composes with it. */
  setNametagVisible(visible: boolean): void {
    this.nametagVisible = visible;
    this.applyTagVisibility();
  }

  /** The world's per-tick verdict (distance cull + LOS, samp-web/docs/NATIVE_EVIDENCE.md#nametag-native-2026-10-29 R1/R2). */
  setTagWorldVisible(visible: boolean): void {
    this.tagWorldVisible = visible;
    this.applyTagVisibility();
  }

  /**
   * Move the tag to the anchor the world computed (bone-8 + the native distance
   * raise, R3) — given in entity-root (GTA Z-up) space — and hold its constant
   * screen size for the camera distance (R8). Without an anchor the tag keeps
   * its last/fixed position.
   */
  updateTag(anchorWorld: null | Vector3, cameraDistance: number): void {
    if (this.nametag === null) {
      return;
    }
    const handle = this.nametag as NametagHandle;
    handle.applyCameraDistance?.(cameraDistance);
    if (anchorWorld !== null) {
      // Entity-root space → wrapper-local (the wrapper is unscaled: yaw/topple + position only).
      this.nametag.position
        .copy(anchorWorld)
        .sub(this.wrapper.position)
        .applyQuaternion(scratchQuat.copy(this.wrapper.quaternion).invert());
    }
  }

  /**
   * The tag anchor WITHOUT the distance raise, in entity-root (GTA Z-up) space: the
   * animated jaw bone (8) when the model has it, else the fixed local height (R3).
   * The bone matrix is scene space (the entity root is rotated −90° about X), so it
   * is taken back through the root before the Z-up raise is applied.
   */
  tagAnchorWorld(out: Vector3): Vector3 {
    const root = this.wrapper.parent;
    if (this.model !== null && root !== null) {
      const matrix = resolvePedBoneWorldMatrix(this.model, JAW_ATTACH_BONE, scratchMatrix);
      if (matrix !== null) {
        root.updateWorldMatrix(true, false);

        return root.worldToLocal(out.setFromMatrixPosition(matrix));
      }
    }

    return out.copy(this.wrapper.position).add(scratchUp.set(0, 0, NAMETAG_HEIGHT));
  }

  /** The app-built nametag sprite (null = none): the gate diagnostic reads its visible flag, scale and canvas. */
  nametagObject(): null | Object3D {
    return this.nametag;
  }

  vitalsOf(): { armour: number; health: number } {
    return this.vitals;
  }

  private setVitals(health: number, armour: number): void {
    this.vitals = { armour, health };
    this.pushVitalsToTag();
  }

  private pushVitalsToTag(): void {
    if (this.nametag === null) {
      return;
    }
    (this.nametag as NametagHandle).setVitals?.(this.vitals.health, this.vitals.armour);
  }

  private applyTagVisibility(): void {
    if (this.nametag !== null) {
      this.nametag.visible = this.nametagVisible && this.tagWorldVisible;
    }
  }

  /**
   * The vehicle whose seat this player currently occupies (null = own two
   * feet). `seat` is the SA-MP seat index (0 = driver — packet 200 relays name
   * the driver; 1+ = passenger seats from packet 211 relays).
   */
  setSeated(vehicle: null | RemoteVehicleEntity, seat = 0): void {
    this.seated = vehicle;
    this.seat = vehicle === null ? 0 : seat;
    if (vehicle !== null) {
      // samp.dll EnterVehicle / PutDirectlyInVehicle first holster weapon 46
      // (0x100A6B8C, 0x100A6D19, 0x1009EAAF; held-parachute dossier).
      this.clearCanopy();
      this.enteringVehicle = null; // seated: the enter announcement (RPC 26) played out
    }
  }

  /** Remember a remote's special action (0 = none) — the rig plays it, or the pose marker stands in. */
  setSpecialAction(action: number): void {
    if (action === this.specialAction) {
      return;
    }
    this.specialAction = action;
    this.refreshSpecialMarker();
  }

  /** The smoothed planar ground speed (units/s) the rendered motion implies — what the rig animates to. */
  speedOf(): number {
    return this.speed;
  }

  /** Sample the interpolation buffer and write the wrapper transform; then animate the rig to it. */
  update(nowMs: number): void {
    const start = this.canopyStartMs;
    this.canopy.update(start === null ? null : {
      clip: 'para_float', deployed: true, facing: 0, landing: null,
      openProgress: Math.min(1, Math.max(0, (nowMs - start) / (PARACHUTE_MOTION.openRampSeconds * 1000))),
      phase: 'canopy', pitch: 0, sequence: this.canopySequence,
    }, this.wrapper);
    const deltaMs = Math.max(0, nowMs - this.lastRenderMs);
    this.lastRenderMs = nowMs;
    const diedAt = this.deadAtMs;
    if (diedAt !== null) {
      this.updateDeath(nowMs, diedAt);
      this.driveRig(nowMs, deltaMs, true, false);

      return;
    }
    const freshAim = this.lastAimMs !== 0 && nowMs - this.lastAimMs < AIM_FRESH_MS;
    if (this.seated !== null) {
      this.seated.seatPose(this.seatSample, this.seat);
      this.wrapper.position.copy(this.seatSample.position);
      this.wrapper.quaternion.copy(this.seatSample.quaternion);
      // Seated orientation is the vehicle's (drive-by aims don't unseat the ped).
      this.updateAim(false, deltaMs);
      this.hasLastPosition = false; // the seat moved us: an exit must not read as a sprint
      this.driveRig(nowMs, deltaMs, false, false);

      return;
    }
    if (this.buffer.sample(nowMs, this.sample)) {
      this.wrapper.position.copy(this.sample.position);
      this.wrapper.quaternion.copy(this.sample.rotation);
    }
    this.updateAim(freshAim, deltaMs);
    this.updateSpeed(deltaMs);
    this.driveRig(nowMs, deltaMs, false, freshAim);
  }

  private clearCanopy(): void {
    this.canopyStartMs = null;
    this.canopy.update(null, this.wrapper);
  }

  /** Feed the frame's pose to the rig (no-op without one). */
  private driveRig(nowMs: number, deltaMs: number, dead: boolean, aiming: boolean): void {
    if (this.rig === null) {
      return;
    }
    this.rig.apply(
      {
        aiming,
        dead,
        enteringVehicle: this.enteringVehicle !== null,
        movingBackwards: this.movingBackwards,
        seated: this.seated === null ? null : this.seatRole(),
        specialAction: this.specialAction,
        speed: this.speed,
      },
      nowMs,
      Math.min(deltaMs, MAX_RIG_DELTA_MS) / 1000,
    );
    const libraryActionReady = this.rig.libraryActionReady();
    if (libraryActionReady !== this.libraryActionReady) {
      this.libraryActionReady = libraryActionReady;
      this.refreshSpecialMarker(); // the library clip took over from (or lost to) the marker cube
    }
  }

  private pushPose(position: WireVector3, rotation: WireQuaternion, nowMs: number): void {
    this.lastUpdateMs = nowMs;
    this.buffer.push({
      position: new Vector3(position.x, position.y, position.z),
      receivedMs: nowMs,
      rotation: new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w),
    });
  }

  /** The action cube stands in only for what the rig cannot play (or without a rig). */
  private refreshSpecialMarker(): void {
    const action = this.specialAction;
    const shown = action !== 0 && this.rig?.supportsSpecialAction(action) !== true;
    this.specialMarker.visible = shown;
    if (shown) {
      this.specialMaterial.color.setHex(specialActionColor(action));
    }
  }

  /** Any pose sync means they are alive again (respawn): the corpse state ends. */
  private revive(): void {
    this.deadAtMs = null;
  }

  private seatRole(): SeatRole {
    return this.seat === 0 ? 'driver' : 'passenger';
  }

  /**
   * Blend the aim pose in/out over the aim freshness: the yaw override turns
   * the body toward the aim (the rig's `gun_stand` rides on top of it); the
   * weapon marker only stands in for a rigless ped.
   */
  private updateAim(aiming: boolean, deltaMs: number): void {
    const rate = aiming ? 1 / AIM_BLEND_IN_MS : 1 / AIM_BLEND_OUT_MS;
    this.aimWeight = approach(this.aimWeight, aiming ? 1 : 0, rate * deltaMs);
    const active = this.aimWeight > 0.001;
    this.aimMarker.visible = active && this.rig === null;
    this.aimMarker.scale.setScalar(0.6 + 0.4 * this.aimWeight);
    if (!active) {
      return;
    }
    this.aimYaw = approachAngle(this.aimYaw, this.aimTargetYaw, AIM_TURN_SPEED * (deltaMs / 1000));
    this.aimQuat.setFromAxisAngle(AXIS_Z, this.aimYaw);
    this.wrapper.quaternion.slerp(this.aimQuat, this.aimWeight);
  }

  /** The corpse: the rig's KO clip lays the body down where they stood; without it, the procedural topple. */
  private updateDeath(nowMs: number, diedAtMs: number): void {
    if (this.rig?.supportsDeath() === true) {
      this.wrapper.position.copy(this.deathPosition);
      this.wrapper.quaternion.copy(this.deathBase);

      return;
    }
    this.updateFall(nowMs, diedAtMs);
  }

  /** Ease the wrapper from its death pose onto its back and hold it (the corpse). */
  private updateFall(nowMs: number, diedAtMs: number): void {
    const t = Math.min(1, Math.max(0, (nowMs - diedAtMs) / DEATH_FALL_MS));
    const eased = t * t; // accelerates, like a real topple
    this.wrapper.position.copy(this.deathPosition);
    this.wrapper.position.z -= DEATH_SINK * eased;
    this.fallQuat.setFromAxisAngle(AXIS_X, (Math.PI / 2) * eased);
    this.wrapper.quaternion.copy(this.deathBase).multiply(this.fallQuat);
  }

  /**
   * Derive the planar ground speed from the rendered displacement since the
   * last tick (the host never supplies one): clamped, a teleport-sized jump
   * counts as standing, and smoothed so one late packet doesn't flick the clip.
   */
  private updateSpeed(deltaMs: number): void {
    const position = this.wrapper.position;
    if (this.hasLastPosition && deltaMs > 0) {
      const dx = position.x - this.lastPosition.x;
      const dy = position.y - this.lastPosition.y;
      const distance = Math.hypot(dx, dy);
      // Pose displacement remains authoritative when a client omits wire velocity.
      // Keep the last direction while interpolation holds a snapshot between packets.
      if (distance > 1e-6 && distance <= TELEPORT_DISTANCE) {
        const q = this.wrapper.quaternion;
        const forwardX = 2 * (q.x * q.y - q.w * q.z);
        const forwardY = 1 - 2 * (q.x * q.x + q.z * q.z);
        this.movingBackwards = dx * forwardX + dy * forwardY < 0;
      } else if (distance > TELEPORT_DISTANCE) {
        this.movingBackwards = false;
      }
      const instant = distance > TELEPORT_DISTANCE ? 0 : Math.min(MAX_SPEED, distance / (deltaMs / 1000));
      this.speed += (instant - this.speed) * Math.min(1, deltaMs / SPEED_SMOOTHING_MS);
    }
    this.lastPosition.copy(position);
    this.hasLastPosition = true;
  }
}

/**
 * The yaw (about GTA +Z) that faces a camera-front vector's horizontal component.
 * A facing yaw θ turns the ped's +Y forward into (−sin θ, cos θ) — the same
 * convention the local ped uses (`atan2(−vx, vy)`), so only the horizontal GTA
 * x/y of `CamFrontVector` matter; the wrapper sits in the GTA-native entity
 * root, which applies the −90°X display rotation itself.
 */
export function aimYawFromFront(front: { x: number; y: number }): number {
  return Math.atan2(-front.x, front.y);
}

/** Action-cube tints per special-action family (SA-MP ids; 0 hides the cube). */
export function specialActionColor(action: number): number {
  if (action >= 5 && action <= 8) {
    return 0xe35ec3; // dances
  }
  if (action === 10) {
    return 0xf2d02c; // hands up
  }
  if (action === 11 || action === 13) {
    return 0x39c5cf; // cellphone (use/stop)
  }
  if (action === 12) {
    return 0x9b6cd9; // sitting
  }
  if (action >= 20 && action <= 23) {
    return 0xe0813c; // drinks / smoke
  }
  if (action === 24) {
    return 0xd94b3d; // cuffed
  }

  return 0xcfcfcf; // carry/pissing/unknown
}

/** Rotate `current` toward `target` by at most `maxStep` (plain linear approach). */
function approach(current: number, target: number, maxStep: number): number {
  if (current < target) {
    return Math.min(target, current + maxStep);
  }
  if (current > target) {
    return Math.max(target, current - maxStep);
  }

  return current;
}

/** Rotate `current` toward `target` (radians) by at most `maxStep`, via the shortest arc. */
function approachAngle(current: number, target: number, maxStep: number): number {
  const diff = Math.atan2(Math.sin(target - current), Math.cos(target - current));
  if (Math.abs(diff) <= maxStep) {
    return target;
  }

  return current + Math.sign(diff) * maxStep;
}

/**
 * A pistol-ish marker held at chest height while aiming (wrapper-local space:
 * +Y forward, +Z up, +X right) — the peds have no animation rig, so this plus
 * the facing is what reads as "aiming".
 */
function buildAimMarker(geometry: BoxGeometry, material: MeshBasicMaterial): Group {
  const barrel = new Mesh(geometry, material);
  barrel.name = 'barrel';
  barrel.scale.set(0.06, 0.45, 0.07);
  barrel.position.set(0, 0.08, 0);
  const grip = new Mesh(geometry, material);
  grip.name = 'grip';
  grip.scale.set(0.05, 0.1, 0.16);
  grip.position.set(0, -0.1, -0.07);
  grip.rotation.x = 0.5;
  const marker = new Group();
  marker.name = 'RemoteAimMarker';
  marker.add(barrel, grip);
  marker.position.set(0.2, 0.3, 0.3); // right hand, in front of the chest

  return marker;
}

/** Free the canvas textures + materials of every app-built sprite under `object` (nametag, chat bubble). */
function disposeSprites(object: Object3D): void {
  object.traverse((child) => {
    if (child instanceof Sprite) {
      child.material.map?.dispose();
      child.material.dispose();
    }
  });
}
