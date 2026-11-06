import { FeatureType } from '@dimforge/rapier3d-compat';

import type { AuthoredColliderHit, ColliderSurface } from '../interfaces/collider.interface';

type Entry =
  | { count: number; kind: 'triangle'; surfaces: readonly (ColliderSurface | null)[] }
  | { index: number; kind: PrimitiveKind; surface: ColliderSurface | null };
type PrimitiveKind = 'box' | 'sphere';

/** Snapshot authored data per owned collider handle. No shape/material inference. */
export class ColliderSurfaces {
  get size(): number {
    return this.entries.size;
  }

  private readonly entries = new Map<number, Entry>();

  clear(): void {
    this.entries.clear();
  }

  forget(handle: number): void {
    this.entries.delete(handle);
  }

  primitive(handle: number, kind: PrimitiveKind, index: number, surface?: ColliderSurface | null): void {
    this.entries.delete(handle);
    if (surface === undefined || !Number.isInteger(index) || index < 0) return;
    this.entries.set(handle, { index, kind, surface: copySurface(surface) });
  }

  resolve(handle: number, featureType: FeatureType, featureId?: number): AuthoredColliderHit | null {
    const entry = this.entries.get(handle);
    if (!entry) return null;
    if (entry.kind !== 'triangle') return { index: entry.index, kind: entry.kind, surface: copySurface(entry.surface) };
    // Installed Rapier 0.19 returns front-face IDs [0,n), back-face IDs [n,2n).
    // Only this bounded face identity is known; edges/vertices/unknown IDs must not guess.
    if (
      featureType !== FeatureType.Face ||
      featureId === undefined ||
      !Number.isInteger(featureId) ||
      featureId < 0 ||
      featureId >= entry.count * 2
    )
      return null;
    const index = featureId < entry.count ? featureId : featureId - entry.count;

    return { index, kind: 'triangle', surface: copySurface(entry.surfaces[index]) };
  }

  triangles(handle: number, count: number, surfaces?: readonly (ColliderSurface | null)[]): void {
    this.entries.delete(handle);
    if (surfaces === undefined || !Number.isInteger(count) || count <= 0) return;
    this.entries.set(handle, {
      count,
      kind: 'triangle',
      surfaces: Array.from({ length: count }, (_, index) => copySurface(surfaces[index] ?? null)),
    });
  }
}

function byte(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 255;
}

function copySurface(surface: ColliderSurface | null): ColliderSurface | null {
  if (surface === null || !byte(surface.material)) return null;

  return { material: surface.material, piece: surface.piece !== null && byte(surface.piece) ? surface.piece : null };
}
