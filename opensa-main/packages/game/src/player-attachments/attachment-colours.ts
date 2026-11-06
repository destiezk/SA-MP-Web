import { type BufferGeometry, Color, type Material, Mesh, type Object3D } from 'three';

import type { GtaColour } from '../server-world/types';

/** Two supplied material colours tint slots 0/1 per atomic. Zero means keep the source material.
 * Only cloned materials are owned here; source materials and texture maps remain borrowed. */
export function attachmentColours(model: Object3D, colours: readonly GtaColour[]): () => void {
  const owned: Material[] = [];
  const restores: (() => void)[] = [];
  model.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    const mesh = node as Mesh<BufferGeometry, Material | Material[]>;
    const original = mesh.material;
    const array = Array.isArray(original) ? original : [original];
    const materials = array.map((source, index) => {
      const colour = colours[index];
      if (!colour || colour.r + colour.g + colour.b + colour.a === 0) return source;
      const material = source.clone();
      if ('color' in material && material.color instanceof Color) {
        material.color.setRGB(colour.r / 255, colour.g / 255, colour.b / 255, 'srgb');
      }
      material.opacity = colour.a / 255;
      material.transparent = source.transparent || material.opacity < 1;
      if ('vertexColors' in material) material.vertexColors = false;
      owned.push(material);

      return material;
    });
    mesh.material = Array.isArray(original) ? materials : materials[0];
    restores.push(() => {
      mesh.material = original;
    });
  });
  let disposed = false;

  return () => {
    if (disposed) return;
    disposed = true;
    for (const restore of restores) restore();
    for (const material of owned) material.dispose();
  };
}
