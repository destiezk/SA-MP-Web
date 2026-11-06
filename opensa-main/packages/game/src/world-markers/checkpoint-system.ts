import type { Object3D } from 'three';

import { CylinderGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial } from 'three';

import type { System } from '../core/system';
import type { ServerCheckpoint, ServerRaceCheckpoint } from './types';

import {
  CHECKPOINT_ALPHA,
  CHECKPOINT_COLOR,
  CHECKPOINT_HEIGHT,
  checkpointCylinderOf,
  raceCheckpointColor,
  raceCheckpointCylinderOf,
} from './checkpoint-style';

/** Everything the checkpoint world needs from the host app. */
export interface CheckpointDeps {
  /** Root for server entities (native GTA Z-up; `game.getEntityRoot()`). */
  entityRoot: Object3D;
}

interface CheckpointEntry {
  material: MeshBasicMaterial;
  mesh: Mesh<CylinderGeometry, MeshBasicMaterial>;
}

/**
 * Renders the server's checkpoints (RPC 107/37/38/39): the classic
 * translucent marker cylinder — red for normal checkpoints, yellow for race
 * checkpoints (v1 ignores the per-type arrow shapes) — centred on the wire
 * position with the RPC `size` as its RADIUS. One of each kind at a time,
 * like the server state. ENTRY DETECTION IS SERVER-SIDE (open.mp polls our
 * synced position against the radius), so nothing here reports anything —
 * rendering is the client's whole job.
 */
export class CheckpointSystem implements System {
  readonly name = 'server-checkpoints';

  private checkpoint: CheckpointEntry | null = null;
  private raceCheckpoint: CheckpointEntry | null = null;
  private readonly root = new Group();
  private readonly deps: CheckpointDeps;

  constructor(deps: CheckpointDeps) {
    this.deps = deps;
    deps.entityRoot.add(this.root);
  }

  /** RPC 107 relayed (replaces any previous normal checkpoint). */
  setCheckpoint(checkpoint: ServerCheckpoint): void {
    this.disableCheckpoint();
    const cylinder = checkpointCylinderOf(checkpoint);
    this.checkpoint = this.buildCylinder(cylinder, CHECKPOINT_COLOR);
  }

  /** RPC 37 relayed. */
  disableCheckpoint(): void {
    this.remove(this.checkpoint);
    this.checkpoint = null;
  }

  /** RPC 38 relayed (replaces any previous race checkpoint). */
  setRaceCheckpoint(checkpoint: ServerRaceCheckpoint): void {
    this.disableRaceCheckpoint();
    const cylinder = raceCheckpointCylinderOf(checkpoint);
    this.raceCheckpoint = this.buildCylinder(cylinder, raceCheckpointColor(checkpoint.type));
  }

  /** RPC 39 relayed. */
  disableRaceCheckpoint(): void {
    this.remove(this.raceCheckpoint);
    this.raceCheckpoint = null;
  }

  /** Remove both (disconnect teardown). */
  /** Remove both checkpoints but keep the system mounted (disconnect reset — the root stays). */
  clear(): void {
    this.disableCheckpoint();
    this.disableRaceCheckpoint();
  }

  dispose(): void {
    this.clear();
    this.deps.entityRoot.remove(this.root);
  }

  update(): void {
    /* static markers — the cylinder is placed once at set time */
  }

  private buildCylinder(
    cylinder: { centerX: number; centerY: number; centerZ: number; radius: number },
    color: number,
  ): CheckpointEntry {
    const geometry = new CylinderGeometry(cylinder.radius, cylinder.radius, CHECKPOINT_HEIGHT, 20, 1, true);
    const material = new MeshBasicMaterial({
      color,
      depthWrite: false,
      opacity: CHECKPOINT_ALPHA,
      side: DoubleSide,
      transparent: true,
    });
    const mesh = new Mesh(geometry, material);
    // CylinderGeometry is Y-up; the entity root is GTA Z-up — stand it upright.
    mesh.rotation.x = Math.PI / 2;
    mesh.position.set(cylinder.centerX, cylinder.centerY, cylinder.centerZ);
    this.root.add(mesh);

    return { material, mesh };
  }

  private remove(entry: CheckpointEntry | null): void {
    if (entry === null) {
      return;
    }
    this.root.remove(entry.mesh);
    entry.mesh.geometry.dispose();
    entry.material.dispose();
  }
}
