import type { BufferGeometry, Material, Object3D } from 'three';

import { coronaMaterial } from './corona';

const cleanups = new WeakMap<Object3D, Set<() => void>>();
const disposed = new WeakSet<Object3D>();

/** Native cell builders own their geometry/materials, but borrow TXD/FX textures and coronaMaterial.
 * Only call after detaching the retired cell; ordinary cached stream-out must retain resources. */
export function disposeWorldCell(objects: readonly Object3D[]): void {
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  for (const object of objects)
    object.traverse((node) => {
      if (disposed.has(node)) return;
      disposed.add(node);
      for (const cleanup of cleanups.get(node) ?? []) cleanup();
      cleanups.delete(node);
      const renderable = node as Object3D & {
        dispose?: () => void;
        geometry?: BufferGeometry;
        isInstancedMesh?: boolean;
        material?: Material | Material[];
      };
      if (renderable.geometry) geometries.add(renderable.geometry);
      for (const material of renderable.material
        ? Array.isArray(renderable.material)
          ? renderable.material
          : [renderable.material]
        : []) {
        if (material !== coronaMaterial) materials.add(material);
      }
      if (renderable.isInstancedMesh) renderable.dispose?.();
    });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}

/** Cell eviction differs from temporary stream-out: forget the permanently retired registry entry. */
export function onWorldObjectDispose(object: Object3D, cleanup: () => void): void {
  const callbacks = cleanups.get(object) ?? new Set<() => void>();
  callbacks.add(cleanup);
  cleanups.set(object, callbacks);
}
