import type { Quaternion } from 'three';

import {
  Box3,
  BoxGeometry,
  DataTexture,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  type PerspectiveCamera,
  type Scene,
  Texture,
  Vector3,
} from 'three';
import { describe, expect, it, vi } from 'vitest';

import type { ModelPreviewParams } from './model-preview';

import {
  createThreePreviewRenderer,
  disposalCounts,
  disposeObjectTree,
  estimateObjectBytes,
  PREVIEW_FOV_DEG,
  PREVIEW_MARGIN,
  previewDistance,
  previewEuler,
  type PreviewGl,
  standingQuaternion,
  type ThreePreviewSubject,
  UnrenderableSubject,
  visibleBounds,
} from './three-preview-renderer';

interface Capture {
  camera: PerspectiveCamera;
  hasSubject: boolean;
  innerOffset: [number, number, number];
  pivotRotation: [number, number, number];
  scene: Scene;
}

function boxSubject(offset: [number, number, number] = [0, 0, 0], size = 2) {
  const mesh = new Mesh(new BoxGeometry(size, size, size), new MeshStandardMaterial());
  mesh.position.set(...offset);
  const object = new Group();
  object.add(mesh);
  const subject: ThreePreviewSubject & { disposed: number } = {
    dispose() {
      subject.disposed += 1;
    },
    disposed: 0,
    object,
  };

  return subject;
}

function fakeGl(options: { lost?: boolean; throwOnRender?: boolean } = {}) {
  const captures: Capture[] = [];
  const dispose = vi.fn();
  const forceContextLoss = vi.fn();
  const gl: PreviewGl = {
    dispose,
    domElement: { toDataURL: (type) => `data:${type};base64,FAKE` },
    forceContextLoss,
    getContext: () => ({ isContextLost: () => options.lost === true }),
    render: (scene, camera) => {
      if (options.throwOnRender) throw new Error('GL');
      const pivot = scene.children.find((child) => child.type === 'Group') as Group;
      const inner = pivot.children[0];
      captures.push({
        camera: camera.clone(),
        hasSubject: inner.children.length === 1,
        innerOffset: inner.position.toArray(),
        pivotRotation: [pivot.rotation.x, pivot.rotation.y, pivot.rotation.z],
        scene,
      });
    },
  };

  return { captures, dispose, forceContextLoss, gl };
}

const params = (overrides: Partial<ModelPreviewParams> = {}): ModelPreviewParams => ({
  color1: -1,
  color2: -1,
  model: 0,
  rotation: { x: 0, y: 0, z: 0 },
  zoom: 1,
  ...overrides,
});

describe('previewDistance / previewEuler', () => {
  describe('positive cases', () => {
    it('fits the nearest corner of the box at zoom 1 and divides only the lateral term by zoom', () => {
      const tan = Math.tan((PREVIEW_FOV_DEG * Math.PI) / 360);
      const cube = { x: 1, y: 1, z: 1 };
      const rotation = { x: 0, y: 0, z: 0 };

      expect(previewDistance(cube, rotation, 1)).toBeCloseTo(1 + PREVIEW_MARGIN / tan, 10);
      expect(previewDistance(cube, rotation, 2)).toBeCloseTo(1 + PREVIEW_MARGIN / tan / 2, 10);
    });

    it('is larger for a bigger box and accounts for the rotated depth (a long box turned 90 degrees sits deeper)', () => {
      const long = { x: 0.5, y: 2.5, z: 0.5 };

      expect(previewDistance(long, { x: 0, y: 0, z: 90 }, 1)).toBeGreaterThan(
        previewDistance(long, { x: 0, y: 0, z: 0 }, 1),
      );
      expect(previewDistance({ x: 2, y: 2, z: 2 }, { x: 0, y: 0, z: 0 }, 1)).toBeGreaterThan(
        previewDistance({ x: 1, y: 1, z: 1 }, { x: 0, y: 0, z: 0 }, 1),
      );
    });

    it('converts degrees to radians in ZXY order', () => {
      const euler = previewEuler({ x: -16, y: 0, z: -55 });

      expect(euler.order).toBe('ZXY');
      expect(euler.x).toBeCloseTo((-16 * Math.PI) / 180, 10);
      expect(euler.z).toBeCloseTo((-55 * Math.PI) / 180, 10);
    });
  });
});

describe('createThreePreviewRenderer', () => {
  describe('negative cases', () => {
    it('returns null without drawing when the GL context is lost', () => {
      const { captures, gl } = fakeGl({ lost: true });
      const renderer = createThreePreviewRenderer(() => gl);

      expect(renderer.render(boxSubject(), params())).toBeNull();
      expect(captures).toHaveLength(0);
    });

    it('leaves the scene empty and the subject unattached even when drawing throws', () => {
      const { gl } = fakeGl({ throwOnRender: true });
      const renderer = createThreePreviewRenderer(() => gl);
      const subject = boxSubject();

      expect(() => renderer.render(subject, params())).toThrow('GL');
      expect(subject.object.parent).toBeNull();
    });

    it('returns null for a frame that drew nothing (alpha coverage ~0) so a blank is never cached', () => {
      const { gl } = fakeGl();
      const blank = createThreePreviewRenderer(() => ({ ...gl, alphaCoverage: () => 0 }));
      const drawn = createThreePreviewRenderer(() => ({ ...gl, alphaCoverage: () => 0.3 }));

      expect(blank.render(boxSubject(), params())).toBeNull();
      expect(drawn.render(boxSubject(), params())).toBe('data:image/png;base64,FAKE');
    });

    it('does not dispose the subject (the loader owns its cleanup)', () => {
      const { gl } = fakeGl();
      const subject = boxSubject();
      createThreePreviewRenderer(() => gl).render(subject, params());

      expect(subject.disposed).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('makes the GL context once, centres the model, and looks down -Y with Z up', () => {
      const factory = vi.fn(() => fakeGl().gl);
      const { captures, gl } = fakeGl();
      factory.mockReturnValue(gl);
      const renderer = createThreePreviewRenderer(factory, 64);
      const subject = boxSubject([5, 7, 3]);
      renderer.render(subject, params());
      renderer.render(subject, params());

      expect(factory).toHaveBeenCalledTimes(1);
      expect(factory).toHaveBeenCalledWith(64);
      const [first] = captures;

      expect(first.hasSubject).toBe(true);
      expect(first.innerOffset).toEqual([-5, -7, -3]);
      expect(first.camera.up.toArray()).toEqual([0, 0, 1]);
      expect(first.camera.position.x).toBe(0);
      expect(first.camera.position.z).toBe(0);
      expect(first.camera.position.y).toBeCloseTo(previewDistance({ x: 1, y: 1, z: 1 }, { x: 0, y: 0, z: 0 }, 1), 6);
    });

    it('applies rotation to the pivot and a larger zoom brings the camera closer', () => {
      const { captures, gl } = fakeGl();
      const renderer = createThreePreviewRenderer(() => gl);
      const subject = boxSubject();
      renderer.render(subject, params({ rotation: { x: -16, y: 0, z: -55 }, zoom: 2 }));
      renderer.render(subject, params({ rotation: { x: -16, y: 0, z: -55 }, zoom: 1 }));

      expect(captures[0].pivotRotation[2]).toBeCloseTo((-55 * Math.PI) / 180, 10);
      expect(captures[0].camera.position.y).toBeLessThan(captures[1].camera.position.y);
    });

    it('detaches pivot and subject after each frame and returns a PNG data URL', () => {
      const { captures, gl } = fakeGl();
      const renderer = createThreePreviewRenderer(() => gl);
      const subject = boxSubject();

      expect(renderer.render(subject, params())).toBe('data:image/png;base64,FAKE');
      expect(captures[0].scene.children.some((child) => child.type === 'Group')).toBe(false);
      expect(subject.object.parent).toBeNull();
    });

    it('releases the GL context on dispose', () => {
      const { dispose, forceContextLoss, gl } = fakeGl();
      createThreePreviewRenderer(() => gl).dispose();

      expect(dispose).toHaveBeenCalledTimes(1);
      expect(forceContextLoss).toHaveBeenCalledTimes(1);
    });
  });
});

describe('disposeObjectTree', () => {
  function tree(): { map: Texture; mesh: Mesh; object: Object3D } {
    const map = new Texture();
    const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ map }));
    const object = new Group();
    object.add(mesh);

    return { map, mesh, object };
  }

  describe('negative cases', () => {
    it('keeps shared textures alive unless asked (vehicle generic textures)', () => {
      const { map, object } = tree();
      const onDispose = vi.fn();
      map.addEventListener('dispose', onDispose);
      disposeObjectTree(object, { textures: false });

      expect(onDispose).not.toHaveBeenCalled();
    });
  });

  describe('positive cases', () => {
    it('frees geometry, materials and (when owned) textures', () => {
      const { map, mesh, object } = tree();
      const events = { geometry: vi.fn(), material: vi.fn(), texture: vi.fn() };
      mesh.geometry.addEventListener('dispose', events.geometry);
      (mesh.material as MeshStandardMaterial).addEventListener('dispose', events.material);
      map.addEventListener('dispose', events.texture);
      disposeObjectTree(object, { textures: true });

      expect(events.geometry).toHaveBeenCalledTimes(1);
      expect(events.material).toHaveBeenCalledTimes(1);
      expect(events.texture).toHaveBeenCalledTimes(1);
    });
  });
});

/**
 * Real measurements (army.dff from gta3.img, `parseDff` + `buildSkinnedClump`, bind pose): the skinned ped
 * LIES along +Y (head +Y, feet -Y, hands +-X, toes forward = +Z), 1.08 x 1.85 x 0.42. The app only stands it
 * up by playing the idle clip (IFP `Normal` -> `Root`); the standing idle pose measures 0.69 x 0.46 x 1.83.
 */
const LYING_ARMY = {
  bones: {
    Head: [0, 0.718, -0.034],
    'L Foot': [0.172, -0.842, -0.067],
    'L Toe0': [0.172, -0.96, 0.045],
    Pelvis: [-0.004, 0.021, -0.017],
    'R Foot': [-0.168, -0.845, -0.061],
    'R Toe0': [-0.168, -0.961, 0.052],
  } as Record<string, number[]>,
  box: { centre: [0, -0.035, -0.04], size: [1.08, 1.85, 0.42] },
} as const;

/** Render with a recording GL: the subject's world box and its corners projected through the real camera. */
function frameOf(subject: ThreePreviewSubject, rotation = { x: 0, y: 0, z: 0 }, zoom = 1) {
  const out: { height: number; ndc: { x: number; y: number }[]; size: Vector3; width: number }[] = [];
  const gl: PreviewGl = {
    dispose: () => undefined,
    domElement: { toDataURL: () => 'data:image/png;base64,AA' },
    render: (scene, camera) => {
      scene.updateMatrixWorld(true);
      camera.updateMatrixWorld(true);
      const box = new Box3();
      const points: Vector3[] = [];
      subject.object.traverse((node) => {
        const mesh = node as Mesh;
        if (!mesh.isMesh || !node.visible) return;
        const position = mesh.geometry.getAttribute('position');
        for (let i = 0; i < position.count; i += 1) {
          points.push(new Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld));
        }
      });
      box.setFromPoints(points);
      const corners = points.map((point) => point.clone().project(camera));
      const xs = corners.map((c) => c.x);
      const ys = corners.map((c) => c.y);
      out.push({
        height: (Math.max(...ys) - Math.min(...ys)) / 2,
        ndc: corners.map((c) => ({ x: c.x, y: c.y })),
        size: box.getSize(new Vector3()),
        width: (Math.max(...xs) - Math.min(...xs)) / 2,
      });
    },
  };
  createThreePreviewRenderer(() => gl).render(subject, params({ rotation, zoom }));

  return out[0];
}

function pedLikeSubject(lying: boolean): ThreePreviewSubject {
  const object = new Group();
  const [sx, sy, sz] = lying ? LYING_ARMY.box.size : [0.69, 0.46, 1.83];
  const mesh = new Mesh(new BoxGeometry(sx, sy, sz), new MeshStandardMaterial());
  if (lying) mesh.position.set(...(LYING_ARMY.box.centre as unknown as [number, number, number]));
  object.add(mesh);
  if (lying) {
    for (const [name, at] of Object.entries(LYING_ARMY.bones)) {
      const bone = new Object3D();
      bone.name = name;
      bone.position.set(at[0], at[1], at[2]);
      object.add(bone);
    }
  }

  return { dispose: () => undefined, object };
}

function vehicleLikeSubject(): ThreePreviewSubject {
  const object = new Group();
  object.add(new Mesh(new BoxGeometry(2.46, 5.19, 1.48), new MeshStandardMaterial())); // sultan, visible parts
  const hiddenLod = new Mesh(new BoxGeometry(40, 40, 40), new MeshStandardMaterial());
  hiddenLod.visible = false; // LOD / damage models are hidden but still inside Box3.setFromObject
  object.add(hiddenLod);

  return { dispose: () => undefined, object };
}

describe('preview framing (synthetic ped-like and vehicle-like boxes, deterministic)', () => {
  describe('negative cases', () => {
    it('a ped that is authored lying along Y is stood up: it is not shown from above (height along Z, not depth)', () => {
      const frame = frameOf(pedLikeSubject(true));

      expect(frame.size.z).toBeGreaterThan(1.7);
      expect(frame.size.y).toBeLessThan(0.6);
    });

    it('hidden LOD/damage meshes do not inflate the framing (the visible vehicle stays large)', () => {
      const frame = frameOf(vehicleLikeSubject());

      expect(Math.max(frame.width, frame.height)).toBeGreaterThan(0.6);
    });

    it('never clips: every box corner is inside the frame for the usual showcase rotation (-16, 0, -55) and for -4,0,-19 at zoom 0.94', () => {
      for (const [subject, rotation, zoom] of [
        [pedLikeSubject(true), { x: -16, y: 0, z: -55 }, 1],
        [pedLikeSubject(false), { x: -4, y: 0, z: -19 }, 0.94],
        [vehicleLikeSubject(), { x: -16, y: 0, z: -55 }, 1],
        [vehicleLikeSubject(), { x: -4, y: 0, z: -19 }, 0.94],
      ] as const) {
        const frame = frameOf(subject, rotation, zoom);

        expect(frame.ndc.every((p) => Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1)).toBe(true);
      }
    });
  });

  describe('positive cases', () => {
    it('a standing ped fills most of the tile height (not a tiny speck): 75..98 %', () => {
      for (const lying of [true, false]) {
        const frame = frameOf(pedLikeSubject(lying));

        expect(frame.height).toBeGreaterThan(0.75);
        expect(frame.height).toBeLessThanOrEqual(0.98);
      }
    });

    it('a vehicle fills most of the tile width at rotation 0 (>= 55 %)', () => {
      const frame = frameOf(vehicleLikeSubject());

      expect(Math.max(frame.width, frame.height)).toBeGreaterThanOrEqual(0.55);
    });

    it('zoom 2 makes the model about twice as large on screen; zoom 0.5 about half', () => {
      const base = frameOf(pedLikeSubject(false)).height;

      expect(frameOf(pedLikeSubject(false), { x: 0, y: 0, z: 0 }, 0.5).height / base).toBeGreaterThan(0.4);
      expect(frameOf(pedLikeSubject(false), { x: 0, y: 0, z: 0 }, 0.5).height / base).toBeLessThan(0.62);
      expect(frameOf(pedLikeSubject(false), { x: 0, y: 0, z: 0 }, 1.5).height / base).toBeGreaterThan(1.3);
    });

    it('the apparent size does not depend on the turn about Z (a spinning preview keeps one size)', () => {
      const heights = [0, 45, 90, 180].map((z) => frameOf(pedLikeSubject(false), { x: 0, y: 0, z }).height);

      expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(0.05);
    });

    it('the front of the ped (toes) faces the camera at rotation 0', () => {
      const subject = pedLikeSubject(true);
      let toeDepth = 0;
      let headDepth = 0;
      const gl: PreviewGl = {
        dispose: () => undefined,
        domElement: { toDataURL: () => 'data:image/png;base64,AA' },
        render: (scene, camera) => {
          scene.updateMatrixWorld(true);
          const toe = subject.object.getObjectByName('L Toe0')?.getWorldPosition(new Vector3()) as Vector3;
          const foot = subject.object.getObjectByName('L Foot')?.getWorldPosition(new Vector3()) as Vector3;
          toeDepth = toe.y - foot.y; // camera is on +Y: positive = toward the camera
          headDepth = (subject.object.getObjectByName('Head')?.getWorldPosition(new Vector3()) as Vector3).z;
          void camera;
        },
      };
      createThreePreviewRenderer(() => gl).render(subject, params());

      expect(toeDepth).toBeGreaterThan(0);
      expect(headDepth).toBeGreaterThan(0.5);
    });
  });
});

describe('standingQuaternion / visibleBounds / estimateObjectBytes', () => {
  describe('negative cases', () => {
    it('does nothing for an already standing ped, a model without the ped bones, or a degenerate skeleton', () => {
      const standing = pedLikeSubject(false).object;
      for (const [name, at] of Object.entries({
        Head: [0, 0, 0.7],
        'L Foot': [0.1, 0, -0.8],
        'L Toe0': [0.1, 0.1, -0.9],
        Pelvis: [0, 0, 0],
        'R Foot': [-0.1, 0, -0.8],
        'R Toe0': [-0.1, 0.1, -0.9],
      })) {
        const bone = new Object3D();
        bone.name = name;
        bone.position.set(at[0], at[1], at[2]);
        standing.add(bone);
      }
      const degenerate = new Group();
      for (const name of ['Head', 'Pelvis', 'L Foot', 'R Foot', 'L Toe0', 'R Toe0']) {
        const bone = new Object3D();
        bone.name = name;
        degenerate.add(bone);
      }

      expect(standingQuaternion(standing)).toBeNull();
      expect(standingQuaternion(vehicleLikeSubject().object)).toBeNull();
      expect(standingQuaternion(degenerate)).toBeNull();
    });

    it('skips hidden subtrees when measuring (a hidden 40 m LOD does not count)', () => {
      const size = visibleBounds(vehicleLikeSubject().object).getSize(new Vector3());

      expect(size.x).toBeCloseTo(2.46, 5);
      expect(size.y).toBeCloseTo(5.19, 5);
    });

    it('counts a texture or geometry shared by two meshes once', () => {
      const geometry = new BoxGeometry(1, 1, 1);
      const map = new DataTexture(new Uint8Array(64), 4, 4);
      const material = new MeshStandardMaterial({ map });
      const object = new Group();
      object.add(new Mesh(geometry, material), new Mesh(geometry, material));
      const single = new Group();
      single.add(new Mesh(geometry, material));

      expect(estimateObjectBytes(object)).toBe(estimateObjectBytes(single));
      expect(estimateObjectBytes(new Group())).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('stands the measured lying army ped up: head toward +Z, toes toward +Y (front), ped height along Z', () => {
      const subject = pedLikeSubject(true);
      const stand = standingQuaternion(subject.object) as Quaternion;
      const at = (name: string): Vector3 =>
        (subject.object.getObjectByName(name)?.getWorldPosition(new Vector3()) as Vector3).applyQuaternion(stand);
      const head = at('Head').sub(at('Pelvis'));
      const toe = at('L Toe0').sub(at('L Foot'));

      expect(head.z).toBeGreaterThan(0.6);
      expect(Math.abs(head.x) + Math.abs(head.y)).toBeLessThan(0.1);
      expect(toe.y).toBeGreaterThan(0.05);
      expect(at('L Foot').x - at('R Foot').x).toBeLessThan(0); // the ped's left foot is at -X when it faces +Y
    });

    it('measures visible parts and sums geometry and texture bytes', () => {
      const geometry = new BoxGeometry(1, 1, 1);
      const map = new DataTexture(new Uint8Array(64), 4, 4);
      const object = new Group();
      object.add(new Mesh(geometry, new MeshStandardMaterial({ map })));
      const geometryBytes =
        Object.values(geometry.attributes).reduce((sum, a) => sum + a.array.byteLength, 0) +
        (geometry.index?.array.byteLength ?? 0);

      expect(estimateObjectBytes(object)).toBe(geometryBytes + 64);
    });
  });
});

/** Texture whose dispose calls are recorded (three dispatches a 'dispose' event). */
function recordedTexture(name: string, log: string[]): Texture {
  const texture = new DataTexture(new Uint8Array(4), 1, 1);
  texture.name = name;
  texture.addEventListener('dispose', () => log.push(`texture:${name}`));

  return texture;
}

describe('vehicle texture disposal (GL leak per distinct car and paint)', () => {
  /** A car built like `adapter.loadVehicle`: a shared generic map texture plus the car's OWN freshly built textures. */
  function carWith(log: string[]) {
    const generic = recordedTexture('vehiclegeneric256', log);
    const own = [recordedTexture('sultan92body128', log), recordedTexture('sultan92interior', log)];
    const emissive = recordedTexture('sultan92glow', log);
    const object = new Group();
    for (const map of [generic, ...own]) {
      const material = new MeshStandardMaterial({ map });
      material.addEventListener('dispose', () => log.push('material'));
      const geometry = new BoxGeometry();
      geometry.addEventListener('dispose', () => log.push('geometry'));
      object.add(new Mesh(geometry, material));
    }
    (object.children[0] as Mesh<BoxGeometry, MeshStandardMaterial>).material.emissiveMap = emissive;

    return { emissive, generic, object, own };
  }

  describe('negative cases', () => {
    it('textures:false (the round-1 host call) leaks every texture of the car: nothing texture-side is freed', () => {
      const log: string[] = [];
      disposeObjectTree(carWith(log).object, { textures: false });

      expect(log.filter((entry) => entry.startsWith('texture:'))).toEqual([]);
    });

    it('never disposes the shared generic texture, however many cars are disposed', () => {
      const log: string[] = [];
      const shared = new Set<string>(['vehiclegeneric256']);
      for (let car = 0; car < 5; car += 1) {
        const { object } = carWith(log);
        disposeObjectTree(object, { shared: (texture) => shared.has(texture.name), textures: true });
      }

      expect(log).not.toContain('texture:vehiclegeneric256');
    });
  });

  describe('positive cases', () => {
    it("frees geometries, materials and all of the car's own textures (map AND other texture slots), once each", () => {
      const log: string[] = [];
      const { object } = carWith(log);
      const before = { ...disposalCounts };
      const freed = disposeObjectTree(object, { shared: (t) => t.name === 'vehiclegeneric256', textures: true });

      expect(log.filter((entry) => entry === 'geometry')).toHaveLength(3);
      expect(log.filter((entry) => entry === 'material')).toHaveLength(3);
      expect(log.filter((entry) => entry.startsWith('texture:')).sort()).toEqual([
        'texture:sultan92body128',
        'texture:sultan92glow',
        'texture:sultan92interior',
      ]);
      expect(freed).toEqual({ geometries: 3, materials: 3, textures: 3 });
      expect(disposalCounts.textures - before.textures).toBe(3);
    });

    it('publishes the disposal counters under the renderer stats (gpu)', () => {
      const { gl } = fakeGl();
      const stats = createThreePreviewRenderer(() => gl).stats?.() ?? {};

      expect(stats).toHaveProperty('disposedTextures');
      expect(stats).toHaveProperty('disposedGeometries');
      expect(stats).toHaveProperty('disposedMaterials');
    });
  });
});

describe('renderer: unrenderable models and context events', () => {
  describe('negative cases', () => {
    it('throws UnrenderableSubject (marked unrenderable) for a model with no visible geometry, never drawing', () => {
      const { captures, gl } = fakeGl();
      const renderer = createThreePreviewRenderer(() => gl);
      const hidden = new Group();
      const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
      mesh.visible = false;
      hidden.add(mesh);
      const subject: ThreePreviewSubject = { dispose: () => undefined, object: hidden };

      expect(() => renderer.render(subject, params())).toThrow(UnrenderableSubject);
      expect(captures).toHaveLength(0);
    });

    it('throws UnrenderableSubject for NaN vertex bounds (instead of handing the camera NaN)', () => {
      const { gl } = fakeGl();
      const renderer = createThreePreviewRenderer(() => gl);
      const geometry = new BoxGeometry();
      geometry.getAttribute('position').setX(0, Number.NaN);
      const subject: ThreePreviewSubject = {
        dispose: () => undefined,
        object: new Mesh(geometry, new MeshStandardMaterial()),
      };

      expect(() => renderer.render(subject, params())).toThrow(/unrenderable/);
      try {
        renderer.render(subject, params());
      } catch (error) {
        expect((error as { unrenderable?: boolean }).unrenderable).toBe(true);
      }
    });

    it('stops listening after the unsubscribe', () => {
      const handlers = new Map<string, () => void>();
      const { gl } = fakeGl();
      const element = {
        addEventListener: (type: string, listener: () => void): void => void handlers.set(type, listener),
        removeEventListener: (type: string): void => void handlers.delete(type),
        toDataURL: () => 'data:image/png;base64,AA',
      };
      const renderer = createThreePreviewRenderer(() => ({ ...gl, domElement: element }));
      const unwatch = renderer.watchContext?.(() => undefined);
      unwatch?.();

      expect(handlers.size).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('reports webglcontextlost / webglcontextrestored from the canvas, and isLost follows the context', () => {
      const handlers = new Map<string, () => void>();
      let lost = false;
      const { gl } = fakeGl();
      const element = {
        addEventListener: (type: string, listener: () => void): void => void handlers.set(type, listener),
        removeEventListener: (type: string): void => void handlers.delete(type),
        toDataURL: () => 'data:image/png;base64,AA',
      };
      const renderer = createThreePreviewRenderer(() => ({
        ...gl,
        domElement: element,
        getContext: () => ({ isContextLost: () => lost }),
      }));
      const events: boolean[] = [];
      renderer.watchContext?.((value) => events.push(value));
      lost = true;
      handlers.get('webglcontextlost')?.();

      expect(renderer.isLost?.()).toBe(true);
      lost = false;
      handlers.get('webglcontextrestored')?.();

      expect(events).toEqual([true, false]);
      expect(renderer.isLost?.()).toBe(false);
    });
  });
});
