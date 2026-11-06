import { type PerspectiveCamera, Vector3 } from 'three';

import type { System } from '../core/system';
import type { EventBus } from '../events/event-bus';
import type { GameEvents, WeaponHudState } from '../events/events.global';
import type { Action, InputState } from '../input';
import type { AuthoredColliderHit } from '../interfaces/collider.interface';
import type { Config } from '../interfaces/config.interface';
import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { MeleeDriver } from './melee-swing';
import type { WeaponIndex, WeaponInfo } from './weapon-info';

import { createWeaponEventBus, type WeaponEventBus, type WeaponHit, type WeaponHitTarget } from './hit-events';
import { meleeArmOfName } from './melee-dat';
import { meleeWeaponInfo } from './non-firearm-weapons';
import { combatContextKey, isPassengerDriveByWeapon, type WeaponCombatContext } from './passenger-combat';
import { nearestTargetHit, pointAlong } from './ray-hits';
import { aggregateShotgunPellets, shotgunFallbackAxis, shotgunPelletCount } from './shotgun-pellets';
import { lookupWeapon } from './weapon-info';
import { lookupWeaponForSkillLevel, weaponSkillType } from './weapon-skills';
import { AREA_EFFECT_SHOT_INTERVAL_MS, WeaponInventory, type WeaponSlotState } from './weapon-state';

/**
 * World-collision raycast seam — {@link PhysicsWorld} satisfies it structurally; tests stub it.
 * GTA Z-up, like everything under the physics wrapper.
 */
export interface WeaponPhysicsRay {
  raycast(
    origin: Vec3,
    dir: Vec3,
    maxToi: number,
    excludeBody?: number,
  ): null | { authored?: AuthoredColliderHit | null; body?: number; point: Vec3; toi: number };
}

export interface WeaponPresentation {
  readonly acceptedShotSequence: number;
  readonly aiming: boolean;
  /** An AREA_EFFECT round was accepted within the last few cadence ticks and no reload interrupts it. */
  readonly areaFiring: boolean;
  /** Local AREA_EFFECT rounds accepted (ammunition only: never a 206 shot, hit event or damage). */
  readonly areaShotSequence: number;
  readonly enabled: boolean;
  readonly info: null | WeaponInfo;
  readonly lastAcceptedShotMs: null | number;
  readonly level: null | number;
  readonly nowMs: number;
  readonly reload: ReturnType<WeaponSlotState['reloadState']>;
  readonly reloadDurationMs: number;
  readonly reloading: boolean;
  readonly reloadRemainingMs: number;
  readonly shotSequence: number;
  readonly skillType: null | number;
  readonly weaponName: null | string;
}

/** Everything the weapon system needs from the host. */
export interface WeaponSystemDeps {
  /** The scene camera — shots ray from it through the crosshair (screen center). */
  readonly camera: PerspectiveCamera;
  readonly config: Readonly<Config>;
  /** The game's typed event bus — HUD state (`'weapon-state'`) is emitted here. */
  readonly events: EventBus<GameEvents>;
  readonly input: InputState;
  /**
   * Optional melee swing driver (the first melee slice): driven on the fire
   * path while fists or a melee weapon are out. Omitted — the default until a
   * host passes one — leaves every behavior exactly as before.
   */
  readonly melee?: MeleeDriver;
  /** Clock in ms — injectable so tests are deterministic. */
  readonly now?: () => number;
  /** World-collision raycast (Rapier through the PhysicsWorld wrapper). */
  readonly physics: WeaponPhysicsRay;
  /** The player's rigid-body handle — excluded from world raycasts (don't shoot yourself). */
  readonly playerBody?: number;
  /** The player's feet position (GTA Z-up) — the ray starts just past the player, not at the camera. */
  readonly playerViewOf?: () => Vec3;
  /** [0, 1) random for shot spread — injectable so tests are deterministic. */
  readonly random?: () => number;
  /** Parsed weapon.dat index (or the hardcoded fallback). */
  readonly weapons: WeaponIndex;
}

/** Hip-fire cone half-angle (rad) at accuracy 1.0; accuracy scales it inversely. */
const BASE_SPREAD_RAD = 0.05;
/** Aiming tightens the cone (SA free-aim fires far straighter than hip fire). */
const AIM_SPREAD_SCALE = 0.25;
const MAX_SPREAD_RAD = 0.15;
const MIN_SPREAD_RAD = 0.004;
/** Ped capsule center height above the feet (GTA Z-up). */
const PLAYER_CENTER_HEIGHT = 1.0;
/** The ray starts this far before the player's center so the camera's own wall isn't shot. */
const PLAYER_SKIP_BACK = 1.0;
/** [JUDGEMENT] "still firing" hold: native FIRING state lasts to the next timer tick; three ticks absorb frame jitter. */
const AREA_FIRING_HOLD_MS = AREA_EFFECT_SHOT_INTERVAL_MS * 3;
const CONTROL_ACTIONS = ['aim', 'fire', 'nextWeapon', 'prevWeapon', 'reload'] as const satisfies readonly Action[];

/**
 * Local weapons: equip/aim/fire/reload for the granted set. Per frame it reads the input actions
 * (`aim` hold, `fire` hold, `nextWeapon`/`prevWeapon`/`reload` edges), advances the ammo state machine, and on
 * each shot raycasts from the camera through the crosshair against (a) the physics world and
 * (b) registered ped/vehicle AABBs, then emits `weaponShot`/`weaponHit` on the public bus — the
 * seam subscribers (target dummies now; remote players/bullet-sync later) consume. Hit points and
 * directions are native GTA Z-up, matching the remote entities and the SA-MP protocol.
 */
export class WeaponSystem implements System {
  /** The public hit-event seam (see {@link hit-events}). */
  readonly hits: WeaponEventBus = createWeaponEventBus();

  readonly name = 'weapons';

  /** Whether the player is aiming right now (crosshair visibility). */
  get isAiming(): boolean {
    return this.aiming;
  }
  /** The equipped weapon's display name (null = nothing granted). */
  get weaponName(): null | string {
    return this.inventory.current?.info.name ?? null;
  }

  private acceptedShotSequence = 0;
  private areaShotSequence = 0;
  private combatContext: WeaponCombatContext = { kind: 'on-foot' };
  private combatKey = 'on-foot';
  private readCombatContext: () => WeaponCombatContext = () => ({ kind: 'on-foot' });
  private aiming = false;
  private readonly blockedActions = new Set<Action>();
  private enabled = true;
  private readonly held = { nextWeapon: false, prevWeapon: false, reload: false };
  private hudKey = '';
  private readonly inventory = new WeaponInventory();
  private parachuteGrantRevision = 0;
  private selectionRevision = 0;
  private lastAcceptedShotMs: null | number = null;
  private lastAreaShotMs: null | number = null;
  private readonly nowFn: () => number;
  /** Native `m_nChosenWeapon` while the commit is deferred: the cycle target name (null = fists). */
  private pendingCycle: null | { readonly name: null | string } = null;
  private readonly randomFn: () => number;
  private readonly scratch = new Vector3();

  private readonly skillLevels = new Map<number, number>();

  private readonly targets = new Map<number, WeaponHitTarget>();

  constructor(private readonly deps: WeaponSystemDeps) {
    this.nowFn = deps.now ?? ((): number => performance.now());
    this.randomFn = deps.random ?? Math.random;
  }

  /** Register a hittable entity (a ped/vehicle AABB); the id must be unique across all targets. */
  addHitTarget(target: WeaponHitTarget): void {
    this.targets.set(target.id, target);
  }

  /** Configure once; read every update so stream/life/seat changes cannot leave a stale firing context. */
  configureCombatContext(read: () => WeaponCombatContext): void {
    this.readCombatContext = read;
  }

  /** Effective held combat controls for 211 keys; cooldown/ammunition remain in the weapon state machine. */
  controlIntent(): { aim: boolean; fire: boolean } {
    const allowed = this.enabled && this.deps.config.gameState === 'play' && this.contextAllowsWeapon();

    return { aim: allowed && this.controlActive('aim'), fire: allowed && this.controlActive('fire') };
  }

  /** Drop every weapon (SA-MP ResetPlayerWeapons); the HUD follows on the next change emission. */
  clearWeapons(): void {
    this.changeSelection(() => this.inventory.clear());
    this.lastAcceptedShotMs = null;
    this.lastAreaShotMs = null;
  }

  /**
   * Equip an already-granted weapon by weapon.dat name — the programmatic twin
   * of the Q cycle (e.g. spawning selects the first class weapon, like
   * vanilla). False when the weapon is not granted (or unknown); the HUD
   * follows on the next update's `'weapon-state'` emission.
   */
  equip(name: string): boolean {
    if (this.inventory.slotOf(name) === null) return false;
    this.changeSelection(() => this.inventory.select(name));

    return true;
  }

  /** Grant (or top up) a weapon by weapon.dat name; the first grant also selects it. */
  grant(name: string, rounds: number, skill?: Parameters<typeof lookupWeapon>[2]): boolean {
    const type = weaponSkillType(name);
    const level = type === null ? undefined : this.skillLevels.get(type);
    // The `£` melee rows are not in the parsed (gun-only) weapon index.
    const info =
      (level === undefined
        ? lookupWeapon(this.deps.weapons, name, skill)
        : lookupWeaponForSkillLevel(this.deps.weapons, name, level)) ?? meleeWeaponInfo(name);
    if (info === null) {
      return false;
    }
    this.changeSelection(() => this.inventory.grant(info, rounds, this.nowFn()));
    if (name === 'PARACHUTE') this.parachuteGrantRevision += 1;

    return true;
  }

  /** Snapshot of every registered hit target (the melee swing's contact registry shares it). */
  hitTargetsSnapshot(): readonly WeaponHitTarget[] {
    return [...this.targets.values()];
  }

  /**
   * The current HUD snapshot. `'weapon-state'` only fires on CHANGE (the loop must not spam the
   * bus), so late subscribers — a HUD that mounts after the first frame, a remount — pull their
   * initial state through this instead of waiting for the next change.
   */
  hudState(): WeaponHudState {
    return this.hudStateOf(this.inventory.current);
  }

  presentation(): WeaponPresentation {
    const slot = this.inventory.current;
    const nowMs = this.nowFn();
    const info = slot?.info ?? null;
    const skillType = info === null ? null : weaponSkillType(info.name);
    const reload = slot?.reloadState(nowMs) ?? null;

    return {
      acceptedShotSequence: this.acceptedShotSequence,
      aiming: this.aiming && slot !== null,
      areaFiring:
        this.lastAreaShotMs !== null &&
        reload === null &&
        slot !== null &&
        isAreaEffectGun(slot.info) &&
        nowMs - this.lastAreaShotMs <= AREA_FIRING_HOLD_MS,
      areaShotSequence: this.areaShotSequence,
      enabled: this.enabled && this.deps.config.gameState === 'play' && this.contextAllowsWeapon(),
      info,
      lastAcceptedShotMs: this.lastAcceptedShotMs,
      level: skillType === null ? null : (this.skillLevels.get(skillType) ?? null),
      nowMs,
      reload,
      reloadDurationMs: reload?.durationMs ?? info?.reloadMs ?? 0,
      reloading: reload !== null,
      reloadRemainingMs: reload?.remainingMs ?? 0,
      shotSequence: this.acceptedShotSequence,
      skillType,
      weaponName: info?.name ?? null,
    };
  }

  presentationSnapshot(): WeaponPresentation {
    return this.presentation();
  }

  /** Remove a hittable entity by id (streamed out / despawned). */
  removeHitTarget(id: number): void {
    this.targets.delete(id);
  }

  /** Connection reset is explicit; ResetPlayerWeapons/death do not erase supplied stats. */
  resetSkillLevels(): void {
    this.skillLevels.clear();
    this.refreshProfiles();
  }

  /** Set a granted weapon's TOTAL ammo (SA-MP SetPlayerAmmo); false when not granted. */
  setAmmo(name: string, total: number): boolean {
    const slot = this.inventory.slotOf(name);
    if (slot === null) {
      return false;
    }
    slot.setAmmo(total);

    return true;
  }

  /** Disable local combat controls while retaining grants and any elapsed reload. */
  setEnabled(enabled: boolean): void {
    if (!enabled || !this.enabled) {
      this.captureDisabledInputs();
    }
    this.enabled = enabled;
    if (!enabled) {
      this.aiming = false;
      this.deps.melee?.abort(); // a disabled fire path never leaves a swing in flight
      this.emitState(this.inventory.current);
    }
  }

  setSkillLevel(skillType: number, level: number): boolean {
    if (
      !Number.isInteger(skillType) ||
      skillType < 0 ||
      skillType > 10 ||
      !Number.isInteger(level) ||
      level < 0 ||
      level > 65535
    )
      return false;
    this.skillLevels.set(skillType, level);
    this.refreshProfiles(skillType);

    return true;
  }

  skillLevelsSnapshot(): readonly { level: number; skillType: number }[] {
    return [...this.skillLevels.entries()]
      .sort(([a], [b]) => a - b)
      .map(([skillType, level]) => ({ level, skillType }));
  }

  /** Every granted weapon with its ammo (grant order) — the packet 204 weapon-slots snapshot. */
  slotsSnapshot(): readonly { clip: number; name: string; reserve: number }[] {
    return this.inventory.names.map((name) => {
      const slot = this.inventory.slotOf(name)!;

      return { clip: slot.clip, name, reserve: slot.reserve };
    });
  }

  /** Holster (SA-MP SetPlayerArmedWeapon 0): nothing equipped, grants kept. */
  unequip(): void {
    this.changeSelection(() => this.inventory.deselect());
  }

  /** Capture a selection/grant generation to prevent consuming a replacement parachute. */
  parachuteToken(): null | string {
    return this.weaponName === 'PARACHUTE' ? `${this.selectionRevision}:${this.parachuteGrantRevision}` : null;
  }

  /** Consume only the still-current parachute represented by the captured generation. */
  consumeParachute(token: string): boolean {
    if (token !== this.parachuteToken() || this.weaponName !== 'PARACHUTE') return false;
    let removed = false;
    this.changeSelection(() => { removed = this.inventory.remove('PARACHUTE'); });

    return removed;
  }

  update(): void {
    if (this.deps.config.gameState !== 'play') {
      return;
    }
    const now = this.nowFn();
    for (const action of CONTROL_ACTIONS) {
      if (!this.deps.input.isActive(action)) {
        this.blockedActions.delete(action);
      }
    }
    const context = this.readCombatContext();
    const key = combatContextKey(context);
    if (key !== this.combatKey) {
      this.captureDisabledInputs();
      this.aiming = false;
      this.deps.melee?.abort(); // a seat/context change ends a swing like a weapon switch
    }
    this.combatContext = context;
    this.combatKey = key;
    if (!this.enabled || !this.contextAllowsWeapon()) {
      this.aiming = false;
      this.deps.melee?.abort();
      this.captureDisabledInputs();
      this.inventory.current?.update(now);
      this.emitState(this.inventory.current);

      return;
    }

    this.processWeaponCycle(now);

    const reload = this.controlActive('reload');
    if (reload && !this.held.reload) {
      this.inventory.current?.startReload(now);
    }
    this.held.reload = reload;

    const slot = this.inventory.current;
    slot?.update(now); // complete due reloads
    const gun = slot !== null && isHitscanGun(slot.info);
    this.aiming = this.controlActive('aim') && gun;
    if (gun && this.controlActive('fire') && slot.fire(now) === 'fired') {
      this.acceptedShotSequence += 1;
      this.lastAcceptedShotMs = now;
      this.shoot(slot.info);
    }
    // The melee fire path (fists / MELEE fire type; null = guns or out-of-slice melee):
    // the driver is optional, so an unarmed host behaves exactly as before.
    // AREA_EFFECT (flamethrower / spray / extinguisher): ammunition and cadence only. Native Fire spends clip and total
    // (0x7428A6-0x7428E9), reloads on an empty clip (0x7428FB) and runs FireAreaEffect; no shot/hit event and no 206 here.
    if (slot !== null && isAreaEffectGun(slot.info) && this.controlActive('fire') && slot.fire(now) === 'fired') {
      this.areaShotSequence += 1;
      this.lastAreaShotMs = now;
    }
    this.deps.melee?.update(now, this.controlActive('fire'), meleeArmOfName(slot?.info.name ?? null));
    this.emitState(slot);
  }

  /**
   * The camera ray in GTA Z-up: scene (x, y, z) → GTA (x, −z, y) (the entity root's −90°X display
   * rotation inverted). The origin advances to just in front of the player (the camera trails
   * several units behind), so geometry between camera and player — the wall the camera retracted
   * into — cannot eat the shot; the range budget shrinks by the skipped distance.
   */
  private cameraRay(info: WeaponInfo): { dir: Vec3; maxToi: number; origin: Vec3 } {
    const sceneDir = this.deps.camera.getWorldDirection(this.scratch);
    const spread = (this.aiming ? AIM_SPREAD_SCALE : 1) * spreadRadians(info.accuracy);
    const dir = applySpread([sceneDir.x, -sceneDir.z, sceneDir.y], spread, this.randomFn);

    const camera = this.deps.camera.position;
    let origin: Vec3 = [camera.x, -camera.z, camera.y];
    let skipped = 0;
    if (this.deps.playerViewOf) {
      const feet = this.deps.playerViewOf();
      const along =
        (feet[0] - origin[0]) * dir[0] +
        (feet[1] - origin[1]) * dir[1] +
        (feet[2] + PLAYER_CENTER_HEIGHT - origin[2]) * dir[2];
      skipped = Math.max(0, along - PLAYER_SKIP_BACK);
      origin = pointAlong(origin, dir, skipped);
    }

    return { dir, maxToi: Math.max(1, info.range - skipped), origin };
  }

  /** RPC selection changes may coalesce before update; capture the live seat boundary immediately. */
  private changeSelection(change: () => void): void {
    const previous = this.weaponName;
    const context = this.readCombatContext();
    this.pendingCycle = null; // an explicit selection supersedes a deferred cycle target
    change();
    if (previous !== this.weaponName) this.selectionRevision += 1;
    if (previous !== this.weaponName && context.kind !== 'on-foot') {
      this.captureDisabledInputs();
      this.aiming = false;
    }
  }

  private contextAllowsWeapon(): boolean {
    const context = this.combatContext;
    if (context.kind === 'blocked') return false;
    if (context.kind === 'on-foot') return true;

    return (
      context.weaponName === this.weaponName &&
      isPassengerDriveByWeapon(context.weaponName) &&
      context.origin.every(Number.isFinite) &&
      context.direction.every(Number.isFinite) &&
      Math.abs(Math.hypot(...context.direction) - 1) < 1e-6
    );
  }

  private captureDisabledInputs(): void {
    for (const action of CONTROL_ACTIONS) {
      if (this.deps.input.isActive(action)) {
        this.blockedActions.add(action);
      }
    }
    this.held.nextWeapon = false;
    this.held.prevWeapon = false;
    this.held.reload = false;
    this.pendingCycle = null;
  }

  private controlActive(action: Action): boolean {
    return this.deps.input.isActive(action) && !this.blockedActions.has(action);
  }

  /** Emit the HUD state on the game bus — only when something actually changed. */
  private emitState(slot: null | WeaponSlotState): void {
    const state = this.hudStateOf(slot);
    const key = `${state.aiming}:${state.clip}:${state.name}:${state.reloading}:${state.reserve}`;
    if (key !== this.hudKey) {
      this.hudKey = key;
      this.deps.events.emit('weapon-state', state);
    }
  }

  /** {@link hudState} for an explicit slot (the emit path already resolved it this frame). */
  private hudStateOf(slot: null | WeaponSlotState): WeaponHudState {
    const now = this.nowFn();

    return {
      aiming: this.aiming,
      clip: slot?.clip ?? 0,
      name: slot === null ? null : slot.info.name,
      reloading: slot?.isReloading(now) ?? false,
      reserve: slot?.reserve ?? 0,
    };
  }

  /**
   * Native ProcessWeaponSwitch: E (RIGHT, checked first) / Q (LEFT) edges choose a target from the active
   * slot; the commit waits while the active gun is firing or reloading. Native gates covered: on-foot only
   * and `aim` held with a weapon out (conservative stand-in for lock-on / free-aim).
   */
  private processWeaponCycle(now: number): void {
    const onFoot = this.combatContext.kind === 'on-foot';
    const next = onFoot && this.controlActive('nextWeapon');
    const prev = onFoot && this.controlActive('prevWeapon');
    const direction = next && !this.held.nextWeapon ? 1 : prev && !this.held.prevWeapon ? -1 : 0;
    this.held.nextWeapon = next;
    this.held.prevWeapon = prev;
    const current = this.inventory.current;
    const gun = current !== null && isHitscanGun(current.info);
    if (direction !== 0 && !(gun && this.controlActive('aim'))) {
      this.pendingCycle = { name: this.inventory.cycleTarget(direction) };
    }
    if (this.pendingCycle === null) return;
    if (current !== null && ((gun && this.controlActive('fire')) || current.isReloading(now))) return;
    const { name } = this.pendingCycle;
    this.pendingCycle = null;
    const previous = this.weaponName;
    if (name === null) this.inventory.deselect();
    else this.inventory.select(name);
    if (previous !== this.weaponName) this.selectionRevision += 1;
  }

  private refreshProfiles(type?: number): void {
    const now = this.nowFn();
    for (const name of this.inventory.names) {
      const skillType = weaponSkillType(name);
      if (type !== undefined && skillType !== type) continue;
      const info = lookupWeaponForSkillLevel(
        this.deps.weapons,
        name,
        skillType === null ? undefined : this.skillLevels.get(skillType),
      );
      if (info) this.inventory.slotOf(name)?.setInfo(info, now);
    }
  }

  /** Resolve one shot: camera → GTA ray (with spread), world + target AABBs, nearest wins.
   * Shotgun entity hits additionally aggregate native pellet segments through the target's
   * own narrow phase; one coarse shot event still carries the result (never a pellet fanout). */
  private shoot(info: WeaponInfo): void {
    const context = this.combatContext;
    const ray =
      context.kind === 'passenger'
        ? {
            dir: applySpread([...context.direction], AIM_SPREAD_SCALE * spreadRadians(info.accuracy), this.randomFn),
            maxToi: info.range,
            origin: [...context.origin] as Vec3,
          }
        : this.cameraRay(info);
    this.hits.emit('weaponShot', { dir: ray.dir, origin: ray.origin, weapon: info.name });

    const world = this.deps.physics.raycast(ray.origin, ray.dir, ray.maxToi, this.deps.playerBody);
    const targets = [...this.targets.values()].filter(
      (target) => context.kind !== 'passenger' || !context.excludedTargetIds.includes(target.id),
    );
    const target = nearestTargetHit(ray.origin, ray.dir, ray.maxToi, targets);

    let hit: null | WeaponHit = null;
    if (target !== null && (world === null || target.toi <= world.toi)) {
      const pellets =
        info.fireType === 'INSTANT_HIT' && shotgunPelletCount(info.name) !== null && target.normal !== undefined
          ? aggregateShotgunPellets({
              accuracy: info.accuracy,
              normal: target.normal,
              origin: ray.origin,
              ownerForward: shotgunFallbackAxis(ray.origin, target.point),
              point: target.point,
              random: this.randomFn,
              segmentHit: (from, dir, length) => target.target.raycast?.(from, dir, length) ?? null,
              weapon: info.name,
            })
          : null;
      const count = pellets?.count ?? 1;
      hit = {
        ...(pellets === null
          ? target.bodypart !== undefined
            ? { bodypart: target.bodypart }
            : {}
          : { bodypart: pellets.bodypart ?? target.bodypart }),
        damage: info.damage * count,
        ...(pellets !== null
          ? { pellets: { bodypart: pellets.bodypart, count: pellets.count, total: pellets.total } }
          : {}),
        entity: target.target,
        point: target.point,
        type: target.target.kind,
      };
    } else if (world !== null) {
      hit = {
        ...(world.authored === undefined ? {} : { authored: world.authored }),
        ...(world.body === undefined ? {} : { body: world.body }),
        point: world.point,
        type: 'world',
      };
    }
    if (hit !== null) {
      this.hits.emit('weaponHit', { dir: ray.dir, hit, origin: ray.origin, weapon: info.name });
    }
  }
}

/** Perturb a unit direction within a cone of `spreadRad` (small-angle; randomness injectable). */
function applySpread(dir: Vec3, spreadRad: number, random: () => number): Vec3 {
  if (spreadRad <= 0) {
    return dir;
  }
  const helper: Vec3 = Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]; // GTA up, unless dir is near it
  const u = normalize(cross(dir, helper));
  const v = cross(dir, u);
  const deviation = spreadRad * random();
  const azimuth = 2 * Math.PI * random();

  return normalize([
    dir[0] + (u[0] * Math.cos(azimuth) + v[0] * Math.sin(azimuth)) * deviation,
    dir[1] + (u[1] * Math.cos(azimuth) + v[1] * Math.sin(azimuth)) * deviation,
    dir[2] + (u[2] * Math.cos(azimuth) + v[2] * Math.sin(azimuth)) * deviation,
  ]);
}

function cross(a: readonly [number, number, number], b: readonly [number, number, number]): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Flamethrower, spray can and extinguisher rows: the only AREA_EFFECT fire type; CAMERA is not consumed locally. */
function isAreaEffectGun(info: WeaponInfo): boolean {
  return info.fireType === 'AREA_EFFECT';
}

/**
 * The only weapons the engine fires: instant-hit guns. Melee, thrown, area-effect, camera and `USE` rows can be
 * held, listed and synced but never aim, shoot or damage (no native swing/projectile/effect model exists here).
 */
function isHitscanGun(info: WeaponInfo): boolean {
  return info.fireType === 'INSTANT_HIT';
}

function normalize(v: readonly [number, number, number]): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;

  return [v[0] / length, v[1] / length, v[2] / length];
}

/** Shot cone half-angle for an accuracy scalar (weapon.dat column R: 0.5–2, higher = tighter). */
function spreadRadians(accuracy: number): number {
  return Math.min(MAX_SPREAD_RAD, Math.max(MIN_SPREAD_RAD, BASE_SPREAD_RAD / Math.max(0.1, accuracy)));
}
