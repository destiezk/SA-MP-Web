/** Read-only train track data. Native evidence: CTrain::ReadAndInterpretTrackFile
 * 0x6f55d0..0x6f58c8 (SHA-256 b542e366ceeb7d1441d7422f54322f92d41ef9d37023b93a9e6992f08d1865a8).
 * Coordinates are truncated to signed 16-bit eighths; cumulative horizontal
 * distance is truncated to unsigned 16-bit thirds before storage. */
export interface TrainTrackNode {
  position: readonly [number, number, number];
  distance: number;
  station: boolean;
}

export interface TrainTrack {
  nodes: readonly TrainTrackNode[];
  totalDistance: number;
}

export const TRAIN_TRACK_FILES = [
  'data/paths/tracks.dat', 'data/paths/tracks2.dat', 'data/paths/tracks3.dat', 'data/paths/tracks4.dat',
] as const;

/** Strict parsing is a safety boundary [JUDGEMENT]; native expects valid files. */
export function parseTrainTrack(text: string): TrainTrack {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines[0] === 'processed') lines.shift();
  const count = Number(lines.shift());
  if (!Number.isInteger(count) || count < 2 || lines.length !== count) throw new Error('Invalid train track count');
  const rows = lines.map((line) => {
    const fields = line.split(/\s+/).map(Number);
    if (fields.length !== 4 || fields.some((v) => !Number.isFinite(v)) || !Number.isInteger(fields[3])) {
      throw new Error('Invalid train track node');
    }
    const coordinate = (value: number): number => {
      const raw = Math.trunc(Math.fround(value) * 8);
      // Casting out-of-range floats to native int16 is platform-dependent: reject them.
      if (raw < -32768 || raw > 32767) throw new Error('Train track coordinate out of range');
      return raw / 8;
    };
    return { position: [coordinate(fields[0]), coordinate(fields[1]), coordinate(fields[2])] as const, station: fields[3] !== 0 };
  });
  let distance = 0;
  const nodes = rows.map((row, index) => {
    const storedDistance = Math.trunc(distance * 3);
    if (storedDistance > 65535) throw new Error('Train track distance out of range');
    const node = { ...row, distance: storedDistance / 3 };
    const next = rows[(index + 1) % rows.length];
    distance += Math.hypot(next.position[0] - row.position[0], next.position[1] - row.position[1]);
    return node;
  });
  if (distance <= 0) throw new Error('Empty train track');
  return { nodes, totalDistance: Math.fround(distance) };
}

/** Demand-load existing VFS entries; this does not create or alter game assets. */
export async function loadTrainTracks(fs: {
  ensure?: (names: readonly string[]) => Promise<void>;
  getText: (name: string) => null | string;
}): Promise<readonly TrainTrack[]> {
  await fs.ensure?.(TRAIN_TRACK_FILES);
  return TRAIN_TRACK_FILES.map((name) => {
    const text = fs.getText(name);
    if (text === null) throw new Error(`Missing train track: ${name}`);
    return parseTrainTrack(text);
  });
}

/** CTrain::FindClosestTrackNode scans four tracks in order and compares 3D
 * distances strictly against an initial 99999.8984375. Native bytes VA
 * 0x6f6bd0..0x6f6cba SHA-256
 * 589b1230e789bc5ac005c05ee7b57a2d716b97bfb016b41677f91569040b34d0.
 * Null for no valid candidate is a safe API boundary [JUDGEMENT]. */
export function closestTrainTrackNode(
  tracks: readonly TrainTrack[],
  position: readonly [number, number, number],
): null | { trackIndex: number; nodeIndex: number; distance: number } {
  if (position.some((value) => !Number.isFinite(value))) throw new Error('Invalid train position');
  let shortest = 99999.8984375;
  let result: null | { trackIndex: number; nodeIndex: number; distance: number } = null;
  for (let trackIndex = 0; trackIndex < Math.min(4, tracks.length); trackIndex += 1) {
    const nodes = tracks[trackIndex].nodes;
    for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex += 1) {
      const p = nodes[nodeIndex].position;
      const distance = Math.hypot(position[0] - p[0], position[1] - p[1], position[2] - p[2]);
      if (distance < shortest) {
        shortest = Math.fround(distance);
        result = { trackIndex, nodeIndex, distance: shortest };
      }
    }
  }
  return result;
}

/** Native CTrain::FindPositionOnTrackFromCoors candidate segment. It scans a
 * preselected track in order, projects in XY and admits the first segment
 * inside its strict tolerances. VA 0x6f6cc0..0x6f7085 SHA-256
 * e1c6eac2c098f2358c6b2700fcf04b1d4841bb1f7cbcadbda37a7e002e491151;
 * trampoline 0x403c30..0x403c3c SHA-256
 * 9528e7921680d6fbce5793338673edddd48fa4a777382600b6729fba931494b6.
 * This calculates rail position only: it does not set speed, direction,
 * lighting, track ownership, body pose, or create a train. */
export function projectTrainOnTrack(
  track: TrainTrack,
  position: readonly [number, number, number],
  vehicleLength: number,
): null | { segmentIndex: number; fraction: number; railDistance: number } {
  if (position.some((value) => !Number.isFinite(value)) || !Number.isFinite(vehicleLength) || vehicleLength < 0) {
    throw new Error('Invalid train projection input');
  }
  const px = Math.fround(position[0]);
  const py = Math.fround(position[1]);
  const minFraction = Math.fround(0.001);
  const maxFraction = Math.fround(1.001);
  for (let i = 0; i < track.nodes.length; i += 1) {
    const current = track.nodes[i];
    const next = track.nodes[(i + 1) % track.nodes.length];
    const dx = next.position[0] - current.position[0];
    const dy = next.position[1] - current.position[1];
    const lengthSquared = dx * dx + dy * dy;
    if (lengthSquared === 0) continue; // native cannot project a degenerate segment
    const fraction = Math.fround(((px - current.position[0]) * dx + (py - current.position[1]) * dy) / lengthSquared);
    if (fraction <= minFraction || fraction >= maxFraction) continue;
    const projectedX = Math.fround(current.position[0] + Math.fround(dx * fraction));
    const projectedY = Math.fround(current.position[1] + Math.fround(dy * fraction));
    if (Math.hypot(projectedX - px, projectedY - py) >= 3) continue;
    // Native uses the next stored node distance even on the closing segment,
    // subtracts half the model's length, then adds total once if negative.
    let railDistance = Math.fround(current.distance + (next.distance - current.distance) * fraction - Math.fround(vehicleLength) * 0.5);
    if (railDistance < 0) railDistance = Math.fround(railDistance + track.totalDistance);
    return { segmentIndex: i, fraction, railDistance };
  }
  return null;
}

/** Closed-track position interpolation from CTrain::ProcessControl; rail
 * distance wrapping and the final segment are handled explicitly. */
export function trainTrackPosition(track: TrainTrack, railDistance: number): readonly [number, number, number] {
  if (!Number.isFinite(railDistance)) throw new Error('Invalid rail distance');
  const d = ((railDistance % track.totalDistance) + track.totalDistance) % track.totalDistance;
  const nodes = track.nodes;
  let i = 0;
  while (i + 1 < nodes.length && nodes[i + 1].distance < d) i += 1;
  const a = nodes[i];
  const b = nodes[(i + 1) % nodes.length];
  const end = i + 1 === nodes.length ? track.totalDistance : b.distance;
  const span = end - a.distance;
  // Duplicate quantised distances have no length; choose the next point [JUDGEMENT].
  const t = span > 0 ? (d - a.distance) / span : 1;
  return [0, 1, 2].map((axis) => a.position[axis] * (1 - t) + b.position[axis] * t) as [number, number, number];
}

/** Bounded initial pose from a preselected model's true COL bounds. Native
 * placement/orientation VA 0x6f8f40..0x6f9468 SHA-256
 * de4540dc4fc4648808eb2be14d90f361f2c01150be052bbbf4dfe1b4e1a5d539.
 * A failed projection returns null rather than choosing an invented fallback. */
export function initialTrainTrackPose(
  tracks: readonly TrainTrack[],
  position: readonly [number, number, number],
  clockwise: boolean,
  bounds: { min: readonly [number, number, number]; max: readonly [number, number, number] },
  suspensionLower: number,
): null | { trackIndex: number; nodeIndex: number; segmentIndex: number; railDistance: number; position: [number, number, number]; forward: [number, number, number] } {
  if (![...bounds.min, ...bounds.max, suspensionLower].every(Number.isFinite)) return null;
  const length = bounds.max[1] - bounds.min[1];
  if (length <= 0) return null;
  const closest = closestTrainTrackNode(tracks, position);
  if (closest === null) return null;
  const track = tracks[closest.trackIndex];
  const projected = projectTrainOnTrack(track, position, length);
  if (projected === null) return null;
  const p1 = trainTrackPosition(track, projected.railDistance);
  const p2 = trainTrackPosition(track, projected.railDistance + length);
  const d = [p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]];
  const magnitude = Math.hypot(...d);
  if (magnitude < 1e-8 || Math.hypot(d[0], d[1]) < 1e-8) return null;
  const sign = clockwise ? 1 : -1;
  return {
    trackIndex: closest.trackIndex, nodeIndex: closest.nodeIndex, segmentIndex: projected.segmentIndex,
    railDistance: projected.railDistance,
    position: [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5, (p1[2] + p2[2]) * 0.5 + suspensionLower - bounds.min[2]],
    forward: [sign * d[0] / magnitude, sign * d[1] / magnitude, sign * d[2] / magnitude],
  };
}
