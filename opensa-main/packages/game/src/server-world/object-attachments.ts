import { Matrix4, type Object3D, Quaternion, Vector3 } from 'three';

import type { ServerObjectAttachmentData } from './types';

import { gtaEulerToQuaternion } from './gta-rotation';
import { ObjectAttachmentType } from './types';

export type ObjectAttachmentResolution = Readonly<{
  attached: boolean;
  collisionAllowed: boolean;
  teleport: boolean;
  worldMatrix: Matrix4 | null;
}>;
export type ObjectAttachmentSnapshot = Readonly<{
  bindGeneration: number;
  collisionPolicy: 'authored' | 'non-solid-external' | 'unresolved';
  resolvedWorldMatrix: null | readonly number[];
  status: 'cycle' | 'free' | 'missing-target' | 'resolved';
  syncRotation: boolean;
  targetId: null | number;
  type: ObjectAttachmentType;
}>;
/** Pass and node-resolution counts since construction (read-only diagnostics). */
export type ObjectAttachmentStats = Readonly<{
  fullUpdates: number;
  nodesResolved: number;
  /** Nodes currently attached to another object (the only ones that make a partial pass look for dependents). */
  objectAttached: number;
  partialUpdates: number;
}>;
export type RootAttachmentResolver = (id: number) => null | RootAttachmentTarget;

/** Native GTA Z-up rigid transform. Identity is stable for one pool entity's lifetime. */
export type RootAttachmentTarget = Readonly<{ identity: number | object | string; matrix: Matrix4 }>;

interface FreeResolution {
  elements: number[];
  resolved: Resolved;
}
interface Node {
  apply: (resolution: ObjectAttachmentResolution) => void;
  attachment: ServerObjectAttachmentData;
  boundIdentity: null | RootAttachmentTarget['identity'];
  /** A free node's last resolution: while its matrix is unchanged the next pass reuses it and allocates nothing. */
  free: FreeResolution | null;
  frozenRotation: null | Quaternion;
  local: Matrix4;
  object: Object3D;
  snapshot: ObjectAttachmentSnapshot;
}
interface Resolved {
  external: boolean;
  identity: RootAttachmentTarget['identity'];
  matrix: Matrix4;
}

const UNIT_SCALE = new Vector3(1, 1, 1);

/**
 * Attachments stay under the native entity root; a topological pass resolves their
 * native world matrices without reparenting model/material ownership. GTA's
 * Physical::PositionAttachedEntity transforms offsets by the parent matrix.
 */
export class ObjectAttachments {
  private bindGeneration = 0;
  private readonly counters = { fullUpdates: 0, nodesResolved: 0, partialUpdates: 0 };
  private readonly nodes = new Map<number, Node>();
  /** Ids attached to another object: the only nodes that can have dependents or ancestors. */
  private readonly objectAttached = new Set<number>();

  constructor(
    private readonly resolvers: {
      resolvePlayerTransform?: RootAttachmentResolver;
      resolveVehicleTransform?: RootAttachmentResolver;
    },
  ) {}

  add(id: number, object: Object3D, attachment: ServerObjectAttachmentData, apply: Node['apply']): void {
    this.nodes.set(id, {
      apply,
      attachment: copyAttachment(attachment),
      boundIdentity: null,
      free: null,
      frozenRotation: null,
      local: localMatrix(attachment),
      object,
      snapshot: initialSnapshot(attachment),
    });
    this.track(id, attachment);
  }

  clear(): void {
    this.nodes.clear();
    this.objectAttached.clear();
  }

  remove(id: number): void {
    this.nodes.delete(id);
    this.objectAttached.delete(id);
  }

  set(id: number, attachment: ServerObjectAttachmentData): void {
    const node = this.nodes.get(id);
    if (!node) return;
    node.attachment = copyAttachment(attachment);
    node.local = localMatrix(attachment);
    node.boundIdentity = null;
    node.free = null;
    node.frozenRotation = null;
    node.snapshot = initialSnapshot(attachment);
    this.track(id, attachment);
  }

  snapshotOf(id: number): ObjectAttachmentSnapshot {
    return this.nodes.get(id)!.snapshot;
  }

  /** Counters for the browser run: how many passes and node resolutions a burst cost. */
  stats(): ObjectAttachmentStats {
    return { ...this.counters, objectAttached: this.objectAttached.size };
  }

  /** Kahn ordering handles arbitrary creation order, long chains and cyclic dependencies. */
  update(): void {
    this.counters.fullUpdates++;
    this.resolveNodes(this.nodes);
  }

  /**
   * Re-resolve only what a change to `ids` can affect: those nodes, the nodes attached (transitively)
   * to them, and their ancestors (resolved again only because their result is the input of the rest).
   * A free object has no ancestors and, while no object is attached to another object, no dependents,
   * so a CreateObject/DestroyObject burst costs O(1) per object instead of one full pass per object.
   * Ids that no longer exist are legal (a destroyed id still has dependents to re-resolve). Nodes
   * outside that set keep their previous resolution; the per-frame {@link update} still refreshes all.
   */
  updateFor(ids: Iterable<number>): void {
    const members = new Map<number, Node>();
    const children = this.objectAttached.size > 0 ? this.childIndex() : null;
    const visited = new Set<number>();
    const ancestors = new Set<number>();
    for (const id of ids) {
      const stack = [id];
      while (stack.length > 0) {
        const current = stack.pop()!;
        if (visited.has(current)) continue;
        visited.add(current);
        const node = this.nodes.get(current);
        if (node) members.set(current, node);
        for (const child of children?.get(current) ?? []) stack.push(child);
      }
      let node = this.nodes.get(id);
      while (node && node.attachment.type === ObjectAttachmentType.Object && !ancestors.has(node.attachment.id)) {
        ancestors.add(node.attachment.id);
        const parent = this.nodes.get(node.attachment.id);
        if (!parent) break;
        members.set(node.attachment.id, parent);
        node = parent;
      }
    }
    this.counters.partialUpdates++;
    this.resolveNodes(members);
  }

  /** parent object id -> ids attached to it, built only from the (usually empty) object-attached set. */
  private childIndex(): Map<number, number[]> {
    const index = new Map<number, number[]>();
    for (const id of this.objectAttached) {
      const parentId = this.nodes.get(id)?.attachment.id;
      if (parentId === undefined) continue;
      const list = index.get(parentId) ?? [];
      list.push(id);
      index.set(parentId, list);
    }

    return index;
  }

  private hide(node: Node, status: 'cycle' | 'missing-target'): null {
    node.boundIdentity = null;
    node.frozenRotation = null;
    node.snapshot = { ...node.snapshot, collisionPolicy: 'unresolved', resolvedWorldMatrix: null, status };
    node.apply({ attached: true, collisionAllowed: false, teleport: true, worldMatrix: null });

    return null;
  }

  private parent(node: Node, results: ReadonlyMap<number, null | Resolved>): null | Resolved {
    const { id, type } = node.attachment;
    if (type === ObjectAttachmentType.Object) return results.get(id) ?? null;
    const target =
      type === ObjectAttachmentType.Player
        ? this.resolvers.resolvePlayerTransform?.(id)
        : type === ObjectAttachmentType.Vehicle
          ? this.resolvers.resolveVehicleTransform?.(id)
          : null;
    if (!target) return null;
    const matrix = rigidMatrix(target.matrix);

    return matrix ? { ...target, external: true, matrix } : null;
  }

  private resolve(node: Node, results: ReadonlyMap<number, null | Resolved>): null | Resolved {
    const { attachment } = node;
    if (attachment.type === ObjectAttachmentType.None) {
      node.object.updateMatrix();
      const elements = node.object.matrix.elements;
      const cached = node.free;
      // Unchanged since the pass that applied it (the per-frame case for a still object): nothing to redo or allocate.
      if (cached !== null && sameElements(cached.elements, elements)) {
        return cached.resolved;
      }
      const matrix = node.object.matrix.clone();
      node.snapshot = {
        ...node.snapshot,
        collisionPolicy: 'authored',
        resolvedWorldMatrix: matrix.toArray(),
        status: 'free',
      };
      node.apply({ attached: false, collisionAllowed: true, teleport: false, worldMatrix: matrix });
      const resolved: Resolved = { external: false, identity: node.object, matrix };
      node.free = { elements: elements.slice(), resolved };

      return resolved;
    }
    const parent = this.parent(node, results);
    if (!parent) return this.hide(node, 'missing-target');
    const rebind = parent.identity !== node.boundIdentity;
    const matrix = new Matrix4().multiplyMatrices(parent.matrix, node.local);
    if (rebind) {
      node.boundIdentity = parent.identity;
      node.frozenRotation = new Quaternion().setFromRotationMatrix(matrix);
      node.snapshot = { ...node.snapshot, bindGeneration: ++this.bindGeneration };
    }
    if (!attachment.syncRotation && node.frozenRotation) {
      matrix.compose(new Vector3().setFromMatrixPosition(matrix), node.frozenRotation, UNIT_SCALE);
    }
    node.snapshot = {
      ...node.snapshot,
      collisionPolicy: parent.external ? 'non-solid-external' : 'authored',
      resolvedWorldMatrix: matrix.toArray(),
      status: 'resolved',
    };
    node.apply({ attached: true, collisionAllowed: !parent.external, teleport: rebind, worldMatrix: matrix });

    return { external: parent.external, identity: node.object, matrix };
  }

  private resolveNodes(nodes: ReadonlyMap<number, Node>): void {
    const children = new Map<number, number[]>();
    const queue: number[] = [];
    for (const [id, node] of nodes) {
      const { attachment } = node;
      if (attachment.type === ObjectAttachmentType.Object && nodes.has(attachment.id)) {
        const list = children.get(attachment.id) ?? [];
        list.push(id);
        children.set(attachment.id, list);
      } else queue.push(id);
    }
    // Only a node somebody is attached to needs its result kept: a pass over free objects stores nothing.
    const results = new Map<number, null | Resolved>();
    for (const id of queue) {
      const resolved = this.resolve(nodes.get(id)!, results);
      const dependents = children.get(id);
      if (dependents !== undefined) {
        results.set(id, resolved);
        for (const dependent of dependents) queue.push(dependent);
      }
    }
    // Remaining nodes are in a cycle or depend on one; no wrong-position fallback.
    if (queue.length < nodes.size) {
      const resolved = new Set(queue);
      for (const [id, node] of nodes) if (!resolved.has(id)) this.hide(node, 'cycle');
    }
    this.counters.nodesResolved += nodes.size;
  }

  private track(id: number, attachment: ServerObjectAttachmentData): void {
    if (attachment.type === ObjectAttachmentType.Object) this.objectAttached.add(id);
    else this.objectAttached.delete(id);
  }
}

function copyAttachment(data: ServerObjectAttachmentData): ServerObjectAttachmentData {
  return { ...data, offset: { ...data.offset }, rotation: { ...data.rotation } };
}

function initialSnapshot(attachment: ServerObjectAttachmentData): ObjectAttachmentSnapshot {
  const free = attachment.type === ObjectAttachmentType.None;

  return {
    bindGeneration: 0,
    collisionPolicy: free ? 'authored' : 'unresolved',
    resolvedWorldMatrix: null,
    status: free ? 'free' : 'missing-target',
    syncRotation: attachment.syncRotation,
    targetId: free ? null : attachment.id,
    type: attachment.type,
  };
}

function localMatrix(data: ServerObjectAttachmentData): Matrix4 {
  return new Matrix4().compose(
    new Vector3(data.offset.x, data.offset.y, data.offset.z),
    gtaEulerToQuaternion(data.rotation, new Quaternion()),
    UNIT_SCALE,
  );
}

/** Scale on a render model must not scale attachment offsets in GTA units. */
function rigidMatrix(source: Matrix4): Matrix4 | null {
  if (!source.elements.every(Number.isFinite) || Math.abs(source.determinant()) < 1e-8) return null;
  const position = new Vector3();
  const rotation = new Quaternion();
  source.decompose(position, rotation, new Vector3());

  return new Matrix4().compose(position, rotation.normalize(), UNIT_SCALE);
}

function sameElements(a: readonly number[], b: readonly number[]): boolean {
  return a.every((value, index) => value === b[index]);
}
