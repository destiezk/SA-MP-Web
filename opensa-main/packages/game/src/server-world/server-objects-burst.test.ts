import { Euler, Group, Matrix4, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import type { ObjectAttachments } from './object-attachments';
import type { ServerObject, ServerObjectAttachmentData } from './types';

import { ServerObjectsSystem } from './server-objects.system';
import { ObjectAttachmentType } from './types';

const ZERO = { x: 0, y: 0, z: 0 };

interface Internals {
  attachments: ObjectAttachments;
}

function attachment(type: ObjectAttachmentType, id: number, z = 30): ServerObjectAttachmentData {
  return { id, offset: { x: 2, y: 0, z: 1 }, rotation: { x: 0, y: 0, z }, syncRotation: true, type };
}

/** `reference: true` forces the pre-fix behaviour (a full pass after every operation) for differential checks. */
function build(reference: boolean, playerX = { value: 100 }): ServerObjectsSystem {
  const system = new ServerObjectsSystem({
    entityRoot: new Group(),
    loadObjectModel: null,
    now: (): number => 0,
    resolvePlayerTransform: (id) => (id < 3 ? { identity: `p${id}`, matrix: transform(playerX.value + id) } : null),
    resolveVehicleTransform: (id) => (id < 3 ? { identity: `v${id}`, matrix: transform(7 + id) } : null),
  });
  if (reference) {
    const attachments = (system as unknown as Internals).attachments;
    attachments.updateFor = (): void => attachments.update();
  }

  return system;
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
    Position: { x: id, y: 20, z: 5 },
    Rotation: ZERO,
  };
}

/** The observable state, minus `bindGeneration` (a global counter whose per-node values depend on resolve order). */
function observable(system: ServerObjectsSystem): unknown {
  return system.snapshot().map((row) => ({
    attachment: { ...row.attachment, bindGeneration: undefined },
    id: row.id,
    position: row.position,
    visible: system.poseOf(row.id) !== null,
  }));
}

function rng(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;

    return state / 0x100000000;
  };
}

function transform(x: number): Matrix4 {
  return new Matrix4().compose(
    new Vector3(x, 2, 3),
    new Quaternion().setFromEuler(new Euler(0, 0, 0.5)),
    new Vector3(1, 1, 1),
  );
}

describe('server objects create/destroy bursts', () => {
  describe('negative cases', () => {
    it('does not re-resolve every object for every CreateObject (no full pass, one node per create)', () => {
      const system = build(false);
      for (let id = 1; id <= 300; id++) system.create(object(id));

      expect(system.attachmentStats()).toEqual({
        fullUpdates: 0,
        nodesResolved: 300,
        objectAttached: 0,
        partialUpdates: 300,
      });
    });

    it('does not re-resolve every object for every DestroyObject', () => {
      const system = build(false);
      for (let id = 1; id <= 300; id++) system.create(object(id));
      for (let id = 1; id <= 200; id++) system.destroy(id);

      const stats = system.attachmentStats();
      expect(stats.fullUpdates).toBe(0);
      expect(stats.nodesResolved).toBe(300); // destroying a free object resolves nothing
      expect(system.snapshot()).toHaveLength(100);
    });

    it('does not leave a dependent visible after its parent object is destroyed', () => {
      const system = build(false);
      system.create(object(2, attachment(ObjectAttachmentType.Object, 1)));
      system.create(object(1));
      expect(system.snapshot().find((row) => row.id === 2)!.attachment.status).toBe('resolved');

      system.destroy(1);

      const child = system.snapshot().find((row) => row.id === 2)!;
      expect(child.attachment.status).toBe('missing-target');
      expect(system.poseOf(2)).toBeNull();
    });

    it('does not leave a dependent hidden when its parent is created after it', () => {
      const system = build(false);
      system.create(object(2, attachment(ObjectAttachmentType.Object, 1)));
      expect(system.poseOf(2)).toBeNull();

      system.create(object(1));

      expect(system.poseOf(2)).not.toBeNull();
      expect(system.snapshot().find((row) => row.id === 2)!.attachment.status).toBe('resolved');
    });

    it('does not resolve a three-deep chain created leaf first until the root exists, then resolves all of it', () => {
      const system = build(false);
      system.create(object(3, attachment(ObjectAttachmentType.Object, 2)));
      system.create(object(2, attachment(ObjectAttachmentType.Object, 1)));
      expect(system.snapshot().map((row) => row.attachment.status)).toEqual(['missing-target', 'missing-target']);

      system.create(object(1));

      expect(
        system
          .snapshot()
          .map((row) => row.attachment.status)
          .sort(),
      ).toEqual(['free', 'resolved', 'resolved']);
      expect(system.poseOf(3)).not.toBeNull();
    });

    it('does not overflow the stack or lose a node on a 2,000 object chain created leaf first', () => {
      const system = build(false);
      const length = 2000;
      for (let id = length; id >= 2; id--)
        system.create(object(id, attachment(ObjectAttachmentType.Object, id - 1, 0)));
      system.create(object(1));

      expect(system.snapshot()).toHaveLength(length);
      expect(system.snapshot().every((row) => row.attachment.status !== 'missing-target')).toBe(true);
      expect(system.poseOf(length)).not.toBeNull();
    });

    it('does not resolve an unrelated attached object on a create (it waits for the frame pass)', () => {
      const player = { value: 100 };
      const system = build(false, player);
      system.create(object(1, attachment(ObjectAttachmentType.Player, 1)));
      const before = JSON.stringify(observable(system));
      player.value = 500;

      system.create(object(2));
      expect(JSON.stringify((observable(system) as { id: number }[]).filter((row) => row.id === 1))).toBe(
        JSON.stringify((JSON.parse(before) as { id: number }[]).filter((row) => row.id === 1)),
      );

      system.update(); // the per-frame full pass refreshes it
      const after = system.snapshot().find((row) => row.id === 1)!;
      expect(after.attachment.resolvedWorldMatrix![12]).not.toBe(
        (JSON.parse(before) as { attachment: { resolvedWorldMatrix: number[] } }[])[0].attachment
          .resolvedWorldMatrix[12],
      );
    });

    it('forgets an object-attached node once it is destroyed, so later bursts skip the dependents search', () => {
      const system = build(false);
      system.create(object(1));
      system.create(object(2, attachment(ObjectAttachmentType.Object, 1)));
      system.create(object(3, attachment(ObjectAttachmentType.Object, 1)));
      expect(system.attachmentStats().objectAttached).toBe(2);

      system.destroy(2);
      expect(system.attachmentStats().objectAttached).toBe(1);
      system.destroy(3);
      expect(system.attachmentStats().objectAttached).toBe(0);
      system.create(object(3)); // re-created as a free object under the same id
      expect(system.attachmentStats().objectAttached).toBe(0);
    });

    it('a re-created id that is no longer attached stops being tracked as object-attached', () => {
      const system = build(false);
      system.create(object(1));
      system.create(object(2, attachment(ObjectAttachmentType.Object, 1)));
      system.create(object(2)); // same id, now free
      expect(system.attachmentStats().objectAttached).toBe(0);
    });

    it('keeps cycles hidden while they are built one object at a time', () => {
      const system = build(false);
      system.create(object(1, attachment(ObjectAttachmentType.Object, 2)));
      system.create(object(2, attachment(ObjectAttachmentType.Object, 1)));
      system.create(object(3, attachment(ObjectAttachmentType.Object, 2)));

      expect(system.snapshot().map((row) => row.attachment.status)).toEqual(['cycle', 'cycle', 'cycle']);
    });

    it('tolerates unknown ids in setPosition, setRotation and destroy without a full pass', () => {
      const system = build(false);
      system.create(object(1));
      expect(() => {
        system.setPosition(404, { x: 1, y: 1, z: 1 });
        system.setRotation(404, { x: 1, y: 1, z: 1 });
        system.destroy(404);
      }).not.toThrow();
      expect(system.attachmentStats().fullUpdates).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('matches a full pass after every operation across 40 seeded random sequences', () => {
      const types = [
        ObjectAttachmentType.None,
        ObjectAttachmentType.Object,
        ObjectAttachmentType.Object,
        ObjectAttachmentType.Player,
        ObjectAttachmentType.Vehicle,
      ];
      for (let seed = 1; seed <= 40; seed++) {
        const random = rng(seed * 7919);
        const fast = build(false);
        const full = build(true);
        for (let step = 0; step < 120; step++) {
          // every random draw happens once, before the operation is applied to both systems
          const id = 1 + Math.floor(random() * 14);
          const kind = random();
          const type = types[Math.floor(random() * types.length)];
          const target =
            type === ObjectAttachmentType.Object ? 1 + Math.floor(random() * 14) : Math.floor(random() * 4);
          const apply = (system: ServerObjectsSystem): void => {
            if (kind < 0.45) system.create(object(id, attachment(type, target, 10 * step)));
            else if (kind < 0.65) system.destroy(id);
            else if (kind < 0.8) system.setPosition(id, { x: step, y: id, z: 1 });
            else if (kind < 0.9) system.setRotation(id, { x: 0, y: 0, z: step * 9 });
            else
              system.attachToPlayer({ ObjectID: id, Offset: { x: 1, y: 2, z: 3 }, PlayerID: target, Rotation: ZERO });
          };
          apply(fast);
          apply(full);
          expect(observable(fast), `seed ${seed} step ${step}`).toEqual(observable(full));
        }
        expect(fast.attachmentStats().fullUpdates).toBe(0);
      }
    });

    it('keeps final state equal to the full pass after external transforms move and a frame update runs', () => {
      const playerFast = { value: 100 };
      const playerFull = { value: 100 };
      const fast = build(false, playerFast);
      const full = build(true, playerFull);
      for (const system of [fast, full]) {
        system.create(object(1, attachment(ObjectAttachmentType.Player, 1)));
        system.create(object(2, attachment(ObjectAttachmentType.Object, 1)));
        system.create(object(3));
        system.create(object(4, attachment(ObjectAttachmentType.Vehicle, 2)));
      }
      playerFast.value = 900;
      playerFull.value = 900;
      fast.update();
      full.update();

      expect(observable(fast)).toEqual(observable(full));
      expect(fast.snapshot().find((row) => row.id === 2)!.attachment.status).toBe('resolved');
    });

    it('a 450-object stream-in then a 308-object stream-out costs O(objects) resolutions, not O(objects squared)', () => {
      const system = build(false);
      for (let id = 1; id <= 492; id++) system.create(object(id));
      for (let id = 1; id <= 308; id++) system.destroy(id);

      const stats = system.attachmentStats();
      expect(stats.fullUpdates).toBe(0);
      expect(stats.nodesResolved).toBeLessThanOrEqual(492);
      expect(system.snapshot()).toHaveLength(184);
    });

    it('still runs the full pass every frame', () => {
      const system = build(false);
      for (let id = 1; id <= 5; id++) system.create(object(id));
      system.update();
      system.update();

      expect(system.attachmentStats()).toMatchObject({ fullUpdates: 2 });
    });
  });
});
