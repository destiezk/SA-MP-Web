import type { Object3D, Quaternion, Vector3 } from 'three';

import { Box3, Vector3 as ThreeVector3 } from 'three';

import type { System } from '../core/system';
import type { ModelColliders } from '../interfaces/collider.interface';
import type { ObjectCollisionPhysics, ObjectCollisionSnapshot } from './object-collision';
import type { ObjectMaterialTextureLoader, ObjectTextTextureFactory } from './object-materials';
import type { GtaVector3, ServerObject, ServerObjectAttachToPlayer, ServerObjectMaterialData } from './types';

import {
  ObjectAttachments,
  type ObjectAttachmentSnapshot,
  type ObjectAttachmentStats,
  type RootAttachmentResolver,
} from './object-attachments';
import {
  ObjectDestinationChanges,
  type ObjectDestinationPreparationOptions,
  type ObjectDestinationReadiness,
} from './object-destination-readiness';
import { ObjectModelUnavailableError } from './object-model-loader';
import { ServerObjectEntity } from './server-object-entity';
import { ObjectAttachmentType } from './types';

export type { ObjectDestinationPreparationOptions, ObjectDestinationReadiness } from './object-destination-readiness';
export { ObjectDestinationPreparationError } from './object-destination-readiness';

/** Edge length (GTA units) of the fallback box shown until/unless a model loads. */
export const FALLBACK_OBJECT_SIZE = 2;

/** Everything the server-object world needs from the host app. */
export interface ServerObjectsDeps {
  createTextTexture?: ObjectTextTextureFactory;
  /** Root for server entities (native GTA Z-up; `game.getEntityRoot()`). */
  entityRoot: Object3D;
  loadMaterialTexture?: ObjectMaterialTextureLoader;
  /** Numeric object catalog → authored native/addon COL; null means no authored collision. */
  loadObjectCollision?: (modelId: number) => Promise<ModelColliders | null>;
  /**
   * On-demand model resolution by SA model id — must return a renderable in
   * native GTA Z-up space (like the adapter's character/vehicle loads).
   * `null` = no seam: objects keep the fallback primitive box (also when a
   * load rejects). The GTA adapter supplies a numeric IDE catalog loader.
   */
  loadObjectModel: ((modelId: number) => Promise<Object3D>) | null;
  /** Wall clock in ms for move animations (defaults to `performance.now`). */
  now: (() => number) | null;
  /** The engine physics world (all server object coordinates are native GTA Z-up). */
  objectPhysics?: ObjectCollisionPhysics;
  resolvePlayerTransform?: RootAttachmentResolver;
  resolveVehicleTransform?: RootAttachmentResolver;
}

/**
 * Renders script-created server objects (RPC 44 and friends): one native Z-up
 * wrapper per `ObjectID`, placed at the protocol position/rotation, animated
 * by MoveObject, removed by DestroyObject. The session layer relays decoded
 * RPC payloads straight into {@link create}/{@link destroy}/{@link move}
 * (field names are the wire names). Object/root attachments resolve native world transforms;
 * DrawDistance is not yet enforced. CameraCollision controls camera sweeps independently of physical collision. Material slots are
 * applied per instance; authored COL bodies follow the same pose and lifecycle. Fits the game loop's `System`
 * interface (`update` per frame).
 */
export class ServerObjectsSystem implements System {
  readonly name = 'server-objects';

  private readonly attachments: ObjectAttachments;
  private readonly collisionBounds = new Map<number, Box3>();
  private readonly collisionPromises = new Map<number, Promise<ModelColliders | null>>();
  private readonly destinationChanges = new ObjectDestinationChanges();
  private readonly entities = new Map<number, ServerObjectEntity>();
  private readonly failures = new Map<ServerObjectEntity, unknown>();
  private readonly identities = new WeakMap<ServerObjectEntity, number>();
  /** One load per ModelID, shared by clone — failures cache too (no retry storm). */
  private readonly modelPromises = new Map<number, Promise<Object3D>>();
  private nextIdentity = 0;
  private readonly now: () => number;
  private readonly renderFailures = new Set<ServerObjectEntity>();
  private readonly renderLoads = new Map<ServerObjectEntity, Promise<Object3D>>();

  constructor(private readonly deps: ServerObjectsDeps) {
    this.attachments = new ObjectAttachments(deps);
    this.now = deps.now ?? ((): number => performance.now());
  }

  /** Attachment pass counters (diagnostics for the browser run: a burst must not cost one full pass per object). */
  attachmentStats(): ObjectAttachmentStats {
    return this.attachments.stats();
  }

  /** RPC 75 relays the wire payload without remapping its root-local offset. */
  attachToPlayer(data: ServerObjectAttachToPlayer): void {
    const entity = this.entities.get(data.ObjectID);
    if (!entity) return;
    entity.stopMove();
    this.attachments.set(data.ObjectID, {
      id: data.PlayerID,
      offset: data.Offset,
      rotation: data.Rotation,
      syncRotation: true,
      type: ObjectAttachmentType.Player,
    });
    this.attachments.updateFor([data.ObjectID]);
    this.destinationChanges.changed();
  }

  /**
   * RPC 44 CreateObject (re-sent ids replace the previous entity, matching
   * server id reuse). The fallback box shows immediately; the real model, when
   * the loader provides one, swaps in when it resolves.
   */
  create(obj: ServerObject): void {
    this.destroy(obj.ObjectID);
    const entity = new ServerObjectEntity(
      obj.ObjectID,
      FALLBACK_OBJECT_SIZE,
      this.deps.loadMaterialTexture,
      this.deps.createTextTexture,
      obj.ModelID,
      this.deps.objectPhysics,
      this.deps.loadObjectCollision !== undefined && this.deps.loadObjectModel !== null,
      obj.CameraCollision,
    );
    entity.setPosition(obj.Position);
    entity.setRotation(obj.Rotation);
    this.deps.entityRoot.add(entity.wrapper);
    this.entities.set(obj.ObjectID, entity);
    this.identities.set(entity, this.nextIdentity++);
    this.attachments.add(obj.ObjectID, entity.wrapper, obj.AttachmentData, (resolution) =>
      entity.applyAttachment(resolution),
    );
    this.attachments.updateFor([obj.ObjectID]);
    for (let index = 0; index < Math.min(16, obj.Materials.length); index++) {
      const material = obj.Materials[index];
      if (material?.used) entity.setMaterial(index, material);
    }
    this.destinationChanges.changed();
    this.loadEntity(obj.ObjectID, entity);
  }

  /** RPC 47 DestroyObject (unknown ids are a no-op — the pool may already be ahead). */
  destroy(objectId: number): void {
    const entity = this.entities.get(objectId);
    if (entity === undefined) {
      return;
    }
    this.entities.delete(objectId);
    this.failures.delete(entity);
    this.renderLoads.delete(entity);
    this.renderFailures.delete(entity);
    this.attachments.remove(objectId);
    entity.dispose();
    this.attachments.updateFor([objectId]);
    this.destinationChanges.changed();
  }

  /** Remove every object (disconnect teardown). */
  dispose(): void {
    for (const entity of this.entities.values()) {
      entity.dispose();
    }
    this.entities.clear();
    this.attachments.clear();
    this.failures.clear();
    this.renderLoads.clear();
    this.renderFailures.clear();
    this.destinationChanges.clear();
  }

  /**
   * RPC 99 MoveObject relayed: animate to `target`/`targetRot` at the wire
   * `speed` (GTA units per second). Unknown ids are a no-op — the client only
   * moves objects the server has created for it.
   */
  move(objectId: number, target: GtaVector3, speed: number, targetRot: GtaVector3): void {
    const entity = this.entities.get(objectId);
    if (entity === undefined) {
      return;
    }
    entity.startMove(target, targetRot, speed, this.now());
    this.destinationChanges.changed();
  }

  /** The rendered pose (null when absent or an attachment target cannot be resolved). */
  poseOf(objectId: number): null | { position: Vector3; rotation: Quaternion } {
    const entity = this.entities.get(objectId);
    if (entity === undefined || !entity.wrapper.visible) {
      return null;
    }

    return { position: entity.wrapper.position.clone(), rotation: entity.wrapper.quaternion.clone() };
  }

  /** Wait for current authored collision installation, following replacement/removal and late creates while waiting. */
  prepareAt(
    position: readonly [number, number, number],
    options: ObjectDestinationPreparationOptions = {},
  ): Promise<ObjectDestinationReadiness> {
    const destination: [number, number, number] = [...position];

    return this.destinationChanges.prepare(() => this.readinessAt(destination, options.radius), options.signal);
  }

  /** Known nearby dependencies only; unreceived future RPCs and unknown distant model bounds are not predictable. */
  readinessAt(position: readonly [number, number, number], radius = 150): ObjectDestinationReadiness {
    if (!position.every(Number.isFinite) || !Number.isFinite(radius) || radius < 0)
      throw new RangeError('Object destination position and radius must be finite; radius must be non-negative');
    const point = new ThreeVector3(...position);
    const failed: number[] = [],
      nonSolid: number[] = [],
      objects: number[] = [],
      pending: number[] = [];
    const errors: { error: unknown; modelId: number; objectId: number }[] = [];
    const fingerprints: string[] = [];
    for (const [id, entity] of this.entities) {
      entity.wrapper.updateMatrix();
      const bounds = this.collisionBounds.get(entity.modelId)?.clone().applyMatrix4(entity.wrapper.matrix);
      const distance =
        bounds && !bounds.isEmpty() ? bounds.distanceToPoint(point) : entity.wrapper.position.distanceTo(point);
      if (distance > radius) continue;
      const attachment = this.attachments.snapshotOf(id);
      if (attachment.collisionPolicy === 'non-solid-external') continue;
      objects.push(id);
      const collision = entity.collision.snapshot();
      fingerprints.push(
        `${id}:${this.identities.get(entity)}:${attachment.bindGeneration}:${attachment.collisionPolicy}:${collision.status}:${collision.bodies}`,
      );
      if (collision.status === 'pending') pending.push(id);
      else if (collision.status === 'failed') {
        failed.push(id);
        errors.push({ error: this.failures.get(entity), modelId: entity.modelId, objectId: id });
      } else if (collision.status !== 'ready') nonSolid.push(id);
    }

    return {
      errors,
      failed,
      fingerprint: `${this.destinationChanges.generation}|${fingerprints.join('|')}`,
      generation: this.destinationChanges.generation,
      nonSolid,
      objects,
      pending,
      ready: pending.length === 0 && failed.length === 0,
      revision: this.destinationChanges.revision,
    };
  }

  /** Re-resolve current MP roots after their animation tick, without advancing MoveObject. */
  refreshAttachments(): void {
    const before = this.destinationChanges.hasWaiters() ? this.poseFingerprint() : null;
    this.attachments.update();
    if (before !== null && before !== this.poseFingerprint()) this.destinationChanges.changed();
  }

  /** Explicit retries only; permanent absent catalog/assets remain intentionally non-solid. */
  retryFailedAt(position: readonly [number, number, number], radius = 150): void {
    const failed = this.readinessAt(position, radius).failed;
    const models = new Set<number>();
    const renders = new Set<number>();
    for (const id of failed) {
      const entity = this.entities.get(id)!;
      models.add(entity.modelId);
      if (this.renderFailures.has(entity)) renders.add(entity.modelId);
    }
    for (const id of models) this.collisionPromises.delete(id);
    for (const id of renders) this.modelPromises.delete(id);
    for (const id of failed) {
      const entity = this.entities.get(id)!;
      if (this.renderFailures.delete(entity)) {
        this.renderLoads.delete(entity);
      }
      this.failures.delete(entity);
      entity.collision.retry();
      this.loadEntity(id, entity);
    }
    if (failed.length > 0) this.destinationChanges.changed();
  }

  /** RPC 84 targets a material table index, not a mesh or geometry group number. */
  setMaterial(objectId: number, index: number, data: ServerObjectMaterialData): void {
    this.entities.get(objectId)?.setMaterial(index, data);
  }

  /** RPC 45 SetObjectPosition relayed — teleport, cancelling any move. */
  setPosition(objectId: number, position: GtaVector3): void {
    this.entities.get(objectId)?.setPosition(position);
    this.attachments.updateFor([objectId]);
    this.destinationChanges.changed();
  }

  /** RPC 46 SetObjectRotation relayed (GTA Euler degrees). */
  setRotation(objectId: number, rotation: GtaVector3): void {
    this.entities.get(objectId)?.setRotation(rotation);
    this.attachments.updateFor([objectId]);
    this.destinationChanges.changed();
  }

  snapshot(): readonly {
    attachment: ObjectAttachmentSnapshot;
    collision: ObjectCollisionSnapshot;
    id: number;
    materials: ReturnType<ServerObjectEntity['materials']['snapshot']>;
    modelId: number;
    position: { x: number; y: number; z: number };
  }[] {
    return [...this.entities].map(([id, entity]) => ({
      attachment: this.attachments.snapshotOf(id),
      collision: entity.collision.snapshot(),
      id,
      materials: entity.materials.snapshot(),
      modelId: entity.modelId,
      position: { x: entity.wrapper.position.x, y: entity.wrapper.position.y, z: entity.wrapper.position.z },
    }));
  }

  /** RPC 122 StopObject relayed — freezes the move where it stands. */
  stop(objectId: number): void {
    this.entities.get(objectId)?.stopMove();
    this.destinationChanges.changed();
  }

  update(): void {
    const before = this.destinationChanges.hasWaiters() ? this.poseFingerprint() : null;
    const nowMs = this.now();
    for (const entity of this.entities.values()) {
      entity.update(nowMs);
    }
    this.attachments.update();
    if (before !== null && before !== this.poseFingerprint()) this.destinationChanges.changed();
  }

  private loadEntity(objectId: number, entity: ServerObjectEntity): void {
    const render = this.deps.loadObjectModel;
    if (render === null) return;
    let modelPromise = this.renderLoads.get(entity);
    if (!modelPromise) {
      modelPromise = this.loadModel(render, entity.modelId)
        .then((model) => {
          if (this.entities.get(objectId) === entity) entity.attach(model);

          return model;
        })
        .catch((error: unknown) => {
          if (this.entities.get(objectId) === entity) this.renderFailures.add(entity);
          throw error;
        });
      this.renderLoads.set(entity, modelPromise);
    }
    const loader = this.deps.loadObjectCollision;
    let collision = this.collisionPromises.get(entity.modelId);
    if (collision === undefined && loader && this.deps.objectPhysics) {
      collision = Promise.resolve().then(() => loader(entity.modelId));
      this.collisionPromises.set(entity.modelId, collision);
    }
    if (collision !== undefined) {
      // Known authored extents can reach the destination while its render/TXD is still pending.
      void collision
        .then((model) => {
          if (this.entities.get(objectId) !== entity) return;
          this.collisionBounds.set(entity.modelId, boundsOf(model));
          this.destinationChanges.changed();
        })
        .catch(() => undefined);
    }
    // A failed render remains a visual placeholder, never an invisible solid object.
    void Promise.all([modelPromise, collision])
      .then(([, model]) => {
        if (this.entities.get(objectId) !== entity) return;
        if (model !== undefined) {
          entity.attachCollision(model);
        }
        this.destinationChanges.changed();
      })
      .catch((error: unknown) => {
        if (this.entities.get(objectId) !== entity) return;
        if (error instanceof ObjectModelUnavailableError) entity.collision.missing();
        else {
          this.failures.set(entity, error);
          entity.collision.failed();
        }
        this.destinationChanges.changed();
      });
  }

  /** Cached per-model load; further objects reuse the cached model via clone. */
  private loadModel(loader: (modelId: number) => Promise<Object3D>, modelId: number): Promise<Object3D> {
    let promise = this.modelPromises.get(modelId);
    if (promise === undefined) {
      try {
        promise = loader(modelId);
      } catch (error) {
        promise = Promise.reject(
          error instanceof Error ? error : Object.assign(new Error('Object model load failed'), { cause: error }),
        );
      }
      this.modelPromises.set(modelId, promise);
    }

    return promise.then((model) => model.clone());
  }

  private poseFingerprint(): string {
    return [...this.entities]
      .map(
        ([id, { collision, wrapper }]) =>
          `${id}:${wrapper.visible}:${wrapper.position.toArray().join(',')}:${wrapper.quaternion.toArray().join(',')}:${collision.snapshot().status}`,
      )
      .join('|');
  }
}

function boundsOf(model: ModelColliders | null): Box3 {
  const bounds = new Box3();
  if (!model) return bounds;
  const point = new ThreeVector3();
  for (let i = 0; i < model.shape.vertices.length; i += 3)
    bounds.expandByPoint(point.fromArray(model.shape.vertices, i));
  for (const box of model.shape.boxes) {
    bounds.expandByPoint(point.fromArray(box.min));
    bounds.expandByPoint(point.fromArray(box.max));
  }
  for (const sphere of model.shape.spheres) {
    point.fromArray(sphere.center);
    bounds.expandByPoint(point.clone().addScalar(sphere.radius));
    bounds.expandByPoint(point.clone().addScalar(-sphere.radius));
  }

  return bounds;
}
