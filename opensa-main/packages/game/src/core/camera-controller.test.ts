import { Object3D, PerspectiveCamera, Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { InputState } from '../input';
import type { Config } from '../interfaces/config.interface';

import { CameraController, FOLLOW_CLEARANCE_KEY, type FollowCameraCollisionQuery } from './camera-controller';

vi.mock('three/addons/controls/OrbitControls.js', () => ({
  OrbitControls: class {
    target = new Vector3();
    update = vi.fn();
    dispose = vi.fn();
  },
}));

function setup(): {
  camera: PerspectiveCamera;
  controller: CameraController;
  look: (x: number, y: number) => void;
  target: Object3D;
} {
  const config = {
    camera: {
      followDistance: 12,
      followHeight: 1.5,
      followLerp: 3,
      followMaxPolar: 1.5,
      followMinPolar: 0.25,
      followPolar: 1.15,
      followZoom: true,
      followZoomMax: 40,
      followZoomMin: 6,
    },
  } as Config;
  let pendingLook = { x: 0, y: 0 };
  const input: InputState = {
    consumeLook: () => {
      const look = pendingLook;
      pendingLook = { x: 0, y: 0 };

      return look;
    },
    consumeZoom: () => 0,
    isActive: () => false,
    move: () => ({ x: 0, y: 0 }),
  };
  const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 8000);
  const controller = new CameraController(camera, {} as HTMLElement, config, input);
  const target = new Object3D();
  controller.setTarget(target);

  return {
    camera,
    controller,
    look: (x, y): void => {
      pendingLook = { x, y };
    },
    target,
  };
}

beforeEach(() => vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('CameraController collision integration', () => {
  describe('negative cases', () => {
    it('bypasses obstruction for a script camera and restores its existing near plane', () => {
      const { camera, controller } = setup();
      const query = vi.fn<FollowCameraCollisionQuery>(() => null);
      controller.setCollisionQuery(query);
      controller.update(1 / 60);
      expect(camera.near).toBe(0.1);
      query.mockClear();
      controller.setScriptPose({ cut: true, lookAt: new Vector3(10, 20, 0), position: new Vector3(10, 20, 30) });
      controller.update(1 / 60);
      expect(camera.position.toArray()).toEqual([10, 20, 30]);
      expect(camera.near).toBe(0.5);
      expect(query).not.toHaveBeenCalled();
      controller.dispose();
    });

    it('keeps debug and fly cameras detached from collision', () => {
      const { camera, controller } = setup();
      const query = vi.fn<FollowCameraCollisionQuery>(() => null);
      controller.setCollisionQuery(query);
      controller.update(1 / 60);
      query.mockClear();
      controller.setMode('debug');
      controller.update(1 / 60);
      controller.setMode('fly');
      controller.update(1 / 60);
      expect(query).not.toHaveBeenCalled();
      expect(camera.near).toBe(0.5);
      controller.dispose();
    });
  });

  describe('positive cases', () => {
    it('compresses follow while retaining the requested wheel/debug distance', () => {
      const { camera, controller } = setup();
      controller.setCollisionQuery((_origin, _direction, distance) => (distance > 2 ? 3 : null));
      controller.update(1 / 60);
      expect(camera.position.distanceTo(new Vector3(0, 1.5, 0))).toBeCloseTo(2.97);
      expect(controller.getDistance()).toBe(12);
      controller.setDistance(20);
      controller.update(1 / 60);
      expect(controller.getDistance()).toBe(20);
      expect(camera.position.distanceTo(new Vector3(0, 1.5, 0))).toBeCloseTo(2.97);
      controller.dispose();
    });

    it('resets compressed distance when the follow target changes for spectating', () => {
      const { camera, controller } = setup();
      let hit = true;
      controller.setCollisionQuery((_origin, _direction, distance) => (distance > 2 && hit ? 3 : null));
      controller.update(1 / 60);
      hit = false;
      const target = new Object3D();
      target.position.set(200, 10, 300);
      controller.setTarget(target);
      controller.update(1 / 60);
      expect(camera.position.distanceTo(new Vector3(200, 11.5, 300))).toBeCloseTo(12);
      controller.dispose();
    });

    it('retains aim pitch and query clearance and resumes follow after script release', () => {
      const { camera, controller } = setup();
      const query = vi.fn<FollowCameraCollisionQuery>(() => null);
      controller.setCollisionQuery(query);
      controller.setAiming(true);
      vi.spyOn(performance, 'now').mockReturnValue(1000);
      controller.update(1);
      expect(camera.position.y).toBeCloseTo(1.5 + 12 * Math.cos(1.5));
      expect(query).toHaveBeenCalledTimes(2);
      controller.setScriptPose({ cut: true, lookAt: null, position: new Vector3(1, 2, 3) });
      controller.update(1 / 60);
      controller.setScriptPose(null);
      controller.update(1 / 60);
      expect(camera.near).toBe(0.1);
      expect(query).toHaveBeenCalledTimes(4);
      controller.dispose();
      vi.restoreAllMocks();
    });
  });
});

describe('CameraController weapon aim pitch', () => {
  describe('negative cases', () => {
    it('does not re-level a manually chosen pitch after the follow grace period or repeated aim calls', () => {
      const { camera, controller, look } = setup();
      const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
      controller.setAiming(true);
      controller.update(1);
      look(0, 75);
      controller.update(1 / 60);
      const chosenRay = camera.getWorldDirection(new Vector3());
      expect(chosenRay.y).toBeLessThan(0);
      now.mockReturnValue(2000);
      controller.setAiming(true);
      controller.update(1);
      expect(camera.getWorldDirection(new Vector3()).distanceTo(chosenRay)).toBeLessThan(1e-10);
      controller.dispose();
    });

    it('restores both ordinary follow pitch limits when aim is released', () => {
      const { camera, controller, look } = setup();
      for (const [pixels, followPolar] of [
        [-1000, 1.5],
        [1000, 0.25],
      ]) {
        controller.setAiming(true);
        look(0, pixels);
        controller.update(1 / 60);
        controller.setAiming(false);
        controller.update(1 / 60);
        expect(camera.getWorldDirection(new Vector3()).y).toBeCloseTo(-Math.cos(followPolar));
      }
      controller.dispose();
    });
  });

  describe('positive cases', () => {
    it('aims the real camera ray above and below the horizon with pointer pitch', () => {
      const { camera, controller, look } = setup();
      controller.setAiming(true);
      controller.update(1);
      look(0, -100);
      controller.update(1 / 60);
      expect(camera.getWorldDirection(new Vector3()).y).toBeCloseTo(-Math.cos(1.9));
      look(0, 200);
      controller.update(1 / 60);
      expect(camera.getWorldDirection(new Vector3()).y).toBeCloseTo(-Math.cos(1.1));
      controller.dispose();
    });

    it('keeps aim away from exact vertical and starts a fresh aim session with level easing', () => {
      const { camera, controller, look } = setup();
      controller.setAiming(true);
      look(0, -1000);
      controller.update(1 / 60);
      expect(camera.getWorldDirection(new Vector3()).y).toBeCloseTo(-Math.cos(Math.PI - 0.05));
      look(0, 2000);
      controller.update(1 / 60);
      expect(camera.getWorldDirection(new Vector3()).y).toBeCloseTo(-Math.cos(0.05));
      controller.setAiming(false);
      controller.setAiming(true);
      controller.update(1);
      expect(camera.getWorldDirection(new Vector3()).y).toBeCloseTo(-Math.cos(1.5));
      controller.dispose();
    });
  });
});

describe('CameraController follow clearance', () => {
  describe('negative cases', () => {
    it('keeps the configured distance for targets without or with an unusable clearance', () => {
      for (const clearance of [undefined, 0, -5, Number.NaN, '20']) {
        const { camera, controller, target } = setup();
        if (clearance !== undefined) target.userData[FOLLOW_CLEARANCE_KEY] = clearance;
        controller.update(1 / 60);
        expect(camera.position.distanceTo(new Vector3(0, 1.5, 0))).toBeCloseTo(12);
        controller.dispose();
      }
    });

    it('does not shrink the orbit when the clearance is smaller than the configured distance', () => {
      const { camera, controller, target } = setup();
      target.userData[FOLLOW_CLEARANCE_KEY] = 5;
      controller.update(1 / 60);
      expect(camera.position.distanceTo(new Vector3(0, 1.5, 0))).toBeCloseTo(12);
      controller.dispose();
    });
  });

  describe('positive cases', () => {
    it('orbits at the clearance when it exceeds the configured distance and the zoom range', () => {
      const { camera, controller, target } = setup();
      target.userData[FOLLOW_CLEARANCE_KEY] = 60;
      controller.update(1 / 60);
      expect(camera.position.distanceTo(new Vector3(0, 1.5, 0))).toBeCloseTo(60);
      expect(controller.getDistance()).toBe(12); // wheel/config distance is untouched
      controller.dispose();
    });
  });
});
