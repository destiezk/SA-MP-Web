import {
  AmbientLight,
  Box3,
  DirectionalLight,
  Euler,
  Group,
  type Material,
  Matrix4,
  type Mesh,
  type Object3D,
  PerspectiveCamera,
  Quaternion,
  Scene,
  type Skeleton,
  type Texture,
  Vector3,
  WebGLRenderer,
} from 'three';

import type { ModelPreviewParams, PreviewRenderer, PreviewSubject } from './model-preview';

/** The slice of `THREE.WebGLRenderer` the preview needs — the seam for fakes. */
export interface PreviewGl {
  /** Fraction (0..1) of canvas pixels with alpha > 0 after the last render (blank-render detection). */
  alphaCoverage?(): number;
  dispose(): void;
  readonly domElement: {
    addEventListener?(type: string, listener: () => void): void;
    removeEventListener?(type: string, listener: () => void): void;
    toDataURL(type?: string): string;
  };
  forceContextLoss?(): void;
  getContext?(): { isContextLost?(): boolean };
  /** `THREE.WebGLRenderer.info` (GPU resource counters). */
  readonly info?: { memory: { geometries: number; textures: number }; programs?: null | readonly unknown[] };
  render(scene: Scene, camera: PerspectiveCamera): void;
}

export type PreviewGlFactory = (size: number) => PreviewGl;

/** A drawable model: the object tree to render plus the loader's cleanup. */
export interface ThreePreviewSubject extends PreviewSubject {
  /** Native Z-up model space (front = +Y), as `loadCharacter` / `loadVehicle` return it. */
  object: Object3D;
}

/** Vertical field of view of the preview camera (tuning constant, UNKNOWN native value). */
export const PREVIEW_FOV_DEG = 25;
/** Padding around the framed model (1 = touches the tile edge at zoom 1). */
export const PREVIEW_MARGIN = 1.08;
/** Render target edge in pixels. */
export const PREVIEW_SIZE_PX = 128;

/** A ped whose head-pelvis axis is within this angle of +Z is already standing. */
const STANDING_COS = Math.cos((30 * Math.PI) / 180);
const MIN_COVERAGE = 0.002;

interface Placement {
  centre: Vector3;
  half: Vector3;
  stand: Quaternion;
}

interface SkinnedLike {
  boundingBox: Box3 | null;
  computeBoundingBox(): void;
  isSkinnedMesh?: boolean;
  skeleton?: Skeleton;
}

/** Cumulative disposals done by {@link disposeObjectTree} (published under `gpu` in the diagnostics). */
export const disposalCounts = { geometries: 0, materials: 0, textures: 0 };

/** Thrown by the renderer for a model that can never be drawn (empty or non-finite bounds): no retries. */
export class UnrenderableSubject extends Error {
  readonly unrenderable = true;

  constructor(reason: string) {
    super(`unrenderable model: ${reason}`);
  }
}

/**
 * Free everything a loaded model built: geometries, materials and (when
 * `textures`) every texture any material references (`map`, `emissiveMap`,
 * `alphaMap`, ... : all texture-valued properties are walked, not just `map`).
 * `shared` marks textures other models also use (the generic `vehicle.txd`
 * map is cached by the adapter and shared with the world): those are never
 * disposed. A vehicle's OWN textures are built fresh per load and must go, or
 * each distinct (model, paint) leaks GL textures in the preview context.
 */
export function disposeObjectTree(
  object: Object3D,
  options: { shared?: (texture: Texture) => boolean; textures: boolean },
): { geometries: number; materials: number; textures: number } {
  const textures = new Set<Texture>();
  const geometries = new Set<unknown>();
  const materials = new Set<Material>();
  object.traverse((node) => {
    const mesh = node as Partial<Mesh>;
    if (mesh.geometry !== undefined) {
      geometries.add(mesh.geometry);
    }
    for (const material of Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []) {
      materials.add(material);
      for (const value of Object.values(material)) {
        if ((value as null | Partial<Texture>)?.isTexture === true) {
          textures.add(value as Texture);
        }
      }
    }
  });
  for (const geometry of geometries) {
    (geometry as { dispose(): void }).dispose();
  }
  for (const material of materials) {
    material.dispose();
  }
  let freed = 0;
  if (options.textures) {
    for (const texture of textures) {
      if (options.shared?.(texture) !== true) {
        texture.dispose();
        freed += 1;
      }
    }
  }
  disposalCounts.geometries += geometries.size;
  disposalCounts.materials += materials.size;
  disposalCounts.textures += freed;

  return { geometries: geometries.size, materials: materials.size, textures: freed };
}

/**
 * Estimated bytes held by a tree: geometry attribute/index arrays plus texture
 * pixel data (mipmaps of compressed textures, raw data of data textures), each
 * shared texture/geometry counted once. Drives the loaded-model pool byte cap.
 */
export function estimateObjectBytes(object: Object3D): number {
  const seen = new Set<unknown>();
  let total = 0;
  const add = (key: unknown, bytes: number): void => {
    if (!seen.has(key)) {
      seen.add(key);
      total += bytes;
    }
  };
  object.traverse((node) => {
    const mesh = node as Partial<Mesh>;
    const geometry = mesh.geometry;
    if (geometry !== undefined) {
      for (const attribute of Object.values(geometry.attributes)) {
        add(attribute, attribute.array.byteLength);
      }
      if (geometry.index) {
        add(geometry.index, geometry.index.array.byteLength);
      }
    }
    const materials: Material[] = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const material of materials) {
      const map = (material as { map?: null | Texture }).map;
      if (map) {
        const image = map.image as null | { data?: { byteLength: number } };
        const mipmaps = (map as { mipmaps?: { data?: { byteLength: number } }[] }).mipmaps;
        const bytes =
          mipmaps !== undefined && mipmaps.length > 0
            ? mipmaps.reduce((sum, level) => sum + (level.data?.byteLength ?? 0), 0)
            : (image?.data?.byteLength ?? 0);
        add(map, bytes);
      }
    }
  });

  return total;
}

/**
 * Camera distance from the model centre for the box with half-extents `half`
 * (standing space) turned by `rotation` (degrees): exact per-corner fit, so
 * every corner of the rotated box is inside the frame at zoom 1 (with
 * `PREVIEW_MARGIN` padding). A corner at depth `y` toward the camera (camera
 * on +Y, Z up) and lateral offset `l` needs `(d - y) * tan(fov/2) >= l * margin`.
 * `Zoom` divides that lateral term (zoom 2 = twice as large on screen);
 * RECOLLECTION: the SA-MP wiki calls Zoom "the zoom of the model (default 1.0)".
 */
export function previewDistance(
  half: { x: number; y: number; z: number },
  rotation: { x: number; y: number; z: number },
  zoom: number,
  fovDeg = PREVIEW_FOV_DEG,
): number {
  const tan = Math.tan((fovDeg * Math.PI) / 360);
  const turn = previewEuler(rotation);
  let distance = 0;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const corner = new Vector3(sx * half.x, sy * half.y, sz * half.z).applyEuler(turn);
        const lateral = Math.max(Math.abs(corner.x), Math.abs(corner.z));
        distance = Math.max(distance, corner.y + (lateral * PREVIEW_MARGIN) / (tan * zoom));
      }
    }
  }

  return distance;
}

/**
 * Model rotation: degrees (rx, ry, rz) about the native X/Y/Z axes, composed
 * as Rz * Rx * Ry (three 'ZXY'). RECOLLECTION: SA-MP's `(-16, 0, -55)` is the
 * usual 3/4 showcase view (tilt about X, turn about Z); axis order and sign are
 * unverified and are the first thing to tune against a stock capture.
 */
export function previewEuler(rotation: { x: number; y: number; z: number }): Euler {
  const radians = (degrees: number): number => (degrees * Math.PI) / 180;

  return new Euler(radians(rotation.x), radians(rotation.y), radians(rotation.z), 'ZXY');
}

/**
 * Rotation that stands an authored-lying skinned ped up. Measured on the real
 * DFFs (army, wmycr, bmypol1, wfyri, male01): in bind pose the skeleton lies
 * along +Y (Head at +Y, feet at -Y, hands at +-X, toes forward = +Z), so a
 * camera looking down -Y sees the top of the head. The app stands peds up only
 * by playing the idle clip; this is the clip-less fallback (T-pose). Uses the
 * bones Head, Pelvis, L/R Foot, L/R Toe0; null when they are missing or the
 * ped already stands.
 */
export function standingQuaternion(object: Object3D): null | Quaternion {
  object.updateMatrixWorld(true);
  const at = (name: string): null | Vector3 => object.getObjectByName(name)?.getWorldPosition(new Vector3()) ?? null;
  const head = at('Head');
  const pelvis = at('Pelvis');
  const lFoot = at('L Foot');
  const rFoot = at('R Foot');
  const lToe = at('L Toe0');
  const rToe = at('R Toe0');
  if (head === null || pelvis === null || lFoot === null || rFoot === null || lToe === null || rToe === null) {
    return null;
  }
  const up = head.clone().sub(pelvis);
  if (up.lengthSq() < 1e-8) {
    return null;
  }
  up.normalize();
  if (up.z >= STANDING_COS) {
    return null;
  }
  const forward = lToe.clone().add(rToe).sub(lFoot).sub(rFoot).multiplyScalar(0.5);
  forward.addScaledVector(up, -forward.dot(up));
  if (forward.lengthSq() < 1e-8) {
    return new Quaternion().setFromUnitVectors(up, new Vector3(0, 0, 1));
  }
  forward.normalize();
  const right = new Vector3().crossVectors(forward, up); // facing +Y with Z up, right = +X = Y x Z
  const basis = new Matrix4().makeBasis(right, forward, up); // standing axes expressed in model space

  return new Quaternion().setFromRotationMatrix(basis).invert();
}

/**
 * Bounds of the VISIBLE meshes only (hidden subtrees such as a vehicle's LOD
 * and damage models are skipped: `Box3.setFromObject` counts them and made
 * the model look tiny). Skinned meshes are measured in their current pose.
 */
export function visibleBounds(object: Object3D): Box3 {
  object.updateMatrixWorld(true);
  const box = new Box3();
  const walk = (node: Object3D): void => {
    if (!node.visible) {
      return;
    }
    const mesh = node as Mesh & Partial<SkinnedLike>;
    if (mesh.isMesh === true) {
      let local: Box3 | null = null;
      if (mesh.isSkinnedMesh === true && mesh.computeBoundingBox !== undefined) {
        mesh.skeleton?.update();
        mesh.computeBoundingBox();
        local = mesh.boundingBox ?? null;
      } else {
        if (mesh.geometry.boundingBox === null) {
          mesh.geometry.computeBoundingBox();
        }
        local = mesh.geometry.boundingBox;
      }
      if (local !== null && !local.isEmpty()) {
        box.union(local.clone().applyMatrix4(mesh.matrixWorld));
      }
    }
    for (const child of node.children) {
      walk(child);
    }
  };
  walk(object);

  return box;
}

/** Browser factory: ONE offscreen WebGL context for every preview (alpha canvas, readable after render). */
export const webGlPreviewFactory: PreviewGlFactory = (size) => {
  const renderer = new WebGLRenderer({
    alpha: true,
    antialias: true,
    powerPreference: 'low-power',
    preserveDrawingBuffer: true,
  });
  renderer.setPixelRatio(1);
  renderer.setSize(size, size, false);
  renderer.setClearColor(0x000000, 0);
  const pixels = new Uint8Array(size * size * 4);

  return {
    alphaCoverage: (): number => {
      const gl = renderer.getContext();
      gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let covered = 0;
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i] > 0) {
          covered += 1;
        }
      }

      return covered / (size * size);
    },
    dispose: (): void => renderer.dispose(),
    domElement: renderer.domElement,
    forceContextLoss: (): void => renderer.forceContextLoss(),
    getContext: () => renderer.getContext(),
    info: renderer.info,
    render: (scene, camera): void => renderer.render(scene, camera),
  };
};

/**
 * The shared preview renderer. One scene/camera/lights, one GL context made
 * lazily by `factory`; each `render` mounts the subject in a rotation pivot
 * (stood up if authored lying, centred on its visible bounds), draws, checks
 * the frame is not empty, reads the canvas back as a PNG data URL and unmounts
 * (the subject's own transform is untouched, the scene is left empty even if
 * drawing throws).
 */
export function createThreePreviewRenderer(
  factory: PreviewGlFactory = webGlPreviewFactory,
  size = PREVIEW_SIZE_PX,
): PreviewRenderer<ThreePreviewSubject> {
  const gl = factory(size);
  const scene = new Scene();
  const camera = new PerspectiveCamera(PREVIEW_FOV_DEG, 1, 0.01, 1000);
  camera.up.set(0, 0, 1);
  scene.add(new AmbientLight(0xffffff, 1.6));
  const key = new DirectionalLight(0xffffff, 2.2);
  scene.add(key);
  const placements = new WeakMap<Object3D, Placement>();

  const placementOf = (object: Object3D): Placement => {
    let known = placements.get(object);
    if (known === undefined) {
      object.traverse((node) => {
        node.frustumCulled = false; // skinned bind-pose spheres can be off; the camera frames it explicitly
      });
      const bounds = visibleBounds(object);
      if (bounds.isEmpty() || ![...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite)) {
        throw new UnrenderableSubject('no visible geometry or non-finite bounds');
      }
      const stand = standingQuaternion(object) ?? new Quaternion();
      const standing = new Box3();
      for (const x of [bounds.min.x, bounds.max.x]) {
        for (const y of [bounds.min.y, bounds.max.y]) {
          for (const z of [bounds.min.z, bounds.max.z]) {
            standing.expandByPoint(new Vector3(x, y, z).applyQuaternion(stand));
          }
        }
      }
      const half = standing.getSize(new Vector3()).multiplyScalar(0.5);
      if (![half.x, half.y, half.z].every(Number.isFinite)) {
        throw new UnrenderableSubject('non-finite size');
      }
      known = {
        centre: standing.getCenter(new Vector3()),
        half: new Vector3(Math.max(half.x, 0.01), Math.max(half.y, 0.01), Math.max(half.z, 0.01)),
        stand,
      };
      placements.set(object, known);
    }

    return known;
  };

  return {
    dispose(): void {
      scene.clear();
      gl.dispose();
      gl.forceContextLoss?.();
    },
    isLost: (): boolean => gl.getContext?.().isContextLost?.() === true,
    render(subject: ThreePreviewSubject, params: ModelPreviewParams): null | string {
      if (gl.getContext?.().isContextLost?.() === true) {
        return null;
      }
      const { centre, half, stand } = placementOf(subject.object);
      const inner = new Group();
      inner.quaternion.copy(stand);
      inner.position.copy(centre).negate();
      inner.add(subject.object);
      const pivot = new Group();
      pivot.rotation.copy(previewEuler(params.rotation));
      pivot.add(inner);
      scene.add(pivot);
      const distance = previewDistance(half, params.rotation, params.zoom);
      const radius = half.length();
      camera.position.set(0, distance, 0); // looks down -Y at a model whose front is +Y
      camera.near = Math.max(distance - radius, 0.01);
      camera.far = distance + radius * 2;
      camera.lookAt(0, 0, 0);
      camera.updateProjectionMatrix();
      key.position.set(-distance * 0.6, distance, distance * 0.8);
      try {
        gl.render(scene, camera);
        const coverage = gl.alphaCoverage?.();
        if (coverage !== undefined && coverage < MIN_COVERAGE) {
          return null; // drew nothing (texture/shader failure): the caller retries, never caches a blank
        }

        return gl.domElement.toDataURL('image/png');
      } finally {
        scene.remove(pivot);
        inner.remove(subject.object);
      }
    },
    stats(): Record<string, number> {
      return {
        disposedGeometries: disposalCounts.geometries,
        disposedMaterials: disposalCounts.materials,
        disposedTextures: disposalCounts.textures,
        geometries: gl.info?.memory.geometries ?? 0,
        programs: gl.info?.programs?.length ?? 0,
        textures: gl.info?.memory.textures ?? 0,
      };
    },
    watchContext(listener: (lost: boolean) => void): () => void {
      const element = gl.domElement;
      const onLost = (): void => listener(true);
      const onRestored = (): void => listener(false);
      element.addEventListener?.('webglcontextlost', onLost);
      element.addEventListener?.('webglcontextrestored', onRestored);

      return (): void => {
        element.removeEventListener?.('webglcontextlost', onLost);
        element.removeEventListener?.('webglcontextrestored', onRestored);
      };
    },
  };
}
