export interface RadarPoint {
  readonly x: number;
  readonly y: number;
}

/** Top-left origin, row-major RGBA. Shared adapter-owned bytes; callers must not mutate them. */
export interface RadarRaster {
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly width: number;
}

export interface RadarTileBounds {
  readonly column: number;
  readonly index: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly minX: number;
  readonly minY: number;
  readonly row: number;
}
