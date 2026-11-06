// @vitest-environment jsdom
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, PerspectiveCamera, Sprite, Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EnterVehicleSystem } from './enter-vehicle.system';
import type { VehicleLampSource } from './vehicle-lamp.system';

import { VehicleHeadlightSystem } from './vehicle-headlight.system';
import { VehicleLampSystem } from './vehicle-lamp.system';
import { vehicleParameterOverride } from './vehicle-parameter-policy';

interface LampModel {
  geometry: BoxGeometry;
  halfExtents: readonly [number, number, number];
  head: MeshStandardMaterial;
  object: Group;
  tail: MeshStandardMaterial;
}

const config = () => ({ coronaIntensity: 0.8, coronaSize: 0.28, intensity: 1 });
const owned: VehicleLampSystem[] = [];
const models: LampModel[] = [];
function model(): LampModel {
  const geometry = new BoxGeometry(0.2, 0.1, 0.1),
    object = new Group();
  const head = new MeshStandardMaterial(),
    tail = new MeshStandardMaterial();
  head.userData.lightType = 'head';
  tail.userData.lightType = 'tail';
  object.add(new Mesh(geometry, head), new Mesh(geometry, tail));
  object.userData.headlightDummy = [0.8, 2, 0.2];
  object.userData.taillightDummy = [0.7, -2, 0.2];
  const value = { geometry, halfExtents: [1, 2, 0.7] as const, head, object, tail };
  models.push(value);

  return value;
}
function setup(source: (target: ReturnType<typeof model>) => VehicleLampSource) {
  const camera = new PerspectiveCamera(),
    root = new Group(),
    target = model();
  root.add(target.object);
  camera.position.set(0, 10, 3);
  camera.updateMatrixWorld(true);
  const system = new VehicleLampSystem(source(target), root, config, 1, camera);
  owned.push(system);

  return { camera, root, system, target };
}
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    createRadialGradient: () => ({
      addColorStop: (): void => {
        /* Texture rasterization is outside this material-state test. */
      },
    }),
    fillRect: (): void => {
      /* Texture rasterization is outside this material-state test. */
    },
    fillStyle: '',
  } as unknown as CanvasRenderingContext2D);
});
afterEach(() => {
  for (const system of owned.splice(0)) system.dispose();
  for (const target of models.splice(0)) {
    target.geometry.dispose();
    target.head.dispose();
    target.tail.dispose();
  }
  vi.restoreAllMocks();
});
describe('per-model vehicle lamp rendering', () => {
  describe('negative cases', () => {
    it('explicit false defeats nighttime auto without changing another target or params', () => {
      const params = Object.freeze({ doors: 1, engine: 0, lights: 0 });
      const h = setup((target) => ({
        automaticOn: () => true,
        override: () => vehicleParameterOverride(params.lights),
        target: () => target,
      }));
      const other = model();
      h.root.add(other.object);
      h.system.update();
      expect(h.target.head.emissive.getHex()).toBe(0);
      expect(other.head.emissive.getHex()).toBe(0);
      expect(params).toEqual({ doors: 1, engine: 0, lights: 0 });
      expect(h.root.children.filter((child) => child.name === 'HeadlightCorona' && child.visible)).toHaveLength(0);
    });
    it('null target overrides explicit on and retires the formerly lit model', () => {
      let visible = true;
      const h = setup((target) => ({
        automaticOn: () => false,
        override: () => true,
        target: () => (visible ? target : null),
      }));
      h.system.update();
      expect(h.target.head.emissive.getHex()).not.toBe(0);
      visible = false;
      h.system.update();
      expect(h.target.head.emissive.getHex()).toBe(0);
      expect(h.root.children.filter((child) => child.name === 'HeadlightCorona' && child.visible)).toHaveLength(0);
    });
    it('restores borrowed emission exactly on off, target switch and disposal without disposing model data', () => {
      let on = true;
      let current: LampModel;
      const h = setup((target) => {
        current = target;

        return { automaticOn: () => on, target: () => current };
      });
      h.target.head.emissive.setRGB(0.13, 0.27, 0.41);
      h.target.head.emissiveIntensity = 0.37;
      h.target.tail.emissive.setRGB(0.19, 0.31, 0.43);
      h.target.tail.emissiveIntensity = 0.73;
      const originalHead = h.target.head.emissive.clone(),
        originalTail = h.target.tail.emissive.clone();
      let disposals = 0;
      h.target.head.addEventListener('dispose', () => disposals++);
      h.target.geometry.addEventListener('dispose', () => disposals++);
      h.system.update();
      on = false;
      h.system.update();
      expect(h.target.head.emissive.equals(originalHead)).toBe(true);
      expect(h.target.head.emissiveIntensity).toBe(0.37);
      expect(h.target.tail.emissive.equals(originalTail)).toBe(true);
      expect(h.target.tail.emissiveIntensity).toBe(0.73);
      on = true;
      h.system.update();
      const replacement = model();
      h.root.add(replacement.object);
      current = replacement;
      h.system.update();
      expect(h.target.head.emissive.equals(originalHead)).toBe(true);
      expect(h.target.tail.emissiveIntensity).toBe(0.73);
      h.system.dispose();
      expect(replacement.head.emissive.getHex()).toBe(0);
      expect(disposals).toBe(0);
    });
    it('dispose is idempotent, removes owned sprites/texture once and cannot relight the model', () => {
      const h = setup((target) => ({ automaticOn: () => false, override: () => true, target: () => target }));
      h.system.update();
      const sprites = h.root.children.filter((child) => child instanceof Sprite) as Sprite[];
      let maps = 0,
        materials = 0,
        modelMaterials = 0;
      sprites[0].material.map!.addEventListener('dispose', () => maps++);
      sprites.forEach((sprite) => sprite.material.addEventListener('dispose', () => materials++));
      h.target.head.addEventListener('dispose', () => modelMaterials++);
      h.system.dispose();
      h.system.dispose();
      h.system.update();
      expect(maps).toBe(1);
      expect(materials).toBe(4);
      expect(modelMaterials).toBe(0);
      expect(h.target.head.emissive.getHex()).toBe(0);
      expect(h.root.children.filter((child) => child instanceof Sprite)).toHaveLength(0);
    });
  });
  describe('positive cases', () => {
    it('live explicit on/off/unset on the same model returns to the supplied automatic fallback', () => {
      let night = false,
        value = 1;
      const h = setup((target) => ({
        automaticOn: () => night,
        override: () => vehicleParameterOverride(value),
        target: () => target,
      }));
      for (const [next, automatic, expected] of [
        [1, false, true],
        [0, true, false],
        [-1, true, true],
        [-1, false, false],
        [1, false, true],
      ] as const) {
        value = next;
        night = automatic;
        h.system.update();
        expect(h.target.head.emissive.getHex() !== 0).toBe(expected);
      }
    });
    it('defaults to automatic behavior when no override callback is supplied', () => {
      const h = setup((target) => ({ automaticOn: () => true, target: () => target }));
      h.system.update();
      expect(h.target.head.emissive.getHex()).toBe(0xfff2d0);
      expect(h.target.tail.emissiveIntensity).toBe(0.6);
    });
    it('retains independent per-model states and existing tail brake brightness', () => {
      let braking = false;
      const a = setup((target) => ({
        automaticOn: () => false,
        braking: () => braking,
        override: () => true,
        target: () => target,
      }));
      const b = setup((target) => ({ automaticOn: () => true, override: () => false, target: () => target }));
      a.system.update();
      b.system.update();
      expect(a.target.head.emissive.getHex()).not.toBe(0);
      expect(b.target.head.emissive.getHex()).toBe(0);
      braking = true;
      a.system.update();
      expect(a.target.tail.emissiveIntensity).toBe(2);
      expect(b.target.tail.emissive.getHex()).toBe(0);
    });
    it('projects actual lamp dummies correctly across separate translated/rotated/scaled roots', () => {
      const h = setup((target) => ({ automaticOn: () => false, override: () => true, target: () => target }));
      const scene = new Group(),
        wrapper = new Group();
      scene.add(wrapper, h.root);
      wrapper.add(h.target.object);
      wrapper.position.set(8, 4, 2);
      wrapper.rotation.z = Math.PI / 2;
      wrapper.scale.setScalar(2);
      h.root.position.set(-2, 3, 1);
      h.root.rotation.x = -Math.PI / 2;
      h.target.object.position.set(1, 2, 0);
      scene.updateMatrixWorld(true);
      h.system.update();
      const frontWorld = h.target.object.localToWorld(new Vector3(0.8, 2, 0.2));
      const frontExpected = h.root.worldToLocal(frontWorld);
      const first = h.root.children.find((child) => child.name === 'HeadlightCorona')!;
      expect(first.position.distanceTo(frontExpected)).toBeLessThan(1e-9);
    });
    it('switches model targets without leaving old glass lit', () => {
      let current: ReturnType<typeof model>;
      const h = setup((target) => {
        current = target;

        return { automaticOn: () => true, target: () => current };
      });
      h.system.update();
      const replacement = model();
      h.root.add(replacement.object);
      current = replacement;
      h.system.update();
      expect(h.target.head.emissive.getHex()).toBe(0);
      expect(replacement.head.emissive.getHex()).not.toBe(0);
    });
  });
});
describe('broken lamp coronas', () => {
  const none = { frontLeft: false, frontRight: false, rearLeft: false, rearRight: false };
  /** Corona order mirrors native `isRight`: [frontRight, frontLeft, rearRight, rearLeft]. */
  const visible = (root: Group): number[] =>
    root.children
      .filter((child) => child.name === 'HeadlightCorona')
      .flatMap((child, index) => (child.visible ? [index] : []));
  function lit(broken: () => null | Partial<Record<keyof typeof none, boolean>> | undefined) {
    const h = setup((target) => ({ automaticOn: () => false, broken, override: () => true, target: () => target }));
    const view = (side: 'front' | 'rear'): number[] => {
      h.camera.position.set(0, side === 'front' ? 10 : -10, 3);
      h.camera.updateMatrixWorld(true);
      h.system.update();

      return visible(h.root);
    };

    return { ...h, view };
  }
  describe('negative cases', () => {
    it('keeps every corona when no lamp is broken, with or without the callback', () => {
      const intact = lit(() => none);
      expect(intact.view('front')).toEqual([0, 1]);
      expect(intact.view('rear')).toEqual([2, 3]);
      const absent = setup((target) => ({ automaticOn: () => false, override: () => true, target: () => target }));
      absent.system.update();
      expect(visible(absent.root)).toEqual([0, 1]);
    });
    it.each([
      ['frontRight', 'front', [1]],
      ['frontLeft', 'front', [0]],
      ['rearRight', 'rear', [3]],
      ['rearLeft', 'rear', [2]],
    ] as const)('a broken %s lamp hides only its own corona', (key, side, expected) => {
      const h = lit(() => ({ ...none, [key]: true }));
      expect(h.view(side)).toEqual(expected);
    });
    it('hides all four coronas when every lamp is broken but never touches the glass', () => {
      const h = lit(() => ({ frontLeft: true, frontRight: true, rearLeft: true, rearRight: true }));
      expect(h.view('front')).toEqual([]);
      expect(h.view('rear')).toEqual([]);
      expect(h.target.head.emissive.getHex()).toBe(0xfff2d0);
      expect(h.target.tail.emissive.getHex()).toBe(0xff1808);
    });
    it('treats a null, empty or partial broken report as intact', () => {
      for (const report of [null, undefined, {}, { frontRight: undefined }]) {
        const h = lit(() => report);
        expect(h.view('front')).toEqual([0, 1]);
      }
    });
    it('draws no corona for a broken lamp on a model that is switched off', () => {
      const h = setup((target) => ({
        automaticOn: () => false,
        broken: () => ({ ...none, frontRight: true }),
        override: () => false,
        target: () => target,
      }));
      h.system.update();
      expect(visible(h.root)).toEqual([]);
      expect(h.target.head.emissive.getHex()).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('returns the light when the same lamp is repaired on a later frame', () => {
      let broken = true;
      const h = lit(() => ({ ...none, frontRight: broken }));
      expect(h.view('front')).toEqual([1]);
      broken = false;
      expect(h.view('front')).toEqual([0, 1]);
      broken = true;
      expect(h.view('front')).toEqual([1]);
    });
    it('keeps braking brightness on the surviving rear lamp', () => {
      let braking = false;
      const h = setup((target) => ({
        automaticOn: () => false,
        braking: () => braking,
        broken: () => ({ ...none, rearLeft: true }),
        override: () => true,
        target: () => target,
      }));
      h.camera.position.set(0, -10, 3);
      h.camera.updateMatrixWorld(true);
      h.system.update();
      const rear = h.root.children.filter((child) => child.name === 'HeadlightCorona') as Sprite[];
      const dim = rear[2].material.opacity;
      braking = true;
      h.system.update();
      expect(visible(h.root)).toEqual([2]);
      expect(rear[2].material.opacity).toBeGreaterThan(dim);
      expect(h.target.tail.emissiveIntensity).toBe(2);
    });
  });
});

describe('occupied headlight adapter', () => {
  it('keeps the old six-argument automatic contract and queries the live active override only while seated', () => {
    const target = model();
    let calls = 0,
      lights = 1,
      seated = false;
    const enter = {
      getActive: () => target,
      isBraking: () => false,
      isSeated: () => seated,
    } as unknown as EnterVehicleSystem;
    const camera = new PerspectiveCamera(),
      root = new Group();
    root.add(target.object);
    const system = new VehicleHeadlightSystem(
      enter,
      () => false,
      root,
      config,
      1,
      camera,
      () => {
        calls++;

        return vehicleParameterOverride(lights);
      },
    );
    owned.push(system);
    system.update();
    expect(calls).toBe(0);
    expect(target.head.emissive.getHex()).toBe(0);
    seated = true;
    system.update();
    expect(target.head.emissive.getHex()).not.toBe(0);
    lights = 0;
    system.update();
    expect(target.head.emissive.getHex()).toBe(0);
    lights = -1;
    system.update();
    expect(target.head.emissive.getHex()).toBe(0);
    const auto = new VehicleHeadlightSystem(enter, () => true, root, config, 1, camera);
    owned.push(auto);
    auto.update();
    expect(target.head.emissive.getHex()).not.toBe(0);
  });
});
