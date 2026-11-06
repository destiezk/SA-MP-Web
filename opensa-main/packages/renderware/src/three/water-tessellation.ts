import type { WaterQuad } from '../parsers/text/water.parser';

export interface WaterBuffers {
  index: number[];
  positions: number[];
  uvs: number[];
  waves: number[];
}

/** Subdivide only inside each authored triangle; dry holes and sloped bases survive. */
export function appendWaterTriangle(
  polygon: WaterQuad,
  corners: readonly [number, number, number],
  buffers: WaterBuffers,
  maxEdge: number,
  maxSegments: number,
): void {
  const [a, b, c] = corners.map((corner) => polygon.vertices[corner]);
  const edge = Math.max(Math.hypot(...subtract(a, b)), Math.hypot(...subtract(b, c)), Math.hypot(...subtract(c, a)));
  const count = Math.max(1, Math.min(maxSegments, Math.ceil(edge / maxEdge)));
  const rows: number[][] = [];
  for (let i = 0; i <= count; i++) {
    const row: number[] = [];
    rows.push(row);
    for (let j = 0; j <= count - i; j++) {
      const weights = [1 - (i + j) / count, i / count, j / count];
      const position = [0, 1, 2].map((axis) => a[axis] * weights[0] + b[axis] * weights[1] + c[axis] * weights[2]);
      row.push(buffers.positions.length / 3);
      buffers.positions.push(...position);
      buffers.uvs.push(position[0] / 16, position[1] / 16);
      for (let channel = 0; channel < 2; channel++) {
        buffers.waves.push(
          corners.reduce((sum, corner, k) => sum + (polygon.waves?.[corner]?.[channel] ?? 0) * weights[k], 0),
        );
      }
    }
  }
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < count - i; j++) {
      buffers.index.push(rows[i][j], rows[i + 1][j], rows[i][j + 1]);
      if (j < count - i - 1) buffers.index.push(rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1]);
    }
  }
}

function subtract(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
