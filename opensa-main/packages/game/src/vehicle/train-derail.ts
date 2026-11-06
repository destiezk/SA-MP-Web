import type { TrainRailBody } from './train-rail-body';
import type { TrainTrack } from './train-track';

/**
 * Derailment and boarding rules of a player-controlled train.
 *
 * Native evidence (gta_sa.exe SHA-256 a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26,
 * read only, never executed): CTrain::ProcessControl derail block VA [0x6f8c41, 0x6f8e25), 484 raw bytes,
 * SHA-256 47c1ffd3a6dedc9e2c51f014469df4821519cdba526a0315fe44dd2892a5cae3. It runs only when the
 * entity status byte test at 0x6f8c2d..0x6f8c41 reports STATUS_PLAYER (0), after the rail distance
 * was advanced, and it:
 *  1. compares |m_fTrainSpeed| (0x5a4) with the float at 0x8d4944 (bytes 0000803f = 1.0,
 *     SHA-256 e00e5eb9444182f352323374ef4e08ebcb784725fdd4fd612d7730540b3e0c8c); derail only if strictly greater;
 *  2. takes m_nNodeIndex (uint16 at 0x5a0, the node of the PREVIOUS frame's distance) and the two
 *     previous nodes, forms (node - prev) and (prev - prev2) with the accessor 0x6f5440, normalises both
 *     (0x59c910) and dots them in 3D; derail only if the dot is below the float at 0x8d4940
 *     (bytes dbf97e3f = 0.996f, SHA-256 2633a34f99c9b4d2882344e348d7c2576bb63685c230d3582df5c76fd3ad9de4);
 *  3. walks the carriage list (next pointer 0x5d4) calling CTrain::IsInTunnel (0x6f6320); any hit cancels;
 *  4. otherwise, for every carriage, clears bits in the physical flags dword at 0x40 (mask 0xfffdfffb),
 *     sets bNotOnARailRoad (byte 0x5b9 bit 0) and calls vtable slot 4, then CPhysical::ProcessControl (0x5485e0).
 * gta-reversed Train.cpp CTrain::ProcessControl reads the same conditions.
 *
 * Boarding: CTaskComplexEnterCar::CreateFirstSubTask 0x643adc..0x643af7 tests vehicle type 6 (train) and
 * bNotOnARailRoad (0x5b9 bit 0) and finishes the task, so a derailed train cannot be entered.
 *
 * Not ported: the rigid-body behaviour after derailment, and IsInTunnel's world probe (the caller supplies it).
 */
export const TRAIN_DERAIL_MIN_SPEED = 1.0;
export const TRAIN_DERAIL_MAX_TURN_DOT = Math.fround(0.996);

function assertNodeIndex(track: TrainTrack, nodeIndex: number): void {
  if (!Number.isInteger(nodeIndex) || nodeIndex < 0 || nodeIndex >= track.nodes.length) {
    throw new Error('Invalid train node index');
  }
}

/** The node whose segment contains the rail distance (same scan as trainTrackPosition). The native uses
 * m_nNodeIndex from before the frame's node-advance loop, so pass the distance from BEFORE the step. */
export function trainNodeIndexAt(track: TrainTrack, railDistance: number): number {
  if (!Number.isFinite(railDistance) || !(track.totalDistance > 0)) throw new Error('Invalid rail distance');
  const d = ((railDistance % track.totalDistance) + track.totalDistance) % track.totalDistance;
  let i = 0;
  while (i + 1 < track.nodes.length && track.nodes[i + 1].distance < d) i += 1;
  return i;
}

/** Dot product of the normalised segments (node - prev) and (prev - prev2). Null when either has zero
 * length [JUDGEMENT: native normalise of a zero vector is not evidenced]. At indices 0 and 1 the native
 * reads node [count], one past the array; this wraps to the closed loop instead [JUDGEMENT]. */
export function trainTurnDot(track: TrainTrack, nodeIndex: number): number | null {
  assertNodeIndex(track, nodeIndex);
  const n = track.nodes.length;
  const prev = (nodeIndex - 1 + n) % n;
  const prev2 = (prev - 1 + n) % n;
  const a = track.nodes[nodeIndex].position;
  const b = track.nodes[prev].position;
  const c = track.nodes[prev2].position;
  const v1 = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const v2 = [b[0] - c[0], b[1] - c[1], b[2] - c[2]];
  const m1 = Math.hypot(v1[0], v1[1], v1[2]);
  const m2 = Math.hypot(v2[0], v2[1], v2[2]);
  if (m1 === 0 || m2 === 0) return null;
  return (v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2]) / (m1 * m2);
}

export interface TrainDerailInput {
  track: TrainTrack;
  /** Node of the previous frame's rail distance (see {@link trainNodeIndexAt}). */
  nodeIndex: number;
  /** Signed rail speed after this frame's update, native metres per 1/50 s. */
  speed: number;
  /** Native STATUS_PLAYER: the train is driven by a player. Autopilot trains never derail here. */
  playerControlled: boolean;
  /** Any carriage of the train is under cover (CTrain::IsInTunnel). */
  anyCarriageInTunnel: boolean;
}

export function trainDerails(input: TrainDerailInput): boolean {
  if (!Number.isFinite(input.speed)) throw new Error('Invalid train speed');
  assertNodeIndex(input.track, input.nodeIndex);
  if (!input.playerControlled) return false;
  if (!(Math.abs(input.speed) > TRAIN_DERAIL_MIN_SPEED)) return false;
  const dot = trainTurnDot(input.track, input.nodeIndex);
  if (dot === null || !(dot < TRAIN_DERAIL_MAX_TURN_DOT)) return false;
  return !input.anyCarriageInTunnel;
}

/** CTaskComplexEnterCar refuses a train whose bNotOnARailRoad flag is set. */
export function trainBoardingAllowed(train: { derailed: boolean }): boolean {
  return !train.derailed;
}

/** Per-frame check around a rail step: the node comes from the distance BEFORE the step, the speed from
 * the state AFTER it, as in ProcessControl. */
export function trainDerailsAfterStep(
  track: TrainTrack,
  before: TrainRailBody,
  after: TrainRailBody,
  context: { playerControlled: boolean; anyCarriageInTunnel: boolean },
): boolean {
  return trainDerails({
    track,
    nodeIndex: trainNodeIndexAt(track, before.state.distance),
    speed: after.state.speed,
    ...context,
  });
}
