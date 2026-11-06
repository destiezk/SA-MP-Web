import type { Color, Material, Mesh, Object3D } from 'three';

type PaintableMaterial = Material & { color?: Color };

/**
 * Copy the paint of a freshly built copy of the same model onto a live car (materials pair up by
 * traversal order). Structures with a different material count are left untouched and reported
 * through `onMismatch`. Returns whether the paint was copied.
 */
export function copyVehiclePaint(
  target: Object3D,
  source: Object3D,
  onMismatch?: (targetCount: number, sourceCount: number) => void,
): boolean {
  const from = vehicleMaterials(source);
  const to = vehicleMaterials(target);
  if (from.length !== to.length) {
    onMismatch?.(to.length, from.length);

    return false;
  }
  to.forEach((material: PaintableMaterial, index) => {
    const next: PaintableMaterial = from[index];
    if (material.color !== undefined && next.color !== undefined) material.color.copy(next.color);
  });

  return true;
}

/**
 * Runs `task` for one value at a time: a request made while a task is in flight is coalesced, only
 * the newest pending value runs once the current task settles. A rejected task does not stop the
 * queue and is reported through `onError`.
 */
export function createLatestOnlyRunner<T>(
  task: (value: T) => Promise<void>,
  onError?: (error: unknown) => void,
): { request: (value: T) => void } {
  let running = false;
  let pending: null | { value: T } = null;
  const run = async (value: T): Promise<void> => {
    running = true;
    try {
      await task(value);
    } catch (error) {
      onError?.(error);
    } finally {
      running = false;
    }
    if (pending !== null) {
      const next = pending.value;
      pending = null;
      await run(next);
    }
  };

  return {
    request: (value) => {
      if (running) {
        pending = { value };

        return;
      }
      void run(value);
    },
  };
}

/** Every material under `object`, in traversal order (a mesh's material array flattened). */
export function vehicleMaterials(object: Object3D): Material[] {
  const materials: Material[] = [];
  object.traverse((node) => {
    const material = (node as Partial<Mesh>).material;
    if (Array.isArray(material)) materials.push(...material);
    else if (material) materials.push(material);
  });

  return materials;
}
