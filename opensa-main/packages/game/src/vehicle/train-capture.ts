import type { TrainTrack } from './train-track';
import { trainSpeedFromWire } from './train-wire';

/**
 * Rail speed of a train that is taken over while already moving.
 *
 * Native evidence (gta_sa.exe SHA-256 a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26,
 * read only): the tail of CTrain::FindPositionOnTrackFromCoors, VA [0x6f6ff6, 0x6f7085), 143 raw bytes,
 * SHA-256 1eeadbbc7d7f0b73b7799e0603524d968c52bc2ee6373cbecb958eef4522d745 (inside the routine
 * [0x6f6cc0, 0x6f7085) hashed in train-track.ts). With m_vecMoveSpeed at +0x44/+0x48/+0x4c it
 *  - stores sqrt(vx^2 + vy^2 + vz^2) into m_fTrainSpeed (+0x5a4) (0x6f7002..0x6f701d);
 *  - forms dot = (next.x - cur.x) * vx + (next.y - cur.y) * vy + vz * K with K the float at 0x858b50
 *    (bytes 00000000 = 0.0, SHA-256 df3f619804a92fdb4057192dc43dd748ea778adc52bc498ce80524c014b81119),
 *    so vz does not enter the dot (0x6f7023..0x6f7046);
 *  - compares dot with 0.0 (`fcomps 0x858b50`; C0|C3 means dot <= 0), reads bClockwiseDirection (byte
 *    0x5b8 bit 6), and negates the stored speed (fchs at 0x6f706c) exactly when clockwise equals (dot > 0).
 * m_vecMoveSpeed is metres per native 1/50 s frame (CTrain::SetTrainSpeed divides the script speed by 50).
 *
 * Observation: for the stored convention used everywhere else (m_fCurrentRailDistance += step * speed,
 * so speed > 0 means increasing rail distance) that sign selection yields the opposite sign for a
 * clockwise train moving toward increasing distance. {@link trainProjectionSpeedNative} reproduces the
 * bytes literally; the rest of this file is [JUDGEMENT] and does not use that sign.
 *
 * What is NOT established: what a stock SA-MP client does when it takes over a moving server train
 * (samp.dll was only examined for model checks), and whether stock senders put m_fTrainSpeed in the
 * packet-200 union word for every train model. The seed below is therefore an explicit policy.
 */

export type Vec3 = readonly [number, number, number];

/** Terminal speed with no carriages: gas 255/256 * 0.002 / 3 per frame against drag 1 - 0.999750018119812
 * (constants of train-dynamics.ts). Anything above it cannot be produced by driving [JUDGEMENT as a bound]. */
export const TRAIN_SPEED_BOUND = ((255 / 256) * 0.002 / 3) / (1 - 0.999750018119812);

function assertVec3(v: Vec3): void {
  if (v.length !== 3 || v.some((x) => !Number.isFinite(x))) throw new Error('Invalid train velocity');
}

/** m/s (physics engine) to native metres per 1/50 s frame. */
export function trainNativeVelocity(metresPerSecond: Vec3): [number, number, number] {
  assertVec3(metresPerSecond);
  return [metresPerSecond[0] / 50, metresPerSecond[1] / 50, metresPerSecond[2] / 50];
}

/** Native magnitude (3D, float32) stored as the new train speed. */
export function trainMoveSpeedMagnitude(velocity: Vec3): number {
  assertVec3(velocity);
  return Math.fround(Math.sqrt(velocity[0] * velocity[0] + velocity[1] * velocity[1] + velocity[2] * velocity[2]));
}

function segmentDot(track: TrainTrack, segmentIndex: number, velocity: Vec3): number {
  if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= track.nodes.length) {
    throw new Error('Invalid train segment');
  }
  assertVec3(velocity);
  const cur = track.nodes[segmentIndex].position;
  const next = track.nodes[(segmentIndex + 1) % track.nodes.length].position;
  // Native: ... + vz * 0.0 (constant 0x858b50); written out so the byte-level shape stays visible.
  return (next[0] - cur[0]) * velocity[0] + (next[1] - cur[1]) * velocity[1] + velocity[2] * 0;
}

/** Literal port of the byte-level sign selection (see the header). Velocity in native units. */
export function trainProjectionSpeedNative(
  track: TrainTrack,
  segmentIndex: number,
  velocity: Vec3,
  clockwise: boolean,
): number {
  const dot = segmentDot(track, segmentIndex, velocity);
  const magnitude = trainMoveSpeedMagnitude(velocity);
  const negate = clockwise === dot > 0;
  return negate && magnitude !== 0 ? -magnitude : magnitude;
}

/** [JUDGEMENT] Signed speed along increasing rail distance: native magnitude, sign of the segment dot.
 * Zero when the velocity has no component along the segment (vertical or perpendicular). */
export function trainTravelSpeed(track: TrainTrack, segmentIndex: number, velocity: Vec3): number {
  const dot = segmentDot(track, segmentIndex, velocity);
  if (dot === 0) return 0;
  const magnitude = trainMoveSpeedMagnitude(velocity);
  return dot > 0 ? magnitude : -magnitude;
}

export interface TrainSpeedSeed {
  speed: number;
  source: 'wire' | 'velocity' | 'rest';
}

/** What the stream knows about the train at takeover: the last packet-200 union word, the last move
 * velocity in m/s, and how old that driver sync is. Null fields mean "never received". */
export interface TrainCaptureInput {
  wireWord: number | null;
  velocityMps: Vec3 | null;
  ageMs: number | null;
}

/** [JUDGEMENT] Driver data older than this no longer describes a moving train (about 25 native frames;
 * senders publish far faster, so a gap means the driver left or stalled). */
export const TRAIN_SEED_MAX_AGE_MS = 500;

/** [JUDGEMENT] Takeover policy. Requires fresh driver data; then 1) a nonzero finite float32 TrainSpeed
 * from the packet-200 union (the convention our own driver sender uses: native units, track direction);
 * 2) else the move velocity (converted to native units) projected on the segment; 3) else rest.
 * Out-of-bound or invalid stream data falls through instead of throwing; it is not trusted. */
export function seedTrainSpeed(input: {
  track: TrainTrack;
  segmentIndex: number;
  capture?: TrainCaptureInput | null;
}): TrainSpeedSeed {
  const rest: TrainSpeedSeed = { speed: 0, source: 'rest' };
  const capture = input.capture;
  if (!capture || capture.ageMs === null || !Number.isFinite(capture.ageMs)
    || capture.ageMs < 0 || capture.ageMs > TRAIN_SEED_MAX_AGE_MS) return rest;
  if (capture.wireWord !== null) {
    const wire = trainSpeedFromWire(capture.wireWord);
    if (wire !== null && wire !== 0 && Math.abs(wire) <= TRAIN_SPEED_BOUND) return { speed: wire, source: 'wire' };
  }
  if (capture.velocityMps) {
    try {
      const travel = trainTravelSpeed(input.track, input.segmentIndex, trainNativeVelocity(capture.velocityMps));
      if (travel !== 0 && Math.abs(travel) <= TRAIN_SPEED_BOUND) return { speed: travel, source: 'velocity' };
    } catch {
      // invalid stream data: fall through to rest
    }
  }
  return rest;
}
