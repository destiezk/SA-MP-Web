/** Native `!` table, in source units (angles remain degrees). */
export interface BikeHandlingEntry {
  desiredLean: number;
  fullAnimationLeanDegrees: number;
  id: string;
  leanBackwardCenterOfMass: number;
  leanBackwardForce: number;
  leanForwardCenterOfMass: number;
  leanForwardForce: number;
  maxLeanDegrees: number;
  noPlayerCenterOfMassZ: number;
  slipSteer: number;
  speedSteer: number;
  stoppieAngleDegrees: number;
  stoppieStability: number;
  wheelieAngleDegrees: number;
  wheelieStability: number;
  wheelieSteer: number;
}

/** Native `%` table. `$` is flying data and is deliberately separate. */
export interface BoatHandlingEntry {
  aqPlaneForce: number;
  aqPlaneLimit: number;
  aqPlaneOffset: number;
  id: string;
  lookBehindCameraHeight: number;
  moveRes: [number, number, number];
  thrustAppZ: number;
  thrustY: number;
  thrustZ: number;
  turnRes: [number, number, number];
  waveAudioMult: number;
}

/** One handling entry: the id + its raw fields (interpreted by the physics layer later). */
export interface HandlingEntry {
  /** Whitespace-separated fields after the id (mass, drag, dims, traction, gears, … + `F P` flags). */
  fields: string[];
  id: string;
}

export function parseBikeHandling(text: string): Map<string, BikeHandlingEntry> {
  const entries = new Map<string, BikeHandlingEntry>();
  for (const { id, values: v } of numericSubtable(text, '!', 15)) {
    entries.set(id, {
      desiredLean: v[6],
      fullAnimationLeanDegrees: v[5],
      id,
      leanBackwardCenterOfMass: v[2],
      leanBackwardForce: v[3],
      leanForwardCenterOfMass: v[0],
      leanForwardForce: v[1],
      maxLeanDegrees: v[4],
      noPlayerCenterOfMassZ: v[9],
      slipSteer: v[8],
      speedSteer: v[7],
      stoppieAngleDegrees: v[11],
      stoppieStability: v[14],
      wheelieAngleDegrees: v[10],
      wheelieStability: v[13],
      wheelieSteer: v[12],
    });
  }

  return entries;
}

export function parseBoatHandling(text: string): Map<string, BoatHandlingEntry> {
  const entries = new Map<string, BoatHandlingEntry>();
  for (const { id, values: v } of numericSubtable(text, '%', 14)) {
    entries.set(id, {
      aqPlaneForce: v[3],
      aqPlaneLimit: v[4],
      aqPlaneOffset: v[5],
      id,
      lookBehindCameraHeight: v[13],
      moveRes: [v[7], v[8], v[9]],
      thrustAppZ: v[2],
      thrustY: v[0],
      thrustZ: v[1],
      turnRes: [v[10], v[11], v[12]],
      waveAudioMult: v[6],
    });
  }

  return entries;
}

/**
 * Parse `handling.cfg` into a dict keyed by handling id. Only the **standard
 * (car) table** is read — its lines start with the id (a letter). Comment lines
 * (`;`) and the bike/boat/plane sub-tables (prefixed `!`, `$`, `%`, …) are
 * skipped. Fields are kept raw (mixed numbers + `F`/`P` transmission flags + a
 * hex flag); the physics implementation maps columns later.
 */
export function parseHandling(text: string): Map<string, HandlingEntry> {
  const entries = new Map<string, HandlingEntry>();

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || !/^[A-Z]/i.test(line)) {
      continue; // comment / blank / a non-car sub-table line
    }
    const [id, ...fields] = line.split(/\s+/);
    entries.set(id, { fields, id });
  }

  return entries;
}

function numericSubtable(text: string, prefix: string, count: number): { id: string; values: number[] }[] {
  const rows: { id: string; values: number[] }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split(';')[0].trim();
    if (!line.startsWith(prefix)) continue;
    const [id, ...fields] = line.slice(1).trim().split(/\s+/);
    const values = fields.map(Number);
    if (!id || values.length !== count || !values.every(Number.isFinite)) continue;
    rows.push({ id, values });
  }

  return rows;
}
