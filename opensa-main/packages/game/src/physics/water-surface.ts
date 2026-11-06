import type { Vec3 } from '../interfaces/world-adapter.interface';

import { evaluateWaterWaves } from './water-waves';

export interface AnimatedWaterSurface {
  readonly clock: { seconds: number; wavyness: number };
  heightAt: WaterHeightSampler;
  sampleAt: (x: number, y: number) => null | WaterSurfaceSample;
  setClock: (seconds: number, wavyness?: number) => void;
}
export type WaterHeightSampler = (x: number, y: number) => null | number;
export interface WaterSurfacePolygon {
  vertices: readonly Vec3[];
  waves?: readonly (readonly [number, number])[];
}
export interface WaterSurfaceSample {
  baseHeight: number;
  bigWaves: number;
  height: number;
  normal: Vec3;
  smallWaves: number;
  velocityZ: number;
}
interface Triangle {
  a: Vec3;
  b: Vec3;
  c: Vec3;
  maxX: number;
  maxY: number;
  minX: number;
  minY: number;
  waves: readonly (readonly [number, number])[];
}

/** One mutable clock drives rendering and buoyancy. Coverage is always the authored water polygons. */
export function createAnimatedWaterSurface(polygons: readonly WaterSurfacePolygon[]): AnimatedWaterSurface {
  const triangles = buildTriangles(polygons);
  let seconds = 0;
  let wavyness = 1;
  const sampleAt = (x: number, y: number): null | WaterSurfaceSample => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    let highest: null | WaterSurfaceSample = null;
    for (const { a, b, c, maxX, maxY, minX, minY, waves } of triangles) {
      if (x < minX || x > maxX || y < minY || y > maxY) continue;
      const denominator = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
      if (Math.abs(denominator) < 1e-9) continue;
      const ux = (b[1] - c[1]) / denominator,
        uy = (c[0] - b[0]) / denominator;
      const vx = (c[1] - a[1]) / denominator,
        vy = (a[0] - c[0]) / denominator;
      const u = ux * (x - c[0]) + uy * (y - c[1]);
      const v = vx * (x - c[0]) + vy * (y - c[1]);
      if (u < -1e-7 || v < -1e-7 || u + v > 1 + 1e-7) continue;
      const interpolate = (av: number, bv: number, cv: number): number => u * av + v * bv + (1 - u - v) * cv;
      const baseHeight = interpolate(a[2], b[2], c[2]);
      const bigWaves = interpolate(waves[0][0], waves[1][0], waves[2][0]);
      const smallWaves = interpolate(waves[0][1], waves[1][1], waves[2][1]);
      const wave = evaluateWaterWaves(x, y, seconds, bigWaves, smallWaves, wavyness);
      const height = baseHeight + wave.height;
      if (highest && height <= highest.height) continue;
      const bigBasis = evaluateWaterWaves(x, y, seconds, 1, 0, wavyness).height;
      const smallBasis = evaluateWaterWaves(x, y, seconds, 0, 1, wavyness).height;
      const amplitudeGradient = (du: number, dv: number): number =>
        (du * (waves[0][0] - waves[2][0]) + dv * (waves[1][0] - waves[2][0])) * bigBasis +
        (du * (waves[0][1] - waves[2][1]) + dv * (waves[1][1] - waves[2][1])) * smallBasis;
      const gradX = ux * (a[2] - c[2]) + vx * (b[2] - c[2]) + wave.gradientX + amplitudeGradient(ux, vx);
      const gradY = uy * (a[2] - c[2]) + vy * (b[2] - c[2]) + wave.gradientY + amplitudeGradient(uy, vy);
      const length = Math.hypot(gradX, gradY, 1);
      highest = {
        baseHeight,
        bigWaves,
        height,
        normal: [-gradX / length, -gradY / length, 1 / length],
        smallWaves,
        velocityZ: wave.velocityZ,
      };
    }

    return highest;
  };

  return {
    get clock(): { seconds: number; wavyness: number } {
      return { seconds, wavyness };
    },
    heightAt: (x, y) => sampleAt(x, y)?.height ?? null,
    sampleAt,
    setClock: (time, strength = wavyness): void => {
      if (Number.isFinite(time)) seconds = time;
      if (Number.isFinite(strength)) wavyness = Math.max(0, Math.min(1, strength));
    },
  };
}

/** Samples the same grid-ordered triangles as the water renderer, including sloped water. */
export function waterSurfaceSampler(polygons: readonly WaterSurfacePolygon[]): WaterHeightSampler {
  const surface = createAnimatedWaterSurface(polygons);
  surface.setClock(0, 0);

  return surface.heightAt;
}

function buildTriangles(polygons: readonly WaterSurfacePolygon[]): Triangle[] {
  const triangles: Triangle[] = [];
  for (const { vertices, waves } of polygons) {
    const indices =
      vertices.length === 4
        ? [
            [0, 1, 2],
            [2, 1, 3],
          ]
        : vertices.length === 3
          ? [[0, 1, 2]]
          : [];
    for (const [i, j, k] of indices) {
      const a = vertices[i],
        b = vertices[j],
        c = vertices[k];
      if (![...a, ...b, ...c].every(Number.isFinite)) continue;
      const amplitudes = [i, j, k].map((index): readonly [number, number] => {
        const pair = waves?.[index] ?? [0, 0];

        return [
          Number.isFinite(pair[0]) ? Math.max(0, pair[0]) : 0,
          Number.isFinite(pair[1]) ? Math.max(0, pair[1]) : 0,
        ];
      });
      triangles.push({
        a,
        b,
        c,
        maxX: Math.max(a[0], b[0], c[0]),
        maxY: Math.max(a[1], b[1], c[1]),
        minX: Math.min(a[0], b[0], c[0]),
        minY: Math.min(a[1], b[1], c[1]),
        waves: amplitudes,
      });
    }
  }

  return triangles;
}
