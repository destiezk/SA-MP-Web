import type { Object3D } from 'three';

import { DoubleSide, Group, Mesh, MeshBasicMaterial, PlaneGeometry } from 'three';

import type { System } from '../core/system';
import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { ServerGangZone } from './types';

import { ZONE_ALPHA, ZONE_HEIGHT_ABOVE_PLAYER, zoneColorAt, zoneQuadOf, zoneVisible } from './gangzone-style';

/** Everything the gang-zone world needs from the host app. */
export interface GangZoneDeps {
  /** Root for server entities (native GTA Z-up; `game.getEntityRoot()`). */
  entityRoot: Object3D;
  /** Wall clock in ms for the flash cadence (defaults to `performance.now`). */
  now?: (() => number) | null;
  /** The LOCAL player's GTA Z-up position (the quad rides its altitude). */
  playerPosition: () => Vec3;
}

interface ZoneEntry {
  material: MeshBasicMaterial;
  mesh: Mesh<PlaneGeometry, MeshBasicMaterial>;
  zone: ServerGangZone;
}

/**
 * Renders server gang zones (RPC 108/120/121/85): a translucent tinted ground
 * quad over each zone's [Min, Max] rectangle — the world-space stand-in for
 * vanilla's radar-only zones (we have no radar yet, O3). The wire carries no
 * Z, so the quad rides the local player's altitude + a fixed lift; flashing
 * zones alternate base/flash colours at the client (see {@link zoneColorAt}).
 * Fits the game loop's `System` interface.
 */
export class GangZoneSystem implements System {
  readonly name = 'server-gang-zones';

  private readonly entries = new Map<number, ZoneEntry>();
  private readonly root = new Group();
  private readonly now: () => number;
  private readonly deps: GangZoneDeps;

  constructor(deps: GangZoneDeps) {
    this.deps = deps;
    this.now = deps.now ?? ((): number => performance.now());
    deps.entityRoot.add(this.root);
  }

  /** RPC 108 relayed (re-sent ids replace the quad). */
  show(zone: ServerGangZone): void {
    this.hide(zone.ID);
    const quad = zoneQuadOf(zone);
    const geometry = new PlaneGeometry(quad.width, quad.depth);
    const material = new MeshBasicMaterial({
      color: zoneColorAt(zone, this.now()),
      depthWrite: false,
      opacity: ZONE_ALPHA,
      side: DoubleSide,
      transparent: true,
    });
    const mesh = new Mesh(geometry, material);
    mesh.position.set(quad.centerX, quad.centerY, 0); // z rides the player in update()
    this.root.add(mesh);
    this.entries.set(zone.ID, { material, mesh, zone });
  }

  /** RPC 120 relayed (unknown ids are a no-op). */
  hide(zoneId: number): void {
    const entry = this.entries.get(zoneId);
    if (entry === undefined) {
      return;
    }
    this.entries.delete(zoneId);
    this.root.remove(entry.mesh);
    entry.mesh.geometry.dispose();
    entry.material.dispose();
  }

  /** Replace a zone's tracked state without rebuilding (flash start/stop). */
  updateZone(zone: ServerGangZone): void {
    const entry = this.entries.get(zone.ID);
    if (entry !== undefined) {
      entry.zone = zone;
    }
  }

  /** Remove every zone (disconnect teardown). */
  /** Remove every zone but keep the system mounted (disconnect reset — the root stays). */
  clear(): void {
    for (const id of [...this.entries.keys()]) {
      this.hide(id);
    }
  }

  dispose(): void {
    this.clear();
    this.deps.entityRoot.remove(this.root);
  }

  update(): void {
    const [px, py, pz] = this.deps.playerPosition();
    const now = this.now();
    for (const entry of this.entries.values()) {
      // Unconditional: zoneColorAt holds the base colour while not flashing,
      // so a stopFlash also restores the material (not just halting changes).
      entry.material.color.setHex(zoneColorAt(entry.zone, now));
      entry.mesh.position.z = pz + ZONE_HEIGHT_ABOVE_PLAYER;
      entry.mesh.visible = zoneVisible(entry.zone, { x: px, y: py });
    }
  }
}
