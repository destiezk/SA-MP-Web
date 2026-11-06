import type { Object3D } from 'three';

import type { System } from '../core/system';
import type { ServerPickup } from './types';

import { PickupEntity } from './pickup-entity';

/** Well-known SA pickup model ids (health heart, armour shield, money bag/bill). */
const HEALTH_MODELS = new Set([1240]);
const ARMOUR_MODELS = new Set([1242]);
const MONEY_MODELS = new Set([1212, 1274]);
/** Weapon pickup object ids (brass knuckles 331 through satchel 372). */
const FIRST_WEAPON_MODEL = 331;
const LAST_WEAPON_MODEL = 372;

/**
 * Muted tints for the LIT stand-in cube (JUDGEMENT): every channel stays well below 0xb0 so the lit result is
 * never clipped to white by the tone mapping (the old unlit 0xcfcfcf / 0xb9c0c9 / 0xe04b3f markers were).
 */
const TINT_HEALTH = 0x9c3a32;
const TINT_ARMOUR = 0x2f5f9e;
const TINT_MONEY = 0x2f8a45;
/** One neutral steel tone for every weapon model — per-model hues are noise at v1. */
const TINT_WEAPON = 0x6f7680;
const TINT_DEFAULT = 0x8a8578;

/** Everything the pickup world needs from the host app. */
export interface PickupsDeps {
  /** Root for server entities (native GTA Z-up; `game.getEntityRoot()`). */
  entityRoot: Object3D;
  /**
   * On-demand pickup model by SA model id — the same numeric-IDE loader the server objects use
   * (`adapter.objectModelLoader()`): each call resolves a fresh clone in native Z-up. Omitted/null =
   * no seam: every pickup keeps the tinted stand-in cube. An unknown id or a missing dff/txd rejects and
   * that pickup keeps its cube (another model is never substituted).
   */
  loadModel?: ((modelId: number) => Promise<Object3D>) | null;
  /** Wall clock in ms for the spin/bob phases (defaults to `performance.now`). */
  now: (() => number) | null;
}

/**
 * Renders server pickups (RPC 95/63): GTA's pickup model (RPC 95 `Model` → the packed IDE catalog)
 * spinning and gently bobbing at each spawn position. While the model loads nothing is drawn; if it
 * cannot be loaded (no loader seam, unknown id, dff/txd absent from the build) the pickup keeps a
 * tinted, lit stand-in cube so it stays visible and walkable-to. The session layer relays decoded RPCs straight
 * into {@link spawn}/{@link despawn}. Fits the game loop's `System` interface (`update` per frame).
 *
 * `Type` (the SA `ePickupType`) never changes the look: every active type renders its model
 * (gta-reversed `Pickup.cpp`/`Pickups.cpp`; only mines, money and a few property/shop types add
 * effects that are not reproduced here — see render-artifacts-2026-10-23 (historical report, removed)).
 */
export class PickupsSystem implements System {
  readonly name = 'server-pickups';

  private readonly entities = new Map<number, PickupEntity>();
  /** Model ids whose load already failed — later pickups of that model skip straight to the stand-in cube (no retry storm). */
  private readonly failedModels = new Set<number>();
  private readonly now: () => number;

  constructor(private readonly deps: PickupsDeps) {
    this.now = deps.now ?? ((): number => performance.now());
  }

  /** RPC 63 PlayerDestroyPickup relayed (unknown ids are a no-op). */
  despawn(pickupId: number): void {
    const entity = this.entities.get(pickupId);
    if (entity === undefined) {
      return;
    }
    this.entities.delete(pickupId);
    entity.dispose();
  }

  /** Remove every pickup (disconnect teardown). */
  dispose(): void {
    for (const entity of this.entities.values()) {
      entity.dispose();
    }
    this.entities.clear();
  }

  /** The marker pose of a pickup (null when not spawned). */
  markerPoseOf(pickupId: number): null | { bobZ: number; spinZ: number } {
    return this.entities.get(pickupId)?.markerPose() ?? null;
  }

  /** Whether a pickup currently shows its real model rather than the stand-in cube (null when not spawned). */
  modelShownOf(pickupId: number): boolean | null {
    return this.entities.get(pickupId)?.hasModel() ?? null;
  }

  /** RPC 95 PlayerCreatePickup relayed (re-sent ids replace the previous marker). */
  spawn(pickup: ServerPickup): void {
    this.despawn(pickup.PickupID);
    const entity = new PickupEntity(pickup.PickupID, pickup.Position, pickupTintOf(pickup), this.now());
    this.deps.entityRoot.add(entity.wrapper);
    this.entities.set(pickup.PickupID, entity);
    this.loadModelFor(pickup.PickupID, pickup.Model, entity);
  }

  update(): void {
    const nowMs = this.now();
    for (const entity of this.entities.values()) {
      entity.update(nowMs);
    }
  }

  /** Resolve the pickup's model; the cube is hidden only while a load can still succeed. */
  private loadModelFor(pickupId: number, modelId: number, entity: PickupEntity): void {
    const load = this.deps.loadModel;
    if (load === undefined || load === null || this.failedModels.has(modelId)) {
      return;
    }
    entity.setMarkerVisible(false);
    let pending: Promise<Object3D>;
    try {
      pending = load(modelId);
    } catch (error) {
      pending = Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    void pending.then(
      (model) => {
        // A despawn or an id re-send while the load was in flight made this entity stale: the clone
        // is simply dropped (its resources are shared with the loader's cache).
        if (this.entities.get(pickupId) === entity) {
          entity.attachModel(model);
        }
      },
      () => {
        this.failedModels.add(modelId);
        if (this.entities.get(pickupId) === entity) {
          entity.setMarkerVisible(true);
        }
      },
    );
  }
}

/**
 * The stand-in cube tint for a pickup: red for health, blue for armour, green for
 * money, steel for weapon models, neutral otherwise (the `Type` field tunes
 * respawn behaviour, not appearance — the model id decides what it is).
 */
export function pickupTintOf(pickup: Pick<ServerPickup, 'Model' | 'Type'>): number {
  if (HEALTH_MODELS.has(pickup.Model)) {
    return TINT_HEALTH;
  }
  if (ARMOUR_MODELS.has(pickup.Model)) {
    return TINT_ARMOUR;
  }
  if (MONEY_MODELS.has(pickup.Model)) {
    return TINT_MONEY;
  }
  if (pickup.Model >= FIRST_WEAPON_MODEL && pickup.Model <= LAST_WEAPON_MODEL) {
    return TINT_WEAPON;
  }

  return TINT_DEFAULT;
}
