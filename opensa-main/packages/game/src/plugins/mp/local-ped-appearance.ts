import type { BufferGeometry, Material, Object3D, Skeleton } from 'three';

import type { CharacterPlacement } from '../../character/orient-character';
import type { CharacterModel } from '../../interfaces/world-adapter.interface';

export interface LocalPedAppearanceOptions {
  /** Initial offline/default model is retained for disconnect and failed-asset fallback. */
  initial: CharacterModel;
  initialSkin?: null | number;
  /** Return an exclusive model instance. Missing mappings/assets must reject rather than silently substitute. */
  load: (skin: number) => Promise<CharacterModel>;
  /** Rebind animation/bones to the committed model before the previous model's resources are released. */
  onChange: (model: CharacterModel) => void;
  placement: CharacterPlacement;
  /** Resource owner decides which geometry/material/skeleton/texture resources are owned or borrowed. */
  release: (model: CharacterModel) => void;
  /** Stable physics/render/follow/attachment root; only the tracked visual child is replaced. */
  root: Object3D;
}

export interface LocalPedAppearanceSnapshot {
  error: null | string;
  renderedSkin: null | number;
  requestedSkin: null | number;
  status: 'default' | 'disposed' | 'failed' | 'loading' | 'ready';
}

/** Server-selected local appearance without replacing the physical character or resetting frame sync. */
export class LocalPedAppearance {
  private current: CharacterModel;
  private disposed = false;
  private error: null | string = null;
  private generation = 0;
  private readonly options: LocalPedAppearanceOptions;
  private readonly released = new WeakSet<CharacterModel>();
  private renderedSkin: null | number;
  private requestedSkin: null | number = null;
  private status: LocalPedAppearanceSnapshot['status'] = 'default';

  constructor(options: LocalPedAppearanceOptions) {
    this.options = options;
    this.current = options.initial;
    this.renderedSkin = options.initialSkin ?? null;
  }

  /** Full teardown; initial model resources still belong to the host. */
  dispose(): void {
    if (this.disposed) return;
    this.reset();
    this.disposed = true;
    this.status = 'disposed';
  }

  /** Disconnect invalidates every pending load and restores the retained offline/default model. */
  reset(): void {
    if (this.disposed) return;
    this.generation++;
    this.requestedSkin = null;
    this.error = null;
    this.swap(this.options.initial);
    this.renderedSkin = this.options.initialSkin ?? null;
    this.status = 'default';
  }

  /** Call on class/server skin changes. Repeated frame snapshots do not restart pending/failed loads. */
  setSkin(skin: number): boolean {
    if (this.disposed || !Number.isSafeInteger(skin) || skin < 0 || this.requestedSkin === skin) return false;
    this.requestedSkin = skin;
    this.error = null;
    this.status = 'loading';
    const generation = ++this.generation;
    if (skin === this.options.initialSkin) {
      try {
        this.swap(this.options.initial);
        this.renderedSkin = skin;
        this.status = 'ready';
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error);
        this.status = 'failed';
      }

      return true;
    }
    void Promise.resolve()
      .then(() => (this.disposed || generation !== this.generation ? null : this.options.load(skin)))
      .then((model) => {
        if (model === null) return;
        if (this.disposed || generation !== this.generation) {
          this.release(model);

          return;
        }
        this.swap(model);
        this.renderedSkin = skin;
        this.status = 'ready';
      })
      .catch((error: unknown) => {
        if (this.disposed || generation !== this.generation) return;
        try {
          this.swap(this.options.initial);
        } catch {
          /* Retain the previous model if host rebinding fails. */
        }
        if (this.current === this.options.initial) this.renderedSkin = this.options.initialSkin ?? null;
        this.error = error instanceof Error ? error.message : String(error);
        this.status = 'failed';
      });

    return true;
  }

  snapshot(): LocalPedAppearanceSnapshot {
    return {
      error: this.error,
      renderedSkin: this.renderedSkin,
      requestedSkin: this.requestedSkin,
      status: this.status,
    };
  }

  private place(object: Object3D): void {
    object.rotation.set(...this.options.placement.rotation);
    object.scale.setScalar(this.options.placement.scale);
    object.position.set(...(this.options.placement.offset ?? [0, 0, 0]));
  }

  private release(model: CharacterModel): void {
    if (model === this.options.initial || model === this.current || this.released.has(model)) return;
    this.released.add(model);
    this.options.release(model);
  }

  private swap(model: CharacterModel): void {
    if (model === this.current) return;
    this.place(model.object);
    const previous = this.current;
    previous.object.removeFromParent();
    this.options.root.add(model.object);
    this.current = model;
    try {
      this.options.onChange(model);
    } catch (error) {
      model.object.removeFromParent();
      this.options.root.add(previous.object);
      this.current = previous;
      this.release(model);
      throw error;
    }
    this.release(previous);
  }
}

const disposedModels = new WeakSet<CharacterModel>();

/** For exclusive adapter-built model instances: geometry/materials/skeletons owned; texture maps borrowed. */
export function disposeOwnedLocalPedModel(model: CharacterModel): void {
  if (disposedModels.has(model)) return;
  disposedModels.add(model);
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  const skeletons = new Set<Skeleton>();
  if (model.skeleton !== null) skeletons.add(model.skeleton);
  model.object.traverse((object) => {
    const mesh = object as Object3D & {
      geometry?: BufferGeometry;
      material?: Material | Material[];
      skeleton?: Skeleton;
    };
    if (mesh.geometry) geometries.add(mesh.geometry);
    for (const material of Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [])
      materials.add(material);
    if (mesh.skeleton) skeletons.add(mesh.skeleton);
  });
  for (const skeleton of skeletons) skeleton.dispose();
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}
