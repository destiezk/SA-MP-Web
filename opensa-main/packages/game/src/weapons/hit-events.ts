import type { AuthoredColliderHit } from '../interfaces/collider.interface';
import type { Vec3 } from '../interfaces/world-adapter.interface';

import { EventBus } from '../events/event-bus';

/**
 * The weapons → world seam (dependency direction: weapons only EMITS). Everything bullets can
 * affect — debug dummies today, remote players and vehicles when MP lands — registers a target
 * (geometry only) with the weapon system and subscribes to the bus; damage application belongs to
 * the subscriber, never to the weapons module. This is also the surface future netcode consumes:
 * a SA-MP bullet-sync (packet 206) sender turns each `weaponShot`/`weaponHit` into the packet's
 * origin/target vectors. All coordinates are native GTA Z-up (the space remote entities and the
 * protocol use), not scene space.
 */

/** SA-MP/GTA ped piece IDs, carried by damage reports without imposing damage multipliers. */
export type SampBodyPart = 3 | 4 | 5 | 6 | 7 | 8 | 9;

/** The public weapons event bus (a plain typed {@link EventBus}). */
export type WeaponEventBus = EventBus<WeaponEvents>;

/** Event map for {@link createWeaponEventBus}. */
export interface WeaponEvents {
  weaponHit: WeaponHitEvent;
  weaponShot: WeaponShotEvent;
}

/** What a fired round actually hit. */
export type WeaponHit =
  | {
      readonly authored?: AuthoredColliderHit | null;
      readonly body?: number;
      readonly point: Vec3;
      readonly type: 'world';
    }
  | {
      readonly bodypart?: SampBodyPart;
      readonly damage: number;
      readonly entity: WeaponHitTarget;
      readonly pellets?: WeaponPelletAggregate;
      readonly point: Vec3;
      readonly type: 'ped';
    }
  | { readonly damage: number; readonly entity: WeaponHitTarget; readonly point: Vec3; readonly type: 'vehicle' };

/** A round that resolved against the world or a registered target. */
export interface WeaponHitEvent extends WeaponShotEvent {
  readonly hit: WeaponHit;
}

/** A thing bullets can hit: identity plus detailed geometry or an ordinary AABB. No damage policy. */
export interface WeaponHitTarget {
  /** AABB center in GTA Z-up, read live at shot time (targets move). */
  center(): Vec3;
  /** AABB half extents in GTA Z-up (a standing ped ≈ `[0.35, 0.35, 0.9]`). */
  readonly halfExtents: Vec3;
  /** Opaque id, unique across ALL registered targets (dummies, remote players, vehicles …). */
  readonly id: number;
  /** What kind of entity this is — the hit event's discriminator. */
  readonly kind: 'ped' | 'vehicle';
  /** Optional authored/animated narrow phase, replacing the AABB entirely. Null is a genuine miss.
   * Direction is normalized and maxToi is a distance; a rigged limb outside the standing AABB can hit.
   */
  raycast?(origin: Vec3, direction: Vec3, maxToi: number): null | WeaponTargetRayHit;
}

/** Native shotgun aggregation of one trigger: collided pellets and the last successful part. */
export interface WeaponPelletAggregate {
  readonly bodypart: null | SampBodyPart;
  readonly count: number;
  readonly total: number;
}

/** Every fired round (hit or miss) — what an outgoing bullet-sync packet needs. */
export interface WeaponShotEvent {
  /** Ray direction (GTA Z-up, normalized, spread already applied). */
  readonly dir: Vec3;
  /** Ray origin (GTA Z-up). */
  readonly origin: Vec3;
  /** weaponType token (`PISTOL` …). */
  readonly weapon: string;
}

/** A target's detailed geometric query; distances and points are native GTA Z-up. */
export interface WeaponTargetRayHit {
  readonly bodypart?: SampBodyPart;
  /** Unit outward normal at the hit (set by authored sphere geometry when available). */
  readonly normal?: Vec3;
  readonly point: Vec3;
  readonly toi: number;
}

/** Create the weapons event bus the system emits on and the world subscribes to. */
export function createWeaponEventBus(): WeaponEventBus {
  return new EventBus();
}
