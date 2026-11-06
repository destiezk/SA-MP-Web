import { Euler, Group, Matrix4, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import type { ModelColliders } from '../interfaces/collider.interface';
import type { ServerObject, ServerObjectAttachmentData } from './types';

import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';
import { type ObjectAttachmentResolution, ObjectAttachments, type RootAttachmentTarget } from './object-attachments';
import { type ServerObjectsDeps, ServerObjectsSystem } from './server-objects.system';
import { ObjectAttachmentType } from './types';

const ZERO = { x: 0, y: 0, z: 0 };
const SHAPE: ModelColliders = {
  name: 'authored',
  shape: {
    boxes: [{ max: [1, 0.2, 0.2], min: [-1, -0.2, -0.2] }],
    indices: new Uint32Array(),
    spheres: [],
    vertices: new Float32Array(),
  },
  transforms: [],
};

function attachment(
  type: ObjectAttachmentType,
  id: number,
  overrides: Partial<ServerObjectAttachmentData> = {},
): ServerObjectAttachmentData {
  return { id, offset: { x: 2, y: 0, z: 1 }, rotation: { x: 0, y: 0, z: 30 }, syncRotation: true, type, ...overrides };
}

function expectPose(system: ServerObjectsSystem, id: number, expected: Group): void {
  expected.updateWorldMatrix(true, false);
  const pose = system.poseOf(id)!;
  expect(pose.position.distanceTo(expected.getWorldPosition(new Vector3()))).toBeLessThan(1e-8);
  expect(pose.rotation.angleTo(expected.getWorldQuaternion(new Quaternion()))).toBeLessThan(1e-7);
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

function harness(deps: Partial<ServerObjectsDeps> = {}): {
  root: Group;
  system: ServerObjectsSystem;
  tick: (ms?: number) => void;
} {
  const root = new Group();
  let now = 0;
  const system = new ServerObjectsSystem({
    entityRoot: root,
    loadObjectModel: (): Promise<Group> => Promise.resolve(new Group()),
    now: (): number => now,
    ...deps,
  });

  return {
    root,
    system,
    tick: (ms = 0): void => {
      now += ms;
      system.update();
    },
  };
}

function object(id: number, attached = attachment(ObjectAttachmentType.None, 0)): ServerObject {
  return {
    AttachmentData: attached,
    CameraCollision: true,
    DrawDistance: 300,
    isDL: false,
    Materials: [],
    MaterialsCount: 0,
    ModelID: 1365,
    ObjectID: id,
    Position: { x: 10, y: 20, z: 5 },
    Rotation: ZERO,
  };
}

function transform(x: number, y: number, z: number, rz: number): Matrix4 {
  return new Matrix4().compose(
    new Vector3(x, y, z),
    new Quaternion().setFromEuler(new Euler(0, 0, (rz * Math.PI) / 180)),
    new Vector3(1, 1, 1),
  );
}

describe('server object root attachments', () => {
  describe('negative cases', () => {
    it('hides unresolved targets immediately instead of rendering the CreateObject world fallback', () => {
      const h = harness();
      for (const [id, type] of [
        [1, ObjectAttachmentType.Object],
        [2, ObjectAttachmentType.Player],
        [3, ObjectAttachmentType.Vehicle],
      ] as const) {
        h.system.create(object(id, attachment(type, 404)));
        expect(h.root.getObjectByName(`ServerObject:${id}`)!.visible).toBe(false);
        expect(h.system.poseOf(id)).toBeNull();
      }
      expect(h.system.snapshot().map((s) => s.attachment.status)).toEqual([
        'missing-target',
        'missing-target',
        'missing-target',
      ]);
      expect(h.system.snapshot().every((s) => s.attachment.resolvedWorldMatrix === null)).toBe(true);
      h.system.dispose();
    });

    it('hides cycles and their descendants without recursive overflow or stuck partial binds', () => {
      const h = harness();
      h.system.create(object(1, attachment(ObjectAttachmentType.Object, 2)));
      h.system.create(object(2, attachment(ObjectAttachmentType.Object, 1)));
      h.system.create(object(3, attachment(ObjectAttachmentType.Object, 2)));
      expect(h.system.snapshot().map((s) => s.attachment.status)).toEqual(['cycle', 'cycle', 'cycle']);
      expect(h.root.children.every((node) => !node.visible)).toBe(true);
      h.system.create(object(2));
      expect(h.system.snapshot().every((s) => ['free', 'resolved'].includes(s.attachment.status))).toBe(true);
      expect(h.root.children.every((node) => node.visible)).toBe(true);
      h.system.dispose();
    });

    it('rejects malformed external matrices and tolerates unknown live RPC75 ids', () => {
      const bad = transform(1, 2, 3, 0);
      bad.elements[0] = NaN;
      const h = harness({ resolvePlayerTransform: () => ({ identity: 'player', matrix: bad }) });
      h.system.create(object(1));
      h.system.attachToPlayer({ ObjectID: 1, Offset: ZERO, PlayerID: 2, Rotation: ZERO });
      expect(h.system.snapshot()[0].attachment.status).toBe('missing-target');
      expect(() => h.system.attachToPlayer({ ObjectID: 404, Offset: ZERO, PlayerID: 2, Rotation: ZERO })).not.toThrow();
      h.system.dispose();
    });
  });

  describe('positive cases', () => {
    it('matches a real Three hierarchy for mixed-degree object offsets and nested reversed creation order', () => {
      const h = harness();
      h.system.create(object(3, attachment(ObjectAttachmentType.Object, 2, { rotation: { x: 20, y: 35, z: 45 } })));
      h.system.create(object(2, attachment(ObjectAttachmentType.Object, 1, { rotation: { x: 30, y: 40, z: 50 } })));
      h.system.create({ ...object(1), Rotation: { x: 10, y: 20, z: 90 } });
      const parent = new Group();
      parent.position.set(10, 20, 5);
      parent.rotation.set((10 * Math.PI) / 180, (20 * Math.PI) / 180, Math.PI / 2, 'ZXY');
      const child = new Group();
      child.position.set(2, 0, 1);
      child.rotation.set(Math.PI / 6, (40 * Math.PI) / 180, (50 * Math.PI) / 180, 'ZXY');
      parent.add(child);
      const nested = new Group();
      nested.position.set(2, 0, 1);
      nested.rotation.set((20 * Math.PI) / 180, (35 * Math.PI) / 180, Math.PI / 4, 'ZXY');
      child.add(nested);
      expectPose(h.system, 2, child);
      expectPose(h.system, 3, nested);
      const bind = h.system.snapshot().find((s) => s.id === 2)!.attachment.bindGeneration;
      h.system.setPosition(1, { x: 50, y: 60, z: 20 });
      parent.position.set(50, 60, 20);
      h.system.setRotation(1, { x: 0, y: 0, z: 180 });
      parent.rotation.set(0, 0, Math.PI, 'ZXY');
      expectPose(h.system, 2, child);
      expectPose(h.system, 3, nested);
      expect(h.system.snapshot().find((s) => s.id === 2)!.attachment.bindGeneration).toBe(bind);
      h.system.dispose();
    });

    it('freezes syncRotation=false orientation at bind while offsets still follow parent rotation', () => {
      const h = harness();
      h.system.create({ ...object(1), Rotation: { x: 0, y: 0, z: 45 } });
      h.system.create(object(2, attachment(ObjectAttachmentType.Object, 1, { syncRotation: false })));
      const initial = h.system.poseOf(2)!;
      const bind = h.system.snapshot().find((s) => s.id === 2)!.attachment.bindGeneration;
      for (let i = 0; i < 3; i++) {
        h.system.setRotation(1, { x: 0, y: 0, z: 90 + i * 30 });
        h.tick();
      }
      expect(h.system.poseOf(2)!.rotation.angleTo(initial.rotation)).toBeLessThan(1e-7);
      expect(h.system.poseOf(2)!.position.distanceTo(initial.position)).toBeGreaterThan(1);
      expect(h.system.snapshot().find((s) => s.id === 2)!.attachment.bindGeneration).toBe(bind);
      h.system.dispose();
    });

    it('binds live RPC75 offsets to moving player roots and keeps vehicle/player chains non-solid', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const playerIdentity = {};
      const vehicleIdentity = {};
      let player = transform(100, 200, 10, 90);
      const h = harness({
        loadObjectCollision: () => Promise.resolve(SHAPE),
        objectPhysics: physics,
        resolvePlayerTransform: () => ({ identity: playerIdentity, matrix: player }),
        resolveVehicleTransform: () => ({ identity: vehicleIdentity, matrix: transform(200, 100, 10, 0) }),
      });
      h.system.create(object(1));
      await flush();
      physics.step(1 / 60);
      expect(h.system.snapshot()[0].collision.bodies).toBe(1);
      h.system.attachToPlayer({
        ObjectID: 1,
        Offset: { x: 2, y: 0, z: 1 },
        PlayerID: 5,
        Rotation: { x: 0, y: 0, z: 30 },
      });
      h.system.create(object(2, attachment(ObjectAttachmentType.Object, 1)));
      h.system.create(object(3, attachment(ObjectAttachmentType.Vehicle, 7)));
      await flush();
      h.tick();
      physics.step(1 / 60);
      expect(h.system.poseOf(1)!.position.toArray()).toEqual([100, 202, 11]);
      expect(
        h.system
          .snapshot()
          .every((s) => s.collision.bodies === 0 && s.attachment.collisionPolicy === 'non-solid-external'),
      ).toBe(true);
      const expected = new Group();
      expected.position.set(100, 200, 10);
      expected.rotation.z = Math.PI / 2;
      const item = new Group();
      item.position.set(2, 0, 1);
      item.rotation.z = Math.PI / 6;
      expected.add(item);
      expectPose(h.system, 1, item);
      player = transform(101, 205, 20, 180);
      h.tick();
      expected.position.set(101, 205, 20);
      expected.rotation.z = Math.PI;
      expectPose(h.system, 1, item);
      h.system.dispose();
      physics.dispose();
    });

    it('hides and rebinds streamed external targets using stable entity identity rather than matrix allocations', () => {
      const identity = {};
      let target: null | RootAttachmentTarget = { identity, matrix: transform(20, 30, 40, 20) };
      const h = harness({
        resolveVehicleTransform: () => (target ? { identity: target.identity, matrix: target.matrix.clone() } : null),
      });
      h.system.create(object(1, attachment(ObjectAttachmentType.Vehicle, 5, { syncRotation: false })));
      const first = h.system.snapshot()[0].attachment.bindGeneration;
      target = { identity, matrix: transform(30, 40, 50, 50) };
      h.tick();
      expect(h.system.snapshot()[0].attachment.bindGeneration).toBe(first);
      target = null;
      h.tick();
      expect(h.root.children[0].visible).toBe(false);
      target = { identity: {}, matrix: transform(100, 0, 10, 90) };
      h.tick();
      expect(h.root.children[0].visible).toBe(true);
      expect(h.system.snapshot()[0].attachment.bindGeneration).toBeGreaterThan(first);
      const second = h.system.snapshot()[0].attachment.bindGeneration;
      target = { identity: {}, matrix: transform(101, 0, 10, 100) };
      h.tick();
      expect(h.system.snapshot()[0].attachment.bindGeneration).toBeGreaterThan(second);
      h.system.dispose();
    });

    it('retains real child COL across missing/replaced object parents and moving transforms', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const h = harness({ loadObjectCollision: () => Promise.resolve(SHAPE), objectPhysics: physics });
      h.system.create(
        object(2, attachment(ObjectAttachmentType.Object, 1, { offset: { x: 4, y: 0, z: 2 }, rotation: ZERO })),
      );
      await flush();
      physics.step(1 / 60);
      expect(h.system.snapshot()[0].collision.bodies).toBe(0);
      h.system.create(object(1));
      await flush();
      physics.step(1 / 60);
      expect(physics.raycast([14, 20, 10], [0, 0, -1], 5)?.point[2]).toBeCloseTo(7.2);
      h.system.move(1, { x: 12, y: 20, z: 5 }, 2, { x: 0, y: 0, z: 90 });
      h.tick(1000);
      physics.step(1 / 60);
      expect(physics.raycast([12, 24, 10], [0, 0, -1], 5)?.point[2]).toBeCloseTo(7.2);
      h.system.destroy(1);
      physics.step(1 / 60);
      expect(h.root.children[0].visible).toBe(false);
      expect(physics.raycast([12, 24, 10], [0, 0, -1], 5)).toBeNull();
      h.system.create({ ...object(1), Position: { x: 100, y: 0, z: 10 } });
      await flush();
      physics.step(1 / 60);
      expect(physics.raycast([104, 0, 15], [0, 0, -1], 5)?.point[2]).toBeCloseTo(12.2);
      h.system.dispose();
      physics.step(1 / 60);
      expect(physics.raycast([104, 0, 15], [0, 0, -1], 5)).toBeNull();
      physics.dispose();
    });

    it('resolves a long object chain iteratively and never mutates the supplied attachment records', () => {
      const graph = new ObjectAttachments({});
      const data = attachment(ObjectAttachmentType.Object, 0, { rotation: ZERO });
      let resolved = 0;
      const apply = (resolution: ObjectAttachmentResolution): void => {
        if (resolution.worldMatrix) resolved++;
      };
      graph.add(0, new Group(), attachment(ObjectAttachmentType.None, 0), apply);
      for (let id = 1; id <= 1500; id++) graph.add(id, new Group(), { ...data, id: id - 1 }, apply);
      graph.update();
      expect(resolved).toBe(1501);
      expect(graph.snapshotOf(1500).status).toBe('resolved');
      expect(graph.snapshotOf(1500).resolvedWorldMatrix!.slice(12, 15)).toEqual([3000, 0, 1500]);
      expect(data.offset).toEqual({ x: 2, y: 0, z: 1 });
      graph.clear();
    });

    it('ignores visual model scale in root attachment offsets without modifying borrowed root matrices', () => {
      const matrix = transform(10, 20, 30, 0).scale(new Vector3(2, 3, 4));
      const before = matrix.toArray();
      const h = harness({ resolvePlayerTransform: () => ({ identity: 'root', matrix }) });
      h.system.create(object(1, attachment(ObjectAttachmentType.Player, 2, { rotation: ZERO })));
      expect(h.system.poseOf(1)!.position.toArray()).toEqual([12, 20, 31]);
      expect(matrix.toArray()).toEqual(before);
      h.system.dispose();
    });

    it('refreshes current MP targets without advancing the object movement clock', () => {
      let now = 0;
      let player = transform(100, 0, 10, 0);
      const root = new Group();
      const system = new ServerObjectsSystem({
        entityRoot: root,
        loadObjectModel: null,
        now: (): number => now,
        resolvePlayerTransform: (): RootAttachmentTarget => ({ identity: 'same-player', matrix: player }),
      });
      system.create(object(1));
      system.create(object(2, attachment(ObjectAttachmentType.Player, 1, { rotation: ZERO })));
      system.move(1, { x: 12, y: 20, z: 5 }, 2, ZERO);
      now = 500;
      player = transform(110, 0, 10, 0);
      system.refreshAttachments();
      expect(system.poseOf(1)!.position.x).toBe(10);
      expect(system.poseOf(2)!.position.x).toBe(112);
      system.update();
      expect(system.poseOf(1)!.position.x).toBe(11);
      system.dispose();
    });

    it('does not revive an attached child destroyed before shared assets resolve', async () => {
      let resolve!: (model: Group) => void;
      const pending = new Promise<Group>((r) => {
        resolve = r;
      });
      const h = harness({ loadObjectModel: () => pending });
      h.system.create(object(1));
      h.system.create(object(2, attachment(ObjectAttachmentType.Object, 1)));
      h.system.destroy(2);
      h.system.dispose();
      resolve(new Group());
      await flush();
      expect(h.root.children).toHaveLength(0);
      expect(h.system.snapshot()).toHaveLength(0);
    });
  });
});
