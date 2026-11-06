import { Group, Matrix4, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import type { ObjectAttachmentResolution } from './object-attachments';
import type { ServerObject, ServerObjectAttachmentData } from './types';

import { ObjectAttachments } from './object-attachments';
import { ServerObjectsSystem } from './server-objects.system';
import { ObjectAttachmentType } from './types';

const ZERO = { x: 0, y: 0, z: 0 };

function attachment(type: ObjectAttachmentType, id: number): ServerObjectAttachmentData {
  return { id, offset: { x: 2, y: 0, z: 1 }, rotation: ZERO, syncRotation: true, type };
}

/** Forget every cached free resolution, as if the next pass were the first. */
function dropCaches(system: ServerObjectsSystem): void {
  const attachments = (system as unknown as { attachments: { nodes: Map<number, { free: unknown }> } }).attachments;
  for (const node of attachments.nodes.values()) node.free = null;
}

function freeNode(
  attachments: ObjectAttachments,
  id: number,
): { applied: ObjectAttachmentResolution[]; object: Group } {
  const object = new Group();
  const applied: ObjectAttachmentResolution[] = [];
  attachments.add(id, object, attachment(ObjectAttachmentType.None, 0), (resolution) => {
    applied.push(resolution);
  });

  return { applied, object };
}

function observable(system: ServerObjectsSystem): unknown {
  return system.snapshot().map((row) => ({
    attachment: { ...row.attachment, bindGeneration: undefined },
    id: row.id,
    position: row.position,
    visible: system.poseOf(row.id) !== null,
  }));
}

function serverObject(id: number, attached = attachment(ObjectAttachmentType.None, 0)): ServerObject {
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

describe('object attachments per-frame pass', () => {
  describe('negative cases', () => {
    it('does not re-apply or re-allocate the resolution of a free object whose matrix did not change', () => {
      const attachments = new ObjectAttachments({});
      const { applied } = freeNode(attachments, 1);
      attachments.update();
      const first = attachments.snapshotOf(1);

      for (let frame = 0; frame < 5; frame++) attachments.update();

      expect(applied).toHaveLength(1);
      expect(attachments.snapshotOf(1)).toBe(first); // same snapshot object, same matrix array: nothing allocated
      expect(attachments.snapshotOf(1).resolvedWorldMatrix).toBe(first.resolvedWorldMatrix);
    });

    it('does not keep a stale resolution after the object moved, rotated or scaled', () => {
      const attachments = new ObjectAttachments({});
      const { applied, object } = freeNode(attachments, 1);
      attachments.update();

      object.position.set(5, 6, 7);
      attachments.update();
      object.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), 1);
      attachments.update();
      object.scale.set(2, 2, 2);
      attachments.update();

      expect(applied).toHaveLength(4);
      expect(attachments.snapshotOf(1).resolvedWorldMatrix).toEqual(object.matrix.toArray());
      expect(applied[3].worldMatrix!.elements).toEqual(object.matrix.elements);
    });

    it('does not mutate a matrix handed to apply when a later frame is skipped', () => {
      const attachments = new ObjectAttachments({});
      const { applied, object } = freeNode(attachments, 1);
      attachments.update();
      const handed = applied[0].worldMatrix!.clone();
      attachments.update();
      object.position.set(9, 9, 9);
      attachments.update();

      expect(applied[0].worldMatrix!.equals(handed)).toBe(true);
    });

    it('does not reuse a free resolution once the node is attached to a player', () => {
      const system = new ServerObjectsSystem({
        entityRoot: new Group(),
        loadObjectModel: null,
        now: (): number => 0,
        resolvePlayerTransform: () => ({
          identity: 'p',
          matrix: new Matrix4().compose(new Vector3(50, 0, 0), new Quaternion(), new Vector3(1, 1, 1)),
        }),
      });
      system.create(serverObject(1));
      system.update();
      system.attachToPlayer({ ObjectID: 1, Offset: { x: 1, y: 0, z: 0 }, PlayerID: 3, Rotation: ZERO });
      system.update();

      const row = system.snapshot()[0];
      expect(row.attachment.status).toBe('resolved');
      expect(row.position.x).toBeCloseTo(51, 6);
    });

    it('re-applies a node that goes free -> attached -> free again (the cached free resolution is dropped on set)', () => {
      const attachments = new ObjectAttachments({
        resolvePlayerTransform: () => ({ identity: 'p', matrix: new Matrix4().makeTranslation(40, 0, 0) }),
      });
      const { applied, object } = freeNode(attachments, 1);
      attachments.update();
      attachments.set(1, attachment(ObjectAttachmentType.Player, 3));
      attachments.update();
      expect(applied[applied.length - 1]).toMatchObject({ attached: true });

      attachments.set(1, attachment(ObjectAttachmentType.None, 0));
      attachments.update();

      expect(applied[applied.length - 1]).toMatchObject({ attached: false });
      expect(applied[applied.length - 1].worldMatrix!.elements).toEqual(object.matrix.elements);
      expect(applied).toHaveLength(3);
    });

    it('does not cache a hidden node: a child waits for its parent, then resolves and keeps following it', () => {
      const system = new ServerObjectsSystem({ entityRoot: new Group(), loadObjectModel: null, now: (): number => 0 });
      system.create(serverObject(2, attachment(ObjectAttachmentType.Object, 1)));
      system.update();
      expect(system.poseOf(2)).toBeNull();

      system.create(serverObject(1));
      system.update();
      system.setPosition(1, { x: 100, y: 0, z: 0 });
      system.update();

      expect(system.poseOf(2)!.position.x).toBeCloseTo(102, 6);
    });

    it('still hides cycles after the allocation-free pass', () => {
      const system = new ServerObjectsSystem({ entityRoot: new Group(), loadObjectModel: null, now: (): number => 0 });
      system.create(serverObject(1, attachment(ObjectAttachmentType.Object, 2)));
      system.create(serverObject(2, attachment(ObjectAttachmentType.Object, 1)));
      system.create(serverObject(3));
      for (let frame = 0; frame < 3; frame++) system.update();

      expect(system.snapshot().map((row) => row.attachment.status)).toEqual(['cycle', 'cycle', 'free']);
    });
  });

  describe('positive cases', () => {
    it('a moving object is re-resolved every frame and arrives exactly at its target', () => {
      let now = 0;
      const system = new ServerObjectsSystem({
        entityRoot: new Group(),
        loadObjectModel: null,
        now: (): number => now,
      });
      system.create(serverObject(1));
      system.create(serverObject(2, attachment(ObjectAttachmentType.Object, 1)));
      system.move(1, { x: 101, y: 20, z: 5 }, 10, ZERO);
      const seen = new Set<number>();
      for (let frame = 0; frame < 12; frame++) {
        now += 1000;
        system.update();
        seen.add(system.poseOf(1)!.position.x);
      }

      expect(seen.size).toBeGreaterThan(5);
      expect(system.poseOf(1)!.position.x).toBeCloseTo(101, 6);
      expect(system.poseOf(2)!.position.x).toBeCloseTo(103, 6);
    });

    it('the cache never changes what a pass produces: 30 random sequences, caches dropped and compared after every frame', () => {
      for (let seed = 1; seed <= 30; seed++) {
        let state = seed * 2654435761;
        const random = (): number => {
          state = (Math.imul(state, 1664525) + 1013904223) >>> 0;

          return state / 0x100000000;
        };
        let now = 0;
        const system = new ServerObjectsSystem({
          entityRoot: new Group(),
          loadObjectModel: null,
          now: (): number => now,
          resolvePlayerTransform: (id) =>
            id < 3 ? { identity: `p${id}`, matrix: new Matrix4().makeTranslation(id * 10 + now / 1000, 1, 2) } : null,
        });
        for (let step = 0; step < 80; step++) {
          const id = 1 + Math.floor(random() * 10);
          const kind = random();
          if (kind < 0.3) {
            const type = [ObjectAttachmentType.None, ObjectAttachmentType.Object, ObjectAttachmentType.Player][
              Math.floor(random() * 3)
            ];
            system.create(
              serverObject(
                id,
                attachment(
                  type,
                  type === ObjectAttachmentType.Object ? 1 + Math.floor(random() * 10) : Math.floor(random() * 4),
                ),
              ),
            );
          } else if (kind < 0.4) system.destroy(id);
          else if (kind < 0.55) system.setPosition(id, { x: step, y: id, z: 1 });
          else if (kind < 0.65) system.setRotation(id, { x: 0, y: 0, z: step * 7 });
          else if (kind < 0.8) system.move(id, { x: id * 5, y: step, z: 0 }, 3, { x: 0, y: 0, z: 90 });
          else if (kind < 0.85)
            system.attachToPlayer({ ObjectID: id, Offset: ZERO, PlayerID: Math.floor(random() * 4), Rotation: ZERO });
          now += 250;
          system.update();
          const cached = JSON.stringify(observable(system));
          dropCaches(system);
          system.update();
          expect(JSON.stringify(observable(system)), `seed ${seed} step ${step}`).toBe(cached);
        }
      }
    });
  });
});
