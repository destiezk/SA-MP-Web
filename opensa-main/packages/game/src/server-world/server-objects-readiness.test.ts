import { Group } from 'three';
import { describe, expect, it } from 'vitest';

import type { ModelColliders } from '../interfaces/collider.interface';
import type { ObjectCollisionPhysics } from './object-collision';
import type { ServerObject } from './types';

import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';
import { ObjectModelUnavailableError } from './object-model-loader';
import { ObjectDestinationPreparationError, ServerObjectsSystem } from './server-objects.system';
import { ObjectAttachmentType } from './types';

const HERE = [0, 0, 3] as const;
const ZERO = { x: 0, y: 0, z: 0 };
const FLOOR: ModelColliders = {
  name: 'authored-floor',
  shape: {
    boxes: [{ max: [5, 5, 0], min: [-5, -5, -0.5] }],
    indices: new Uint32Array(),
    spheres: [],
    vertices: new Float32Array(),
  },
  transforms: [],
};

function deferred<T>(): { promise: Promise<T>; reject: (error: Error) => void; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });

  return { promise, reject, resolve };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function harness(
  load: (id: number) => Promise<ModelColliders | null>,
  render: (id: number) => Promise<Group> = () => Promise.resolve(new Group()),
): { installed: Set<number>; root: Group; system: ServerObjectsSystem; time: (value: number) => void } {
  let next = 0;
  let time = 0;
  const installed = new Set<number>();
  const physics: ObjectCollisionPhysics = {
    createKinematicObjectCollider: (shape): null | number => {
      if (!shape.boxes.length && !shape.indices.length && !shape.spheres.length) return null;
      installed.add(++next);

      return next;
    },
    removeBodies: (handles): void => {
      for (const handle of handles) installed.delete(handle);
    },
    setObjectColliderPose: (): void => undefined,
  };
  const root = new Group();
  const system = new ServerObjectsSystem({
    entityRoot: root,
    loadObjectCollision: load,
    loadObjectModel: render,
    now: (): number => time,
    objectPhysics: physics,
  });

  return {
    installed,
    root,
    system,
    time: (value): void => {
      time = value;
      system.update();
    },
  };
}

function object(id = 1, modelId = id, x = 0): ServerObject {
  return {
    AttachmentData: { id: 0, offset: ZERO, rotation: ZERO, syncRotation: true, type: ObjectAttachmentType.None },
    CameraCollision: true,
    DrawDistance: 300,
    isDL: false,
    Materials: [],
    MaterialsCount: 0,
    ModelID: modelId,
    ObjectID: id,
    Position: { ...ZERO, x },
    Rotation: ZERO,
  };
}

describe('ServerObjectsSystem destination readiness', () => {
  describe('negative cases', () => {
    it('keeps a rejected authored load failed with original cause, then explicitly retries without duplicating its render', async () => {
      const failed = new Error('COL range fetch failed');
      let calls = 0;
      const h = harness(() => (++calls === 1 ? Promise.reject(failed) : Promise.resolve(FLOOR)));
      h.system.create(object());
      await flush();
      expect(h.system.readinessAt(HERE)).toMatchObject({ failed: [1], pending: [], ready: false });
      await expect(h.system.prepareAt(HERE)).rejects.toMatchObject({
        cause: failed,
        name: 'ObjectDestinationPreparationError',
      });
      expect(h.installed.size).toBe(0);
      expect(calls).toBe(1);
      h.system.retryFailedAt(HERE);
      expect(h.system.readinessAt(HERE).pending).toEqual([1]);
      await expect(h.system.prepareAt(HERE)).resolves.toMatchObject({ failed: [], ready: true });
      expect(calls).toBe(2);
      expect(h.installed.size).toBe(1);
      expect(h.root.getObjectByName('ServerObject:1')!.children).toHaveLength(1);
      h.system.dispose();
    });

    it('retries a rejected render before installing authored collision', async () => {
      let calls = 0;
      const h = harness(
        () => Promise.resolve(FLOOR),
        () => (++calls === 1 ? Promise.reject(new Error('DFF transfer failed')) : Promise.resolve(new Group())),
      );
      h.system.create(object());
      await expect(h.system.prepareAt(HERE)).rejects.toBeInstanceOf(ObjectDestinationPreparationError);
      h.system.retryFailedAt(HERE);
      await expect(h.system.prepareAt(HERE)).resolves.toMatchObject({ ready: true });
      expect(calls).toBe(2);
      expect(h.installed.size).toBe(1);
      h.system.dispose();
    });

    it('coalesces explicit retries for multiple failed instances of the same model', async () => {
      let calls = 0;
      const h = harness(() => (++calls === 1 ? Promise.reject(new Error('transfer failed')) : Promise.resolve(FLOOR)));
      h.system.create(object(1, 1));
      h.system.create(object(2, 1));
      await flush();
      expect(calls).toBe(1);
      h.system.retryFailedAt(HERE);
      await h.system.prepareAt(HERE);
      expect(calls).toBe(2);
      expect(h.installed.size).toBe(2);
      h.system.dispose();
    });

    it('aborts one waiter without cancelling another destination preparation', async () => {
      const col = deferred<ModelColliders>();
      const h = harness(() => col.promise);
      h.system.create(object());
      const abort = new AbortController();
      const cancelled = h.system.prepareAt(HERE, { signal: abort.signal });
      const active = h.system.prepareAt(HERE);
      abort.abort();
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
      col.resolve(FLOOR);
      await expect(active).resolves.toMatchObject({ ready: true });
      h.system.dispose();
    });

    it('invalidates a disconnected generation and rejects its late assets after same-ID recreation', async () => {
      const old = deferred<ModelColliders>();
      const current = deferred<ModelColliders>();
      const h = harness((id) => (id === 1 ? old.promise : current.promise));
      h.system.create(object());
      const before = h.system.readinessAt(HERE);
      const stale = h.system.prepareAt(HERE);
      h.system.dispose();
      h.system.create(object(1, 2));
      await expect(stale).rejects.toMatchObject({ name: 'AbortError' });
      old.resolve(FLOOR);
      await flush();
      expect(h.installed.size).toBe(0);
      expect(h.system.readinessAt(HERE)).toMatchObject({
        generation: before.generation + 1,
        pending: [1],
        ready: false,
      });
      current.resolve(FLOOR);
      await expect(h.system.prepareAt(HERE)).resolves.toMatchObject({ ready: true });
      expect(h.installed.size).toBe(1);
      h.system.dispose();
    });

    it('follows replacement identity instead of accepting an obsolete completed load', async () => {
      const old = deferred<ModelColliders>();
      const replacement = deferred<ModelColliders>();
      const h = harness((id) => (id === 1 ? old.promise : replacement.promise));
      h.system.create(object());
      const initial = h.system.readinessAt(HERE).fingerprint;
      const preparation = h.system.prepareAt(HERE);
      h.system.create(object(1, 2));
      old.resolve(FLOOR);
      await flush();
      expect(h.installed.size).toBe(0);
      expect(h.system.readinessAt(HERE).fingerprint).not.toBe(initial);
      expect(h.system.readinessAt(HERE).pending).toEqual([1]);
      replacement.resolve(FLOOR);
      await expect(preparation).resolves.toMatchObject({ ready: true });
      expect(h.installed.size).toBe(1);
      h.system.dispose();
    });

    it('validates finite destinations and rejects an already-aborted signal even with no objects', async () => {
      const h = harness(() => Promise.resolve(null));
      expect(() => h.system.readinessAt([NaN, 0, 0])).toThrow(RangeError);
      expect(() => h.system.readinessAt(HERE, -1)).toThrow(RangeError);
      const abort = new AbortController();
      abort.abort();
      await expect(h.system.prepareAt(HERE, { signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' });
      h.system.dispose();
    });
  });

  describe('positive cases', () => {
    it('uses resolved authored extents while a large offset platform render is still pending', async () => {
      const render = deferred<Group>();
      const col = deferred<ModelColliders>();
      const offsetFloor: ModelColliders = {
        ...FLOOR,
        shape: { ...FLOOR.shape, boxes: [{ max: [-195, 5, 0], min: [-205, -5, -1] }] },
      };
      const h = harness(
        () => col.promise,
        () => render.promise,
      );
      h.system.create(object(1, 1, 200));
      col.resolve(offsetFloor);
      await flush();
      expect(h.system.readinessAt(HERE)).toMatchObject({ objects: [1], pending: [1], ready: false });
      expect(h.installed.size).toBe(0);
      let complete = false;
      const preparation = h.system.prepareAt(HERE).then(() => {
        complete = true;
      });
      await flush();
      expect(complete).toBe(false);
      render.resolve(new Group());
      await preparation;
      expect(h.installed.size).toBe(1);
      expect(h.system.readinessAt(HERE)).toMatchObject({ objects: [1], ready: true });
      h.system.dispose();
    });

    it('waits for both delayed render and authored collision, then installs actual Rapier support before readiness', async () => {
      const render = deferred<Group>();
      const col = deferred<ModelColliders>();
      const physics = new PhysicsWorld(await initRapier());
      const system = new ServerObjectsSystem({
        entityRoot: new Group(),
        loadObjectCollision: (): Promise<ModelColliders> => col.promise,
        loadObjectModel: (): Promise<Group> => render.promise,
        now: null,
        objectPhysics: physics,
      });
      try {
        system.create(object());
        let complete = false;
        const preparation = system.prepareAt(HERE).then(() => {
          complete = true;
        });
        col.resolve(FLOOR);
        await flush();
        expect(complete).toBe(false);
        expect(system.snapshot()[0].collision.bodies).toBe(0);
        render.resolve(new Group());
        await preparation;
        expect(system.snapshot()[0].collision).toMatchObject({ bodies: 1, status: 'ready' });
        physics.step(1 / 60);
        expect(physics.raycast([...HERE], [0, 0, -1], 10)?.point[2]).toBeCloseTo(0);
      } finally {
        system.dispose();
        physics.dispose();
      }
    });

    it('adds late CreateObject burst dependencies while an earlier relevant object is pending', async () => {
      const first = deferred<ModelColliders>();
      const second = deferred<ModelColliders>();
      const h = harness((id) => (id === 1 ? first.promise : second.promise));
      h.system.create(object());
      let complete = false;
      const preparation = h.system.prepareAt(HERE).then(() => {
        complete = true;
      });
      h.system.create(object(2));
      first.resolve(FLOOR);
      await flush();
      expect(complete).toBe(false);
      expect(h.system.readinessAt(HERE).pending).toEqual([2]);
      second.resolve(FLOOR);
      await preparation;
      expect(h.installed.size).toBe(2);
      h.system.dispose();
    });

    it('includes a CreateObject queued just after an initially empty preparation starts', async () => {
      const col = deferred<ModelColliders>();
      const h = harness(() => col.promise);
      let complete = false;
      const preparation = h.system.prepareAt(HERE).then(() => {
        complete = true;
      });
      h.system.create(object());
      await flush();
      expect(complete).toBe(false);
      col.resolve(FLOOR);
      await preparation;
      h.system.dispose();
    });

    it('releases a destroyed dependency without waiting for it or unrelated distant assets', async () => {
      const never = deferred<ModelColliders>();
      const h = harness(() => never.promise);
      h.system.create(object());
      h.system.create(object(2, 2, 1000));
      const preparation = h.system.prepareAt(HERE);
      h.system.destroy(1);
      await expect(preparation).resolves.toMatchObject({ objects: [], ready: true });
      h.system.dispose();
    });

    it('rechecks pending objects moving into/out of the region without destabilizing an already-ready moving platform', async () => {
      const col = deferred<ModelColliders>();
      const h = harness(() => col.promise);
      h.system.create(object());
      const preparation = h.system.prepareAt(HERE);
      h.system.setPosition(1, { x: 1000, y: 0, z: 0 });
      await expect(preparation).resolves.toMatchObject({ objects: [], ready: true });
      h.system.move(1, ZERO, 1000, ZERO);
      h.time(1000);
      expect(h.system.readinessAt(HERE).pending).toEqual([1]);
      col.resolve(FLOOR);
      await h.system.prepareAt(HERE);
      const ready = h.system.readinessAt(HERE).fingerprint;
      h.system.move(1, { x: 10, y: 0, z: 0 }, 2, ZERO);
      h.time(1500);
      expect(h.system.readinessAt(HERE).fingerprint).toBe(ready);
      h.system.dispose();
    });

    it('settles missing/empty/unsupported authored assets as non-solid without inventing support', async () => {
      const h = harness(
        (id) => Promise.resolve(id === 1 ? null : { ...FLOOR, shape: { ...FLOOR.shape, boxes: [] } }),
        (id) =>
          id === 3
            ? Promise.reject(new ObjectModelUnavailableError('unknown catalog id'))
            : Promise.resolve(new Group()),
      );
      for (let id = 1; id <= 3; id++) h.system.create(object(id));
      await expect(h.system.prepareAt(HERE)).resolves.toMatchObject({ failed: [], nonSolid: [1, 2, 3], ready: true });
      expect(h.installed.size).toBe(0);
      expect(h.system.snapshot().map(({ collision }) => collision.status)).toEqual(['missing', 'empty', 'missing']);
      h.system.dispose();
    });

    it('re-resolves late object parents, but excludes external-root chains from solid dependencies', async () => {
      const col = deferred<ModelColliders>();
      const h = harness(() => col.promise);
      h.system.create({
        ...object(2),
        AttachmentData: { ...object().AttachmentData, id: 1, type: ObjectAttachmentType.Object },
      });
      expect(h.system.readinessAt(HERE)).toMatchObject({ nonSolid: [2], ready: true });
      const missing = h.system.readinessAt(HERE).fingerprint;
      h.system.create(object());
      expect(h.system.readinessAt(HERE).pending).toEqual([2, 1]);
      expect(h.system.readinessAt(HERE).fingerprint).not.toBe(missing);
      const preparation = h.system.prepareAt(HERE);
      h.system.attachToPlayer({ ObjectID: 1, Offset: ZERO, PlayerID: 7, Rotation: ZERO });
      await expect(preparation).resolves.toMatchObject({ pending: [], ready: true });
      col.resolve(FLOOR);
      await flush();
      expect(h.installed.size).toBe(0);
      h.system.dispose();
    });

    it('uses loaded authored bounds to include a nearby shape whose origin is outside the region', async () => {
      const offsetFloor: ModelColliders = {
        ...FLOOR,
        shape: { ...FLOOR.shape, boxes: [{ max: [-195, 5, 0], min: [-205, -5, -1] }] },
      };
      const h = harness(() => Promise.resolve(offsetFloor));
      h.system.create(object(1, 1, 200));
      await flush();
      expect(h.system.readinessAt(HERE, 10).objects).toEqual([1]);
      h.system.dispose();
    });
  });
});
