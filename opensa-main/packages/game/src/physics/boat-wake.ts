import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { WaterHeightSampler } from './water-surface';

/** CBoat native limits: 32 points, 2m minimum interval, lifetime150 at50Hz=3 seconds. */
export const BOAT_WAKE_MAX_POINTS = 32;
export const BOAT_WAKE_LIFETIME_SECONDS = 3;
const MIN_SPACING = 2;
const MAX_SEGMENT_LENGTH = 13;
export interface BoatWakePoint {
  ageSeconds: number;
  direction: Vec3;
  opacity: number;
  position: Vec3;
  width: number;
}
export interface BoatWakeTrail {
  body: number;
  points: readonly BoatWakePoint[];
}
interface Point {
  age: number;
  direction: Vec3;
  speed: number;
  width: number;
  x: number;
  y: number;
}

/** Each boat owns a bounded trail; stopped/dry boats only age existing foam. */
export class BoatWake {
  private points: Point[] = [];

  snapshot(sampleWater: WaterHeightSampler): readonly BoatWakePoint[] {
    const points: BoatWakePoint[] = [];
    for (const point of this.points) {
      const height = sampleWater(point.x, point.y);
      if (height === null) continue;
      const ageFraction = point.age / BOAT_WAKE_LIFETIME_SECONDS;
      const nativeIntensity = Math.min(255, point.speed * 2);
      points.push({
        ageSeconds: point.age,
        direction: [...point.direction],
        opacity: Math.min(0.65, (1 - ageFraction) * (nativeIntensity / 100 + 0.15)),
        position: [point.x, point.y, height],
        width: point.width * (1 + ageFraction * (nativeIntensity / 25 + 0.5)),
      });
    }

    return points;
  }

  update(dt: number, position: Vec3, forward: Vec3, halfWidth: number, speed: number, wet: boolean): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    this.points = this.points.filter((point) => {
      point.age += dt;

      return point.age < BOAT_WAKE_LIFETIME_SECONDS;
    });
    if (
      !wet ||
      ![...position, ...forward, halfWidth, speed].every(Number.isFinite) ||
      halfWidth <= 0 ||
      Math.abs(speed) < 0.5
    )
      return;
    const latest = this.points[0];
    const distance = latest ? Math.hypot(latest.x - position[0], latest.y - position[1]) : Infinity;
    if (distance < MIN_SPACING) return;
    if (latest && distance > MAX_SEGMENT_LENGTH) this.points = [];
    const length = Math.hypot(forward[0], forward[1]);
    if (length < 1e-6) return;
    this.points.unshift({
      age: 0,
      direction: [forward[0] / length, forward[1] / length, 0],
      speed: Math.abs(speed),
      width: halfWidth * 0.65,
      x: position[0],
      y: position[1],
    });
    this.points.length = Math.min(this.points.length, BOAT_WAKE_MAX_POINTS);
  }
}
