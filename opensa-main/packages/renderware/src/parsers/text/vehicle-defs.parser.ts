import { cleanLines, sectionedParse } from './text-lines';

/** One vehicle definition from `vehicles.ide` (`cars` section). */
export interface VehicleDef {
  animationGroup?: string;
  gameName: string;
  handlingId: string;
  id: number;
  model: string;
  txd: string;
  type: string;
  /** Wheel model id (-1 = default generic wheel). */
  wheelModelId: number;
  /** Wheel scale [front, rear]. */
  wheelScale: [number, number];
}

/** First column index of the `wheelModelId, wheelScaleFront, wheelScaleRear` triple (car layout). */
const WHEEL_MODEL_COL = 11;

/**
 * Parse `vehicles.ide`'s `cars` section into vehicle definitions keyed by
 * lowercased model name. Columns: `id, model, txd, type, handlingId, gameName,
 * anims, class, frq, flags, comprules, wheelModelId, wheelScaleFront,
 * wheelScaleRear, upgradeClass`. (Plane/boat rows with other layouts are kept but
 * their wheel scale is meaningless — only cars use it.)
 */
export function parseVehicleDefs(text: string): Map<string, VehicleDef> {
  const defs = new Map<string, VehicleDef>();

  sectionedParse(cleanLines(text), {
    cars: (row) => {
      // Native rows mix commas and whitespace (e.g. stock Dodo omits a comma).
      const cells = row.flatMap((cell) => cell.split(/\s+/).filter(Boolean));
      if (cells.length < 6 || !Number.isInteger(Number(cells[0]))) {
        return;
      }
      defs.set(cells[1].toLowerCase(), {
        ...(cells[6] && cells[6].toLowerCase() !== 'null' ? { animationGroup: cells[6].toLowerCase() } : {}),
        gameName: cells[5],
        handlingId: cells[4],
        id: Number(cells[0]),
        model: cells[1],
        txd: cells[2],
        type: cells[3],
        wheelModelId: Number.isFinite(Number(cells[WHEEL_MODEL_COL])) ? Number(cells[WHEEL_MODEL_COL]) : -1,
        wheelScale: [positiveScale(cells[WHEEL_MODEL_COL + 1]), positiveScale(cells[WHEEL_MODEL_COL + 2])],
      });
    },
  });

  return defs;
}

/** Non-wheeled vehicles omit the scale columns entirely. */
function positiveScale(value: string | undefined): number {
  const scale = Number(value);

  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}
