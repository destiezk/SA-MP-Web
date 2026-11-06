import type { FlyingHandling } from '../interfaces/world-adapter.interface';

const FIELD_COUNT = 21;

/**
 * Native `$` flying rows of handling.cfg (CHandlingDataMgr tFlyingHandlingData::InitFromData: 21 numbers after
 * the id). Source units are kept (forces per native 1/50 s frame). Tokens may carry a trailing letter the native
 * sscanf ignores (the RCRAIDER row has `0.1s`). Rows without exactly 21 finite numbers are dropped.
 */
export function parseFlyingHandling(text: string): Map<string, FlyingHandling> {
  const rows = new Map<string, FlyingHandling>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split(';')[0].trim();
    if (!line.startsWith('$')) continue;
    const [id, ...tokens] = line.slice(1).trim().split(/\s+/);
    if (!id || tokens.length !== FIELD_COUNT) continue;
    const v = tokens.map((token) => Number.parseFloat(token));
    if (!v.every(Number.isFinite)) continue;
    rows.set(id, {
      attackLift: v[10],
      formLift: v[9],
      gearDownL: v[12],
      gearUpR: v[11],
      id,
      moveRes: v[14],
      pitch: v[7],
      pitchStab: v[8],
      roll: v[5],
      rollStab: v[6],
      sideSlip: v[4],
      speedRes: [v[18], v[19], v[20]],
      thrust: v[0],
      thrustFallOff: v[1],
      turnRes: [v[15], v[16], v[17]],
      windMult: v[13],
      yaw: v[2],
      yawStab: v[3],
    });
  }

  return rows;
}
