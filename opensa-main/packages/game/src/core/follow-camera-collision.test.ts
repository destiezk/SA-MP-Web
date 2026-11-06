import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';

import { FollowCameraCollision, type FollowCameraCollisionQuery } from './follow-camera-collision';

function setup(query: FollowCameraCollisionQuery): {
  camera: PerspectiveCamera;
  collision: FollowCameraCollision;
  pivot: Vector3;
  target: Vector3;
} {
  const camera = new PerspectiveCamera(60, 2, 0.5, 8000);
  camera.position.set(0, 1.5, -10);
  camera.lookAt(0, 1.5, 0);
  const collision = new FollowCameraCollision();
  collision.setQuery(query, camera);

  return { camera, collision, pivot: new Vector3(0, 1.5, 0), target: new Vector3() };
}

describe('FollowCameraCollision', () => {
  describe('negative cases', () => {
    it('does not alter camera projection or requested framing when no query is installed', () => {
      const { camera, collision, pivot, target } = setup(() => 2);
      collision.setQuery(null, camera);
      collision.constrain(camera, target, pivot, 1 / 60, 3);
      expect(camera.position.toArray()).toEqual([0, 1.5, -10]);
      expect(camera.near).toBe(0.5);
    });

    it('never eases through an approaching obstacle and can collapse safely to the pivot', () => {
      let limit: null | number = null;
      const { camera, collision, pivot, target } = setup((_o, _d, d) => (d < 2 ? null : limit));
      collision.constrain(camera, target, pivot, 1 / 60, 3);
      expect(camera.position.z).toBe(-10);
      limit = 1;
      camera.position.set(0, 1.5, -10);
      collision.constrain(camera, target, pivot, 1 / 60, 3);
      expect(camera.position.z).toBeCloseTo(-0.97);
      limit = 0;
      camera.position.set(0, 1.5, -10);
      collision.constrain(camera, target, pivot, 1 / 60, 3);
      expect(camera.position.toArray()).toEqual(pivot.toArray());
      expect(camera.quaternion.toArray().every(Number.isFinite)).toBe(true);
    });

    it('forgets a compressed distance and restores the previous near plane when reset', () => {
      const { camera, collision, pivot, target } = setup((_o, _d, d) => (d < 2 ? null : 2));
      collision.constrain(camera, target, pivot, 1 / 60, 3);
      expect(camera.near).toBe(0.1);
      collision.reset(camera);
      expect(camera.near).toBe(0.5);
      collision.setQuery(() => null, camera);
      camera.position.set(0, 1.5, -10);
      collision.constrain(camera, target, pivot, 1 / 60, 3);
      expect(camera.position.z).toBe(-10);
    });
  });

  describe('positive cases', () => {
    it('converts scene coordinates to native GTA once and encloses all near-plane corners', () => {
      const query = vi.fn<FollowCameraCollisionQuery>(() => null);
      const { camera, collision, pivot, target } = setup(query);
      target.set(2536, 14, -1692);
      pivot.copy(target).add(new Vector3(0, 1.5, 0));
      camera.position.copy(pivot).add(new Vector3(0, 0, -10));
      collision.constrain(camera, target, pivot, 1 / 60, 3);
      expect(query.mock.calls[0].slice(0, 3)).toEqual([[2536, 1692, 14], [0, -0, 1], 1.5]);
      expect(query.mock.calls[1].slice(0, 3)).toEqual([[2536, 1692, 15.5], [0, 1, 0], 10]);
      const radius = query.mock.calls[1][3];
      const halfHeight = Math.tan(Math.PI / 6) * 0.1;
      expect(radius).toBeCloseTo(Math.hypot(0.1, halfHeight, halfHeight * camera.aspect), 8);
      expect(camera.position.distanceTo(pivot)).toBeCloseTo(10);
    });

    it('constrains the raised pivot below a ceiling before casting the orbit', () => {
      const query = vi.fn<FollowCameraCollisionQuery>((_origin, direction) => (direction[2] > 0.9 ? 0.8 : null));
      const { camera, collision, pivot, target } = setup(query);
      collision.constrain(camera, target, pivot, 1 / 60, 3);
      expect(pivot.y).toBeCloseTo(0.77);
      expect(camera.position.y).toBeCloseTo(0.77);
      expect(camera.position.z).toBeCloseTo(-10);
    });

    it('recovers smoothly after removal while retaining requested zoom and respecting immediate zoom-in', () => {
      let obstructed = true;
      const { camera, collision, pivot, target } = setup((_o, _d, d) => (d < 2 || !obstructed ? null : 3));
      collision.constrain(camera, target, pivot, 1 / 60, 3);
      expect(camera.position.z).toBeCloseTo(-2.97);
      obstructed = false;
      camera.position.set(0, 1.5, -10);
      collision.constrain(camera, target, pivot, 0.1, 3);
      expect(camera.position.z).toBeLessThan(-2.97);
      expect(camera.position.z).toBeGreaterThan(-10);
      for (let i = 0; i < 120; i++) {
        camera.position.set(0, 1.5, -10);
        collision.constrain(camera, target, pivot, 1 / 60, 3);
      }
      expect(camera.position.z).toBeCloseTo(-10, 1);
      camera.position.set(0, 1.5, -1);
      collision.constrain(camera, target, pivot, 1 / 60, 3);
      expect(camera.position.z).toBeCloseTo(-1);
    });
  });
});
