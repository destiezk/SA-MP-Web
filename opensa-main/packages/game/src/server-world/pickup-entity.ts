import { BoxGeometry, Group, Mesh, MeshStandardMaterial, type Object3D } from 'three';

/** Stand-in cube edge (GTA units) — pickup-sized, well below a ped's height. */
export const PICKUP_MARKER_SIZE = 0.45;
/** Spin rate about the GTA up axis (+Z): half a turn per second. */
export const PICKUP_SPIN_RAD_PER_S = Math.PI;
/** Gentle bob along +Z: this high and this fast. */
export const PICKUP_BOB_AMPLITUDE = 0.12;
export const PICKUP_BOB_PERIOD_S = 2;

/**
 * One server pickup, spinning and bobbing at its spawn position. GTA pickups are the pickup MODEL
 * (health heart, armour vest, info sign, a weapon, …) rotating about +Z; the real model is attached
 * through {@link attachModel} once the host's model loader resolves it. Until then — and permanently
 * when the loader cannot supply the model (JUDGEMENT, not native: e.g. 38 of the weapon models 321-372 have no
 * dff in the served build) — a small, LIT, muted-tint cube stands in for it. It used to be an unlit diamond with
 * a light tint that the scene's tone mapping clipped to opaque white (visuals-3-2026-10-23 (historical report, removed)).
 *
 * The wrapper lives in native GTA Z-up space at the spawn position so its placement stays queryable;
 * the inner `spin` group does the rotation/bob, and carries either the marker or the model.
 */
export class PickupEntity {
  readonly wrapper = new Group();

  private readonly marker: Mesh<BoxGeometry, MeshStandardMaterial>;
  private model: null | Object3D = null;
  private readonly spawnedAtMs: number;
  private readonly spin = new Group();

  constructor(pickupId: number, position: { x: number; y: number; z: number }, tint: number, nowMs: number) {
    this.wrapper.name = `ServerPickup:${pickupId}`;
    this.wrapper.position.set(position.x, position.y, position.z);
    this.spawnedAtMs = nowMs;
    this.spin.name = 'ServerPickupSpin';
    // Lit like the model slots beside it (it follows the scene's day/night light), never emissive.
    this.marker = new Mesh(
      new BoxGeometry(PICKUP_MARKER_SIZE, PICKUP_MARKER_SIZE, PICKUP_MARKER_SIZE),
      new MeshStandardMaterial({ color: tint, metalness: 0, roughness: 0.85 }),
    );
    this.marker.name = 'ServerPickupMarker';
    this.spin.add(this.marker);
    this.wrapper.add(this.spin);
  }

  /**
   * Swap the stand-in cube for the real pickup model (a loader clone: its geometry/materials are shared with
   * every other instance, so they are never disposed here). Returns false when a model is already shown.
   */
  attachModel(model: Object3D): boolean {
    if (this.model !== null) {
      return false;
    }
    this.disposeMarker();
    this.model = model;
    this.spin.add(model);

    return true;
  }

  dispose(): void {
    this.wrapper.removeFromParent();
    if (this.model !== null) {
      this.spin.remove(this.model); // borrowed clone — shared resources stay with the loader
      this.model = null;
    }
    this.disposeMarker();
  }

  /** Whether the real model (not the stand-in cube) is what this pickup shows. */
  hasModel(): boolean {
    return this.model !== null;
  }

  /** The marker's current spin/bob pose — deterministic from the spawn time. */
  markerPose(): { bobZ: number; spinZ: number } {
    return { bobZ: this.spin.position.z, spinZ: this.spin.rotation.z };
  }

  /** Show or hide the stand-in cube (hidden while a model load is pending, shown if it fails). */
  setMarkerVisible(visible: boolean): void {
    this.marker.visible = visible;
  }

  update(nowMs: number): void {
    const elapsedS = Math.max(0, (nowMs - this.spawnedAtMs) / 1000);
    this.spin.rotation.z = PICKUP_SPIN_RAD_PER_S * elapsedS;
    this.spin.position.z = PICKUP_BOB_AMPLITUDE * Math.sin((2 * Math.PI * elapsedS) / PICKUP_BOB_PERIOD_S);
  }

  private disposeMarker(): void {
    if (this.marker.parent !== null) {
      this.marker.removeFromParent();
      this.marker.geometry.dispose();
      this.marker.material.dispose();
    }
  }
}
