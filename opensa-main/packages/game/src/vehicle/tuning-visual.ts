import { Group, type Material, Matrix4, type Mesh, type Object3D, Quaternion, type Texture, Vector3 } from 'three';

import type { TuningPlacement, TuningReplaceNode } from './tuning-catalog';
import type { TuningSnapshot } from './tuning-state';
import type { TuningTemplateCache } from './tuning-template-cache';

import { isRenderablePlacement, tuningComponentOf } from './tuning-catalog';
import { placeWheels } from './tuning-wheel';

export interface TuningApplyReport {
  /** Component ids drawn. */
  drawn: readonly number[];
  /** Component ids not drawn, with why. */
  skipped: readonly { id: number; reason: string }[];
  status: 'applied' | 'stale';
}

/** World matrices (vehicle space, column-major 16 numbers) of the car DFF frames components attach to, by lower-case name. */
export type TuningAttachPoints = ReadonlyMap<string, readonly number[]>;

export interface TuningTarget {
  colour: { colour1: number; colour2: number };
  modelName: string;
  /** The built car (vehicle space); components are added under it. */
  object: Object3D;
}

export interface TuningVisualDeps {
  /** `ug_*` / `misc_*` frame matrices of a model, or null when the model has none. */
  loadAttachPoints: (modelName: string) => Promise<null | TuningAttachPoints>;
  /** The single texture of a paintjob remap TXD (index 0-3), or null when it is not available. */
  loadPaintjobTexture?: (modelName: string, index: number) => Promise<null | Texture>;
  onWarn?: (message: string) => void;
  /** carcols palette index -> sRGB 0-255 (white when the index has no row, like the adapter). */
  paintRgb: (index: number) => readonly [number, number, number];
  templates: TuningTemplateCache;
}

/** The four carcols paint markers in material colours (primary, secondary, tertiary, quaternary), as 0xRRGGBB. */
const MARKERS: readonly number[] = [0x3cff00, 0xff00af, 0x00ffff, 0xffff00];
const TUNING_GROUP = 'vehicleTuning';

interface Hidden {
  node: Object3D;
  visible: boolean;
}

/**
 * Draws a vehicle's tuning on its built body: upgrade components at the car's `ug_*` frames, replacement
 * components over the stock node they replace, and the paintjob texture on the body's `remap*` materials.
 * Every call rebuilds the whole layer from fresh clones (own geometry and own materials per instance, so no
 * car shares paint with another); the latest call wins and an older one still loading is discarded.
 */
export class TuningVisual {
  private generation = 0;
  private groups: Group[] = [];
  private hidden: Hidden[] = [];
  private paintedMaterials: { material: Material & { map?: null | Texture }; stock: null | Texture }[] = [];
  private target: null | TuningTarget = null;

  constructor(private readonly deps: TuningVisualDeps) {}

  /** Draw `snapshot` on `target` (replacing whatever this visual drew before). */
  async apply(target: TuningTarget, snapshot: TuningSnapshot): Promise<TuningApplyReport> {
    const generation = ++this.generation;
    const wanted = snapshot.components.flatMap((id) => {
      const placement = tuningComponentOf(id)?.placement ?? null;

      return isRenderablePlacement(placement) ? [{ id, placement }] : [];
    });
    const skipped: { id: number; reason: string }[] = snapshot.components
      .filter((id) => !wanted.some((entry) => entry.id === id))
      .map((id) => ({ id, reason: tuningComponentOf(id)?.placement?.kind === 'state' ? 'state-only' : 'unmapped' }));

    const needsPoints = wanted.some(({ placement }) => attachFrameOf(placement) !== null);
    const [points, templates, paintjob] = await Promise.all([
      needsPoints ? this.deps.loadAttachPoints(target.modelName).catch(() => null) : Promise.resolve(null),
      Promise.all(wanted.map(async ({ id }) => this.deps.templates.get(id))),
      this.loadPaintjob(target.modelName, snapshot.paintjob),
    ]);
    if (generation !== this.generation) {
      return { drawn: [], skipped, status: 'stale' };
    }
    // The old layer stays up while loading; swapping it for the new one is synchronous (no flicker).
    this.clear();
    this.target = target;

    const drawn: number[] = [];
    wanted.forEach(({ id, placement }, index) => {
      const template = templates[index];
      if (template === null) {
        skipped.push({ id, reason: 'model-unavailable' });

        return;
      }
      if (placement.kind === 'wheel') {
        const reason = this.placeWheels(target, template, id);
        if (reason === null) drawn.push(id);
        else skipped.push({ id, reason });

        return;
      }
      const group = this.place(
        target,
        placement,
        points,
        instantiateTemplate(template, target.colour, this.deps.paintRgb),
        id,
      );
      if (typeof group === 'string') {
        skipped.push({ id, reason: group });
      } else {
        group.name = `${TUNING_GROUP}:${id}`;
        this.groups.push(group);
        drawn.push(id);
      }
    });
    if (paintjob !== null) this.swapPaintjob(target.object, paintjob);

    return { drawn, skipped, status: 'applied' };
  }

  /** Remove the drawn layer and restore the stock nodes (the car stays; a later `apply` redraws). */
  clear(): void {
    for (const group of this.groups) {
      group.removeFromParent();
      disposeInstance(group);
    }
    this.groups = [];
    for (const { node, visible } of this.hidden) node.visible = visible;
    this.hidden = [];
    for (const { material, stock } of this.paintedMaterials) {
      material.map = stock;
      material.needsUpdate = true;
    }
    this.paintedMaterials = [];
  }

  /** Forget the target (the car was despawned): an apply still loading is discarded and nothing is touched. */
  dispose(): void {
    this.generation++;
    this.clear();
    this.target = null;
  }

  /** Re-tint the drawn components for a new body colour (the body itself is repainted by the host). */
  repaint(colour: { colour1: number; colour2: number }): void {
    if (this.target === null) return;
    this.target.colour = { ...colour };
    for (const group of this.groups) paintInstance(group, colour, this.deps.paintRgb);
  }

  /** The drawn layer, detached from the car for the duration of `run` (a host repaint that pairs materials by order). */
  async withoutLayer<T>(run: () => Promise<T>): Promise<T> {
    const parents = this.groups.map((group) => ({ group, parent: group.parent }));
    for (const { group } of parents) group.removeFromParent();
    try {
      return await run();
    } finally {
      for (const { group, parent } of parents) if (this.groups.includes(group)) parent?.add(group);
    }
  }

  private hide(node: Object3D): void {
    this.hidden.push({ node, visible: node.visible });
    node.visible = false;
  }

  private async loadPaintjob(modelName: string, index: null | number): Promise<null | Texture> {
    if (index === null || this.deps.loadPaintjobTexture === undefined) return null;
    try {
      return await this.deps.loadPaintjobTexture(modelName, index);
    } catch {
      this.deps.onWarn?.(`paintjob ${index} of ${modelName} unavailable`);

      return null;
    }
  }

  /** Attach one instance; returns the group, or the reason it cannot be drawn. */
  private place(
    target: TuningTarget,
    placement: TuningPlacement,
    points: null | TuningAttachPoints,
    instance: Group,
    id: number,
  ): Group | string {
    const frame = attachFrameOf(placement);
    if (frame !== null) {
      const matrix = points?.get(frame);
      if (matrix === undefined || matrix.length !== 16) {
        disposeInstance(instance);

        return 'no-attach-point';
      }
      setUpgradeTransform(instance, matrix);
      target.object.add(instance);

      return instance;
    }
    if (placement.kind !== 'replace') {
      disposeInstance(instance);

      return 'unmapped';
    }

    return this.replaceStock(target.object, placement.node, instance, id);
  }

  /** The four upgrade wheels on the body's wheel rigs (stock wheel meshes hidden); null when drawn, else the reason. */
  private placeWheels(target: TuningTarget, template: Object3D, id: number): null | string {
    const placed = placeWheels(target.object, () => instantiateTemplate(template, target.colour, this.deps.paintRgb));
    if (typeof placed === 'string') {
      this.deps.onWarn?.(`component ${id}: no wheel rig to replace`);

      return placed;
    }
    for (const { group, stock } of placed) {
      group.name = `${TUNING_GROUP}:${id}`;
      this.hide(stock);
      this.groups.push(group);
    }

    return null;
  }

  private replaceStock(root: Object3D, node: TuningReplaceNode, instance: Group, id: number): Group | string {
    const pivot = root.getObjectByName(node);
    if (pivot !== undefined && pivot.type === 'Group') {
      // A damageable panel: `<node>_ok` / `<node>_dam` under a pivot at the node's frame.
      for (const child of pivot.children) this.hide(child);
      pivot.add(instance);

      return instance;
    }
    const stock = root.getObjectByName(`${node}_ok`);
    if (stock === undefined || stock.parent === null) {
      disposeInstance(instance);
      this.deps.onWarn?.(`component ${id}: no stock ${node} node to replace`);

      return 'no-stock-node';
    }
    this.hide(stock);
    instance.position.copy(stock.position);
    instance.quaternion.copy(stock.quaternion);
    instance.scale.copy(stock.scale);
    stock.parent.add(instance);

    return instance;
  }

  /** Native `remap*` body textures become the paintjob texture; stock maps are restored by `clear`. */
  private swapPaintjob(root: Object3D, texture: Texture): void {
    root.traverse((node) => {
      if (isInsideTuning(node)) return;
      for (const material of materialsOf(node)) {
        const textured = material as Material & { map?: null | Texture };
        if (textured.map && material.name.toLowerCase().startsWith('remap')) {
          this.paintedMaterials.push({ material: textured, stock: textured.map });
          textured.map = texture;
          textured.needsUpdate = true;
        }
      }
    });
  }
}

/**
 * A fresh instance of a template: cloned hierarchy with its own geometry and its own materials (textures stay
 * shared), painted for `colour`. The template is untouched.
 */
export function instantiateTemplate(
  template: Object3D,
  colour: { colour1: number; colour2: number },
  paintRgb: (index: number) => readonly [number, number, number],
): Group {
  const instance = new Group();
  const copy = template.clone(true);
  copy.traverse((node) => {
    const mesh = node as Partial<Mesh>;
    if (mesh.geometry) mesh.geometry = mesh.geometry.clone();
    if (Array.isArray(mesh.material)) mesh.material = mesh.material.map(ownMaterial);
    else if (mesh.material) mesh.material = ownMaterial(mesh.material);
    node.matrixAutoUpdate = true;
  });
  // The component's own frame offset is dropped natively (`CAtomicModelInfo::CreateInstance` gives a fresh
  // identity frame); the geometry is modelled around the attach point.
  for (const child of [...copy.children]) {
    child.position.set(0, 0, 0);
    child.quaternion.identity();
    child.scale.set(1, 1, 1);
    instance.add(child);
  }
  paintInstance(instance, colour, paintRgb);

  return instance;
}

/** The car frame an instance is placed at: a `ug_*` frame, or a `misc_*` node (empty frame, no stock atomic). */
function attachFrameOf(placement: TuningPlacement): null | string {
  if (placement.kind === 'upgrade') return placement.frame;

  return placement.kind === 'replace' && placement.node.startsWith('misc_') ? placement.node : null;
}

function disposeInstance(root: Object3D): void {
  root.traverse((node) => {
    const mesh = node as Partial<Mesh>;
    mesh.geometry?.dispose();
    for (const material of materialsOf(node)) material.dispose();
  });
}

function isInsideTuning(node: Object3D): boolean {
  for (let current: null | Object3D = node; current !== null; current = current.parent) {
    if (current.name.startsWith(`${TUNING_GROUP}:`)) return true;
  }

  return false;
}

function materialsOf(node: Object3D): Material[] {
  const material = (node as Partial<Mesh>).material;
  if (Array.isArray(material)) return material;

  return material ? [material] : [];
}

function ownMaterial(source: Material): Material {
  const material = source.clone();
  const hex = (material as Material & { color?: { getHex: () => number } }).color?.getHex();
  const slot = hex === undefined ? -1 : MARKERS.indexOf(hex);
  if (slot >= 0) material.userData.tuningPaintSlot = slot;

  return material;
}

/** Tint the marker materials: primary / secondary from the car, tertiary / quaternary palette index 0 (the adapter's two-colour rule). */
function paintInstance(
  root: Object3D,
  colour: { colour1: number; colour2: number },
  paintRgb: (index: number) => readonly [number, number, number],
): void {
  const rgb = [paintRgb(colour.colour1), paintRgb(colour.colour2), paintRgb(0), paintRgb(0)];
  root.traverse((node) => {
    for (const material of materialsOf(node)) {
      const slot: unknown = material.userData.tuningPaintSlot;
      const tinted = material as Material & { color?: { setHex: (hex: number) => void } };
      if (typeof slot === 'number' && tinted.color) {
        const [r, g, b] = rgb[slot];
        tinted.color.setHex((r << 16) | (g << 8) | b);
      }
    }
  });
}

/** The upgrade atomic sits at the `ug_*` frame's rotation and position (no scale), `CreateUpgradeAtomic`. */
function setUpgradeTransform(instance: Group, elements: readonly number[]): void {
  const matrix = new Matrix4().fromArray([...elements]);
  const position = new Vector3();
  const quaternion = new Quaternion();
  matrix.decompose(position, quaternion, new Vector3());
  instance.position.copy(position);
  instance.quaternion.copy(quaternion);
  instance.scale.set(1, 1, 1);
}
