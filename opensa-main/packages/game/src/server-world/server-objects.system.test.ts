import type { Object3D } from 'three';

import { Group, Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import { gtaEulerToQuaternion } from './gta-rotation';
import { FALLBACK_OBJECT_SIZE, ServerObjectsSystem } from './server-objects.system';
import { ObjectAttachmentType, type ServerObject } from './types';

/** Drain the load-swap microtask chain (loader promise -> clone -> attach). */
async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

/** A system on a manual clock rooted at a fresh group. */
function harness(loader: ((modelId: number) => Promise<Object3D>) | null = null): {
  advance: (ms: number) => void;
  entityRoot: Group;
  system: ServerObjectsSystem;
} {
  const entityRoot = new Group();
  let nowMs = 0;
  const system = new ServerObjectsSystem({
    entityRoot,
    loadObjectModel: loader,
    now: (): number => nowMs,
  });

  return {
    advance(ms: number): void {
      nowMs += ms;
    },
    entityRoot,
    system,
  };
}

function serverObject(overrides: Partial<ServerObject> = {}): ServerObject {
  return {
    AttachmentData: {
      id: 0,
      offset: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      syncRotation: false,
      type: ObjectAttachmentType.None,
    },
    CameraCollision: true,
    DrawDistance: 300,
    isDL: true,
    Materials: [],
    MaterialsCount: 0,
    ModelID: 1337,
    ObjectID: 1,
    Position: { x: 0, y: 0, z: 0 },
    Rotation: { x: 0, y: 0, z: 0 },
    ...overrides,
  };
}

describe('ServerObjectsSystem', () => {
  describe('negative cases', () => {
    it('ignores destroy for unknown object ids', () => {
      const h = harness();

      expect(() => h.system.destroy(404)).not.toThrow();
      expect(h.system.poseOf(404)).toBeNull();
    });

    it('ignores move for unknown object ids', () => {
      const h = harness();

      expect(() => h.system.move(404, { x: 1, y: 2, z: 3 }, 10, { x: 0, y: 0, z: 1 })).not.toThrow();
      expect(h.system.poseOf(404)).toBeNull();
    });

    it('ignores stop/setPosition/setRotation for unknown object ids', () => {
      const h = harness();

      expect(() => {
        h.system.stop(404);
        h.system.setPosition(404, { x: 1, y: 1, z: 1 });
        h.system.setRotation(404, { x: 1, y: 1, z: 1 });
      }).not.toThrow();
    });
  });

  describe('positive cases', () => {
    it('creates a wrapper at the protocol position with the GTA euler rotation', () => {
      const h = harness();
      const rotation = { x: 30, y: 45, z: 60 };

      h.system.create(serverObject({ ObjectID: 7, Position: { x: 5, y: 6, z: 7 }, Rotation: rotation }));

      const wrapper = h.entityRoot.getObjectByName('ServerObject:7');
      expect(wrapper).not.toBeNull();
      const pose = h.system.poseOf(7)!;
      expect(pose.position.x).toBe(5);
      expect(pose.position.y).toBe(6);
      expect(pose.position.z).toBe(7);
      const expected = new Quaternion();
      gtaEulerToQuaternion(rotation, expected);
      expect(pose.rotation.angleTo(expected)).toBeLessThan(1e-6);
    });

    it('destroy removes the object from the root', () => {
      const h = harness();
      h.system.create(serverObject({ ObjectID: 7 }));

      h.system.destroy(7);

      expect(h.system.poseOf(7)).toBeNull();
      expect(h.entityRoot.getObjectByName('ServerObject:7')).toBeUndefined();
    });

    it('replaces the entity when an id is re-sent', () => {
      const h = harness();
      h.system.create(serverObject({ ObjectID: 7, Position: { x: 1, y: 0, z: 0 } }));

      h.system.create(serverObject({ ObjectID: 7, Position: { x: 9, y: 0, z: 0 } }));

      expect(h.system.poseOf(7)!.position.x).toBe(9);
      expect(h.entityRoot.children.filter((child) => child.name === 'ServerObject:7')).toHaveLength(1);
    });

    it('move animates position linearly to the target over distance/speed seconds', () => {
      const h = harness();
      h.system.create(serverObject({ ObjectID: 7 }));
      h.system.move(7, { x: 10, y: 0, z: 0 }, 10, { x: 0, y: 0, z: 0 }); // 10 units / 10 u/s = 1000 ms

      h.advance(500);
      h.system.update();
      expect(h.system.poseOf(7)!.position.x).toBeCloseTo(5);

      h.advance(500);
      h.system.update();
      expect(h.system.poseOf(7)!.position.x).toBeCloseTo(10);

      h.advance(5000); // long past arrival: clamped, no overshoot
      h.system.update();
      expect(h.system.poseOf(7)!.position.x).toBeCloseTo(10);
    });

    it('move animates rotation linearly over the same duration', () => {
      const h = harness();
      h.system.create(serverObject({ ObjectID: 7 }));
      h.system.move(7, { x: 10, y: 0, z: 0 }, 10, { x: 0, y: 0, z: 90 });

      h.advance(500);
      h.system.update();
      const expectedHalf = new Quaternion();
      gtaEulerToQuaternion({ x: 0, y: 0, z: 45 }, expectedHalf);
      expect(h.system.poseOf(7)!.rotation.angleTo(expectedHalf)).toBeLessThan(1e-6);

      h.advance(500);
      h.system.update();
      const expectedEnd = new Quaternion();
      gtaEulerToQuaternion({ x: 0, y: 0, z: 90 }, expectedEnd);
      expect(h.system.poseOf(7)!.rotation.angleTo(expectedEnd)).toBeLessThan(1e-6);
    });

    it('a second move while one runs restarts from the rendered pose', () => {
      const h = harness();
      h.system.create(serverObject({ ObjectID: 7 }));
      h.system.move(7, { x: 10, y: 0, z: 0 }, 10, { x: 0, y: 0, z: 0 }); // 1000 ms

      h.advance(500);
      h.system.update();
      expect(h.system.poseOf(7)!.position.x).toBeCloseTo(5);

      h.system.move(7, { x: 10, y: 0, z: 0 }, 10, { x: 0, y: 0, z: 0 }); // 5 units left = 500 ms
      h.advance(500);
      h.system.update();
      expect(h.system.poseOf(7)!.position.x).toBeCloseTo(10);
    });

    it('move with a non-positive speed snaps to the target immediately', () => {
      const h = harness();
      h.system.create(serverObject({ ObjectID: 7 }));

      h.system.move(7, { x: 4, y: 5, z: 6 }, 0, { x: 0, y: 0, z: 1 });

      const pose = h.system.poseOf(7)!;
      expect(pose.position.x).toBe(4);
      expect(pose.position.y).toBe(5);
      expect(pose.position.z).toBe(6);
      const expected = new Quaternion();
      gtaEulerToQuaternion({ x: 0, y: 0, z: 1 }, expected);
      expect(pose.rotation.angleTo(expected)).toBeLessThan(1e-6);
    });

    it('stop freezes the move where it stands', () => {
      const h = harness();
      h.system.create(serverObject({ ObjectID: 7 }));
      h.system.move(7, { x: 10, y: 0, z: 0 }, 10, { x: 0, y: 0, z: 0 });

      h.advance(400);
      h.system.update();
      h.system.stop(7);

      h.advance(5000);
      h.system.update();
      expect(h.system.poseOf(7)!.position.x).toBeCloseTo(4);
    });

    it('setPosition teleports and cancels a running move', () => {
      const h = harness();
      h.system.create(serverObject({ ObjectID: 7 }));
      h.system.move(7, { x: 10, y: 0, z: 0 }, 10, { x: 0, y: 0, z: 0 });

      h.system.setPosition(7, { x: 3, y: 4, z: 5 });
      h.advance(5000);
      h.system.update();

      const pose = h.system.poseOf(7)!;
      expect(pose.position.x).toBe(3);
      expect(pose.position.y).toBe(4);
      expect(pose.position.z).toBe(5);
    });

    it('setRotation applies a fresh GTA euler rotation', () => {
      const h = harness();
      h.system.create(serverObject({ ObjectID: 7 }));
      const rotation = { x: 0.5, y: -0.25, z: 2 };

      h.system.setRotation(7, rotation);

      const expected = new Quaternion();
      gtaEulerToQuaternion(rotation, expected);
      expect(h.system.poseOf(7)!.rotation.angleTo(expected)).toBeLessThan(1e-6);
    });

    it('dispose removes every object', () => {
      const h = harness();
      h.system.create(serverObject({ ObjectID: 1 }));
      h.system.create(serverObject({ ObjectID: 2 }));

      h.system.dispose();

      expect(h.entityRoot.children).toHaveLength(0);
      expect(h.system.poseOf(1)).toBeNull();
    });
  });

  describe('model resolution', () => {
    describe('negative cases', () => {
      it('keeps the fallback box when the model load rejects', async () => {
        const h = harness(() => Promise.reject(new Error('no such model')));
        h.system.create(serverObject({ ObjectID: 7 }));

        await flush();

        const fallback = h.entityRoot.getObjectByName('ServerObject:7')!.getObjectByName('ServerObjectFallback');
        expect(fallback).not.toBeNull();
        expect(fallback!.visible).toBe(true);
      });

      it('does not attach a model that resolves after the object was destroyed', async () => {
        let resolve!: (model: Object3D) => void;
        const h = harness(() => new Promise<Object3D>((res) => (resolve = res)));
        h.system.create(serverObject({ ObjectID: 7 }));
        h.system.destroy(7);

        resolve(new Group());
        await flush();

        expect(h.entityRoot.children).toHaveLength(0);
      });
    });

    describe('positive cases', () => {
      it('renders a sized fallback box when no model loader is wired', () => {
        const h = harness(null);
        h.system.create(serverObject({ ObjectID: 7 }));

        const fallback = h.entityRoot.getObjectByName('ServerObject:7')!.getObjectByName('ServerObjectFallback');

        expect(fallback).not.toBeNull();
        expect(fallback!.scale.x).toBe(FALLBACK_OBJECT_SIZE);
      });

      it('swaps the fallback box for the loaded model once it resolves', async () => {
        const model = new Group();
        model.name = 'LoadedModel';
        const h = harness(() => Promise.resolve(model));
        h.system.create(serverObject({ ObjectID: 7 }));

        await flush();

        const wrapper = h.entityRoot.getObjectByName('ServerObject:7')!;
        expect(wrapper.getObjectByName('ServerObjectFallback')).toBeUndefined();
        expect(wrapper.getObjectByName('LoadedModel')).not.toBeNull();
      });

      it('loads each distinct model id once, cloning for further objects', async () => {
        const loads: number[] = [];
        const h = harness((modelId) => {
          loads.push(modelId);

          return Promise.resolve(new Group());
        });
        h.system.create(serverObject({ ModelID: 1337, ObjectID: 1 }));
        h.system.create(serverObject({ ModelID: 1337, ObjectID: 2 }));
        h.system.create(serverObject({ ModelID: 1442, ObjectID: 3 }));

        await flush();

        expect(loads).toEqual([1337, 1442]);
        expect(h.entityRoot.children).toHaveLength(3);
      });
    });
  });
});
