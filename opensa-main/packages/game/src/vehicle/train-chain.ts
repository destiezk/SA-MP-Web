import type { TrainRailBody } from './train-rail-body';
import { trainRailBodyPose } from './train-rail-body';
import type { TrainRailState } from './train-dynamics';
import type { TrainTrack } from './train-track';

/**
 * Locomotive-plus-carriage chain placement.
 *
 * Native evidence (gta_sa.exe SHA-256 a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26,
 * read only):
 *  - CTrain::CreateMissionTrain tail VA [0x6f7715, 0x6f78f0), 475 raw bytes, SHA-256
 *    fa5887a1ba4daab1bba369e22497f106b58c574ce4e671ae6308efc5ca5e7415, within CreateMissionTrain
 *    [0x6f7550, 0x6f78f2) SHA-256 e36c6fa56a40b7bc3049c7cc8130460c14f1c75fd4264f38bca54a516da57fa7.
 *    The locomotive gets m_fLength (+0x5ac) = 0. A carriage gets m_fLength = -L(this) when the clockwise
 *    argument is set (0x6f7731..0x6f7749), otherwise +L(previous element) (0x6f775d..0x6f7771), where
 *    L = COL bounding box max.y - min.y (loads of +0x10 and +0x4 of the colmodel box).
 *    m_pPrevCarriage is +0x5d0, m_pNextCarriage +0x5d4.
 *  - CTrain::ProcessControl non-front branch VA [0x6f8e25, 0x6f8e7b), 86 raw bytes, SHA-256
 *    7fc3412b017b493632d9aa95545f800781c4499524095f2fd28773991ec68692: with a previous carriage the
 *    speed (+0x5a4) is copied and the rail distance (+0x5a8) = previous distance + m_fLength (+0x5ac).
 *  - The locomotive's force divisor uses carriages pulled + 3 (train-dynamics.ts), counted by
 *    CTrain::FindNumCarriagesPulled (follows m_pNextCarriage; gta-reversed Train.cpp:212).
 * The wrap of out-of-range distances follows the correction loops in ProcessControl (gta-reversed Train.cpp).
 *
 * Not established: which server vehicles form a chain. The dossier's samp.dll note only says models
 * 569/570 attach to the previously created train; the stream-in order on a web client is not specified.
 * Callers must pass an explicit, ordered chain.
 */
export interface TrainChainPart {
  length: number;
  height: number;
}

/** COL bounding box Y extent (max.y - min.y). */
export function trainCarriageLength(bounds: { min: readonly [number, number, number]; max: readonly [number, number, number] }): number {
  const length = bounds.max[1] - bounds.min[1];
  if (!Number.isFinite(length) || length <= 0) throw new Error('Invalid train carriage length');
  return length;
}

/** Rail distance of each chain element; index 0 is the locomotive. `lengths` are the elements' own lengths. */
export function trainChainDistances(
  headDistance: number,
  lengths: readonly number[],
  clockwise: boolean,
  totalDistance: number,
): number[] {
  if (!Number.isFinite(headDistance) || !(totalDistance > 0) || !Number.isFinite(totalDistance)) {
    throw new Error('Invalid train chain input');
  }
  if (lengths.length === 0 || lengths.some((l) => !Number.isFinite(l) || l <= 0)) throw new Error('Invalid train chain input');
  const wrap = (d: number): number => ((d % totalDistance) + totalDistance) % totalDistance;
  const result = [wrap(headDistance)];
  let distance = headDistance;
  for (let k = 1; k < lengths.length; k += 1) {
    distance += clockwise ? -lengths[k] : lengths[k - 1];
    result.push(wrap(distance));
  }
  return result;
}

/** Poses of the whole chain from the locomotive's rail state. Null if any element is degenerate. */
export function trainChainPoses(
  track: TrainTrack,
  head: TrainRailState,
  parts: readonly TrainChainPart[],
  clockwise: boolean,
): (TrainRailBody | null)[] | null {
  let distances: number[];
  try {
    distances = trainChainDistances(head.distance, parts.map((p) => p.length), clockwise, track.totalDistance);
  } catch {
    return null;
  }
  const poses: TrainRailBody[] = [];
  for (let k = 0; k < parts.length; k += 1) {
    const pose = trainRailBodyPose(track, { speed: head.speed, distance: distances[k] }, parts[k].length, parts[k].height, clockwise);
    if (pose === null) return null;
    poses.push(pose);
  }
  return poses;
}
