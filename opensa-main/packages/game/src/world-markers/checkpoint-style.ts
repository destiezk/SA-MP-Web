import type { ServerCheckpoint, ServerRaceCheckpoint } from './types';

/** The classic SA-MP normal-checkpoint red. */
export const CHECKPOINT_COLOR = 0xe03428;
/** Race checkpoints render yellow in vanilla. */
export const RACE_CHECKPOINT_COLOR = 0xe0c534;
/** Marker cylinder height (world m) — vanilla's beam is roughly this tall. */
export const CHECKPOINT_HEIGHT = 3;
/** Stand-in marker opacity. */
export const CHECKPOINT_ALPHA = 0.35;

/** The cylinder a checkpoint renders as (GTA Z-up; `size` is the RADIUS). */
export interface CheckpointCylinder {
  centerX: number;
  centerY: number;
  centerZ: number;
  radius: number;
}

/** Normal checkpoint (RPC 107): red cylinder centred ON the position. */
export function checkpointCylinderOf(checkpoint: ServerCheckpoint): CheckpointCylinder {
  return cylinderAt(checkpoint);
}

/** Marker colour for a race checkpoint type (1 = finish in vanilla; all yellow at v1, so `type` is unused for now). */
export function raceCheckpointColor(type: number): number {
  void type; // per-type colours/arrows are the deferred race-checkpoint polish

  return RACE_CHECKPOINT_COLOR;
}

/** Race checkpoint (RPC 38): same cylinder, yellow (v1 ignores the arrow shapes per type). */
export function raceCheckpointCylinderOf(checkpoint: ServerRaceCheckpoint): CheckpointCylinder {
  return cylinderAt(checkpoint);
}

/** The cylinder both kinds share: centred on the wire position, `size` is the RADIUS. */
function cylinderAt(checkpoint: { position: { x: number; y: number; z: number }; size: number }): CheckpointCylinder {
  return {
    centerX: checkpoint.position.x,
    centerY: checkpoint.position.y,
    centerZ: checkpoint.position.z + CHECKPOINT_HEIGHT / 2,
    radius: checkpoint.size,
  };
}
