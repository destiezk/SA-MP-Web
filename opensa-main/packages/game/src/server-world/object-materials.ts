import type { Material } from 'three';

import { Mesh, MeshStandardMaterial, type Object3D, type Texture } from 'three';

import { materialTextTexture } from './object-material-text';
import { ObjectMaterialType, type ServerObjectMaterialData } from './types';

export type ObjectMaterialTextureLoader = (txd: string, texture: string) => Promise<null | Texture>;
export type ObjectTextTextureFactory = (data: ServerObjectMaterialData) => null | Texture;

interface Slot {
  data: ServerObjectMaterialData;
  materials: MeshStandardMaterial[];
  owned: boolean;
  texture: null | Texture;
}
interface Target {
  array: boolean;
  mesh: Mesh;
  original: Material[];
}

/** Owns overrides only; cloned model geometry/materials and dictionary textures remain borrowed. */
export class ObjectMaterials {
  private alive = true;
  private readonly slots = new Map<number, Slot>();
  private targets: Target[] = [];

  constructor(
    private readonly loadTexture?: ObjectMaterialTextureLoader,
    private readonly textTexture: ObjectTextTextureFactory = materialTextTexture,
  ) {}

  attach(model: Object3D): void {
    this.restore();
    model.traverse((node) => {
      if (node instanceof Mesh) {
        const mesh = node as Mesh;
        const array = Array.isArray(mesh.material);
        this.targets.push({
          array,
          mesh,
          original: Array.isArray(mesh.material) ? [...mesh.material] : [mesh.material],
        });
      }
    });
    for (const [index, slot] of this.slots) this.render(index, slot);
  }

  dispose(): void {
    this.alive = false;
    this.restore();
    for (const index of this.slots.keys()) this.release(index);
    this.slots.clear();
  }

  set(index: number, data: ServerObjectMaterialData): void {
    if (
      !this.alive ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= 16 ||
      !data.used ||
      (data.type !== ObjectMaterialType.Default && data.type !== ObjectMaterialType.Text)
    )
      return;
    this.release(index);
    const slot: Slot = { data, materials: [], owned: data.type === ObjectMaterialType.Text, texture: null };
    this.slots.set(index, slot);
    if (slot.owned) {
      slot.texture = this.textTexture(data);
    }
    this.render(index, slot);
    if (!slot.owned && this.loadTexture) {
      void this.loadTexture(data.textOrTXD, data.fontOrTexture)
        .then((texture) => {
          if (!this.alive || this.slots.get(index) !== slot) return;
          slot.texture = texture;
          this.render(index, slot);
        })
        .catch(() => {
          /* Missing dictionaries retain the original map plus supplied tint. */
        });
    }
  }

  snapshot(): readonly {
    color: null | number;
    opacity: null | number;
    slot: number;
    targets: number;
    text: null | string;
    texture: null | string;
    type: number;
  }[] {
    return [...this.slots].map(([index, slot]) => ({
      color: slot.materials[0]?.color.getHex() ?? null,
      opacity: slot.materials[0]?.opacity ?? null,
      slot: index,
      targets: slot.materials.length,
      text: slot.owned ? slot.data.textOrTXD : null,
      texture: slot.texture?.name ?? null,
      type: slot.data.type,
    }));
  }

  private assign(target: Target, index: number, material: Material): void {
    const materials = Array.isArray(target.mesh.material) ? [...target.mesh.material] : [target.mesh.material];
    materials[index] = material;
    target.mesh.material = target.array ? materials : material;
  }

  private release(index: number): void {
    const slot = this.slots.get(index);
    if (!slot) return;
    for (const material of slot.materials) material.dispose();
    if (slot.owned) slot.texture?.dispose();
  }

  private render(index: number, slot: Slot): void {
    for (const material of slot.materials) material.dispose();
    slot.materials = [];
    for (const target of this.targets) {
      const original = target.original[index];
      if (!original) continue;
      if (slot.owned && slot.texture === null) {
        // A text slot whose texture could not be produced (the native client draws nothing for a material size
        // code outside the 14 known sizes): the model keeps its own material instead of a blank override.
        this.assign(target, index, original);
        continue;
      }
      const colour = slot.data.materialColour;
      const tinted = !slot.owned && (colour.r !== 0 || colour.g !== 0 || colour.b !== 0 || colour.a !== 0);
      const opacity = tinted ? colour.a / 255 : 1;
      const originalMap = 'map' in original ? (original.map as null | Texture) : null;
      const map = slot.texture ?? (slot.owned ? null : originalMap);
      const textureAlpha = Boolean(map?.userData.hasAlpha);
      // LIT, like the model's own slots (build-clump's MeshStandardMaterial): a replacement slot must
      // answer to the scene's ambient/sun/night lighting. An unlit MeshBasicMaterial here glowed at full
      // brightness at night (Stunt Earth's dance floor and teleport pad at 22:10-00:19 while the jet and
      // stairs beside them were dark; render-artifacts-2026-10-23 (historical report, removed)). Not emissive, no vertex colours.
      const material = new MeshStandardMaterial({
        alphaTest: textureAlpha ? 0.5 : 0,
        map,
        metalness: 0,
        opacity,
        roughness: 1,
        side: original.side,
        transparent: slot.owned || opacity < 1 || textureAlpha || original.transparent,
        vertexColors: false,
      });
      if (tinted) material.color.setRGB(colour.r / 255, colour.g / 255, colour.b / 255, 'srgb');
      material.name = `ServerObjectMaterial:${index}`;
      this.assign(target, index, material);
      slot.materials.push(material);
    }
  }

  private restore(): void {
    for (const target of this.targets) target.mesh.material = target.array ? target.original : target.original[0];
    this.targets = [];
    for (const slot of this.slots.values()) {
      for (const material of slot.materials) material.dispose();
      slot.materials = [];
    }
  }
}
