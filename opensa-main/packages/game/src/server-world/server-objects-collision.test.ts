import { Group } from 'three';
import { describe, expect, it } from 'vitest';

import type { ModelColliders } from '../interfaces/collider.interface';
import type { ServerObject } from './types';

import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';
import { ServerObjectsSystem } from './server-objects.system';
import { ObjectAttachmentType } from './types';

const STEP = 1 / 60;
const ZERO = { x: 0, y: 0, z: 0 };

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

async function harness(
  load: (id: number) => Promise<ModelColliders | null>,
  render = (): Promise<Group> => Promise.resolve(new Group()),
): Promise<{
  physics: PhysicsWorld;
  system: ServerObjectsSystem;
  tick: (count?: number) => void;
}> {
  const physics = new PhysicsWorld(await initRapier());
  let time = 0;
  const system = new ServerObjectsSystem({
    entityRoot: new Group(),
    loadObjectCollision: load,
    loadObjectModel: render,
    now: (): number => time,
    objectPhysics: physics,
  });

  return {
    physics,
    system,
    tick: (count = 1): void => {
      for (let i = 0; i < count; i++) {
        time += 1000 * STEP;
        system.update();
        physics.step(STEP);
      }
    },
  };
}

function model(shape: Partial<ModelColliders['shape']> = {}): ModelColliders {
  return {
    name: 'authored',
    shape: { boxes: [], indices: new Uint32Array(), spheres: [], vertices: new Float32Array(), ...shape },
    transforms: [],
  };
}

function object(id = 1, modelId = 1): ServerObject {
  return {
    AttachmentData: { id: 0, offset: ZERO, rotation: ZERO, syncRotation: false, type: ObjectAttachmentType.None },
    CameraCollision: true,
    DrawDistance: 300,
    isDL: false,
    Materials: [],
    MaterialsCount: 0,
    ModelID: modelId,
    ObjectID: id,
    Position: ZERO,
    Rotation: ZERO,
  };
}

const floor = model({
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  vertices: new Float32Array([-5, -5, 0, 5, -5, 0, 5, 5, 0, -5, 5, 0]),
});
const block = model({ boxes: [{ max: [2, 0.25, 0.5], min: [-2, -0.25, -0.5] }] });

describe('ServerObjectsSystem authored COL physics', () => {
  describe('negative cases', () => {
    it('honors RPC camera exclusion without removing the authored physical wall, including object ID reuse', async () => {
      const h = await harness(() => Promise.resolve(block));
      try {
        h.system.create({ ...object(), CameraCollision: false });
        await flush();
        h.tick();
        expect(h.physics.raycast([0, -4, 0], [0, 1, 0], 8)).not.toBeNull();
        expect(h.physics.sweepCamera([0, -4, 0], [0, 1, 0], 8, 0.15)).toBeNull();
        h.system.create({ ...object(), CameraCollision: true });
        await flush();
        h.tick();
        expect(h.physics.sweepCamera([0, -4, 0], [0, 1, 0], 8, 0.15)).not.toBeNull();
      } finally {
        h.system.dispose();
        h.physics.dispose();
      }
    });

    it('keeps missing, empty or rejected COL non-solid instead of using the rendered fallback bounds', async () => {
      const h = await harness((id) =>
        id === 1 ? Promise.resolve(null) : id === 2 ? Promise.resolve(model()) : Promise.reject(new Error('bad COL')),
      );
      for (let id = 1; id <= 3; id++) h.system.create(object(id, id));
      await flush();
      h.tick();
      expect(h.system.snapshot().map((s) => s.collision.status)).toEqual(['missing', 'empty', 'failed']);
      expect(h.system.snapshot().map((s) => s.collision.bodies)).toEqual([0, 0, 0]);
      expect(h.physics.raycast([0, 0, 5], [0, 0, -1], 10)).toBeNull();
      h.system.dispose();
      h.physics.dispose();
    });

    it('does not create invisible collision when the rendered model fails to load', async () => {
      const h = await harness(
        () => Promise.resolve(block),
        () => Promise.reject(new Error('missing DFF')),
      );
      h.system.create(object());
      await flush();
      h.tick();
      expect(h.system.snapshot()[0].collision.status).toBe('failed');
      expect(h.physics.raycast([0, 0, 5], [0, 0, -1], 10)).toBeNull();
      h.system.dispose();
      h.physics.dispose();
    });

    it('rejects delayed collision after destruction, disconnect and same-ID replacement', async () => {
      let resolve!: (value: ModelColliders) => void;
      const pending = new Promise<ModelColliders>((r) => {
        resolve = r;
      });
      const h = await harness((id) => (id === 1 ? pending : Promise.resolve(null)));
      h.system.create(object(1));
      h.system.create(object(2));
      h.system.create(object(3));
      h.system.destroy(1);
      h.system.create(object(2, 2));
      h.system.dispose();
      h.system.create(object(3, 2));
      resolve(block);
      await flush();
      h.tick();
      expect(h.system.snapshot()).toHaveLength(1);
      expect(h.system.snapshot()[0].collision.bodies).toBe(0);
      expect(h.physics.raycast([0, 0, 5], [0, 0, -1], 10)).toBeNull();
      h.system.dispose();
      h.physics.dispose();
    });

    it('does not build world-position solids for unsupported attachments', async () => {
      const h = await harness(() => Promise.resolve(block));
      const attached = object();
      attached.AttachmentData = { ...attached.AttachmentData, id: 1, type: ObjectAttachmentType.Vehicle };
      h.system.create(attached);
      await flush();
      h.tick();
      expect(h.system.snapshot()[0].collision.status).toBe('disabled');
      h.system.dispose();
      h.physics.dispose();
    });
  });

  describe('positive cases', () => {
    it('supports a real Rapier character on authored triangle collision and removes support on destroy', async () => {
      const h = await harness(() => Promise.resolve(floor));
      h.system.create(object());
      await flush();
      h.tick();
      const controller = h.physics.createCharacterController();
      const { body, collider } = h.physics.createKinematicCapsule([0, 0, 3], 0.3, 0.6);
      let grounded = false;
      for (let i = 0; i < 150; i++) {
        grounded = h.physics.moveCharacter(controller, body, collider, [0, 0, -0.06]).grounded;
        h.tick();
      }
      expect(grounded).toBe(true);
      expect(h.physics.readBody(body).position[2]).toBeCloseTo(0.92, 1);
      expect(h.system.snapshot()[0].collision).toMatchObject({ bodies: 1, status: 'ready', triangles: 2 });
      h.system.destroy(1);
      for (let i = 0; i < 40; i++) {
        h.physics.moveCharacter(controller, body, collider, [0, 0, -0.06]);
        h.tick();
      }
      expect(h.physics.readBody(body).position[2]).toBeLessThan(-1);
      h.system.dispose();
      h.physics.dispose();
    });

    it('uses native boxes as walls for the character controller', async () => {
      const wall = model({ boxes: [{ max: [2, 5, 5], min: [1.5, -5, 0] }] });
      const wallFloor = model({ boxes: [{ max: [10, 10, 0], min: [-10, -10, -1] }] });
      const h = await harness((id) => Promise.resolve(id === 1 ? wallFloor : wall));
      h.system.create(object());
      h.system.create(object(2, 2));
      await flush();
      h.tick();
      const controller = h.physics.createCharacterController();
      const { body, collider } = h.physics.createKinematicCapsule([0, 0, 0.92], 0.3, 0.6);
      for (let i = 0; i < 80; i++) {
        h.physics.moveCharacter(controller, body, collider, [0.1, 0, -0.02]);
        h.tick();
      }
      expect(h.physics.readBody(body).position[0]).toBeGreaterThan(1);
      expect(h.physics.readBody(body).position[0]).toBeLessThan(1.21);
      h.system.dispose();
      h.physics.dispose();
    });

    it('matches 90 degree rotation and teleports in raycasts without moving other instances', async () => {
      const h = await harness(() => Promise.resolve(block));
      h.system.create(object());
      h.system.create({ ...object(2), Position: { x: 10, y: 0, z: 0 } });
      await flush();
      h.tick();
      expect(h.physics.raycast([1.5, 0, 5], [0, 0, -1], 10)?.point[2]).toBeCloseTo(0.5);
      h.system.setRotation(1, { x: 0, y: 0, z: 90 });
      h.tick();
      expect(h.physics.raycast([1.5, 0, 5], [0, 0, -1], 10)).toBeNull();
      expect(h.physics.raycast([0, 1.5, 5], [0, 0, -1], 10)?.point[2]).toBeCloseTo(0.5);
      h.system.setPosition(1, { x: 0, y: 10, z: 3 });
      h.tick();
      expect(h.physics.raycast([0, 1.5, 5], [0, 0, -1], 10)).toBeNull();
      expect(h.physics.raycast([0, 11.5, 5], [0, 0, -1], 10)?.point[2]).toBeCloseTo(3.5);
      expect(h.physics.raycast([10, 0, 5], [0, 0, -1], 10)?.point[2]).toBeCloseTo(0.5);
      h.system.dispose();
      h.physics.dispose();
    });

    it('moves physical and rendered poses at native 2 units/second, then stops and replaces cleanly', async () => {
      const h = await harness(() => Promise.resolve(block));
      h.system.create(object());
      await flush();
      h.tick();
      h.system.move(1, { x: 4, y: 0, z: 0 }, 2, { x: 0, y: 0, z: 90 });
      h.tick(60);
      expect(h.system.poseOf(1)!.position.x).toBeCloseTo(2, 7);
      expect(h.physics.raycast([2, 0, 5], [0, 0, -1], 10)?.point[2]).toBeCloseTo(0.5);
      h.system.stop(1);
      h.tick(120);
      expect(h.system.poseOf(1)!.position.x).toBeCloseTo(2, 7);
      h.system.create({ ...object(), Position: { x: 20, y: 0, z: 0 } });
      await flush();
      h.tick();
      expect(h.physics.raycast([2, 0, 5], [0, 0, -1], 10)).toBeNull();
      expect(h.physics.raycast([20, 0, 5], [0, 0, -1], 10)?.point[2]).toBeCloseTo(0.5);
      h.system.dispose();
      h.tick();
      expect(h.physics.raycast([20, 0, 5], [0, 0, -1], 10)).toBeNull();
      h.physics.dispose();
    });

    it('loads each model COL once and resolves delayed geometry at the current object pose', async () => {
      let count = 0;
      let resolve!: (value: ModelColliders) => void;
      const pending = new Promise<ModelColliders>((r) => {
        resolve = r;
      });
      const h = await harness(() => {
        count++;

        return pending;
      });
      h.system.create(object());
      h.system.create(object(2));
      await flush();
      h.system.setPosition(1, { x: 20, y: 0, z: 0 });
      resolve(block);
      await flush();
      h.tick();
      expect(count).toBe(1);
      expect(h.physics.raycast([20, 0, 5], [0, 0, -1], 10)?.point[2]).toBeCloseTo(0.5);
      expect(h.system.snapshot().map((s) => s.collision.bodies)).toEqual([1, 1]);
      h.system.dispose();
      h.physics.dispose();
    });

    it('creates only the current same-ID instance when a shared pending COL resolves', async () => {
      let resolve!: (value: ModelColliders) => void;
      const pending = new Promise<ModelColliders>((r) => {
        resolve = r;
      });
      const h = await harness(() => pending);
      h.system.create(object());
      await flush();
      h.system.create({ ...object(), Position: { x: 20, y: 0, z: 0 } });
      resolve(block);
      await flush();
      h.tick();
      expect(h.system.snapshot()).toHaveLength(1);
      expect(h.system.snapshot()[0].collision.bodies).toBe(1);
      expect(h.physics.raycast([0, 0, 5], [0, 0, -1], 10)).toBeNull();
      expect(h.physics.raycast([20, 0, 5], [0, 0, -1], 10)?.point[2]).toBeCloseTo(0.5);
      h.system.dispose();
      h.physics.dispose();
    });

    it('retains native sphere primitives in physical queries', async () => {
      const h = await harness(() => Promise.resolve(model({ spheres: [{ center: [2, 3, 4], radius: 0.75 }] })));
      h.system.create(object());
      await flush();
      h.tick();
      expect(h.physics.raycast([2, 3, 10], [0, 0, -1], 10)?.point[2]).toBeCloseTo(4.75);
      h.system.dispose();
      h.physics.dispose();
    });
  });
});
