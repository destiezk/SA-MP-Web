import { BoxGeometry, Group, Mesh, MeshBasicMaterial, type Object3D, Vector3 } from 'three';

import type { ModelColliders } from '../interfaces/collider.interface';
import type { ObjectAttachmentResolution } from './object-attachments';
import type { GtaVector3 } from './types';
import type { ServerObjectMaterialData } from './types';

import { gtaEulerToQuaternion } from './gta-rotation';
import { ObjectCollision, type ObjectCollisionPhysics } from './object-collision';
import { ObjectMaterials, type ObjectMaterialTextureLoader, type ObjectTextTextureFactory } from './object-materials';

/** One in-flight MoveObject animation (position + rotation lerped over the same span). */
interface ObjectMove {
  durationMs: number;
  from: Vector3;
  fromRot: GtaVector3;
  startMs: number;
  to: Vector3;
  toRot: GtaVector3;
}

/**
 * One server object in the world: a three.js wrapper in native GTA Z-up space
 * (a child of the engine's `entityRoot`), placed at the protocol position with
 * the protocol GTA-Euler rotation. `move` animates position and rotation
 * linearly to the target over `distance / speed` seconds — SA-MP
 * MoveObject semantics — arriving exactly at `TargetPos`/`TargetRot`.
 *
 * Until a real model loads (the system's `loadObjectModel` seam) the object
 * renders as a sized primitive box; `attach` swaps it out.
 */
export class ServerObjectEntity {
  readonly collision: ObjectCollision;
  readonly materials: ObjectMaterials;

  readonly wrapper = new Group();
  private currentRot: GtaVector3 = { x: 0, y: 0, z: 0 };
  private readonly fallbackMaterial = new MeshBasicMaterial({ color: 0x8a8f98 });
  private move: null | ObjectMove = null;
  private readonly placeholder: Mesh<BoxGeometry, MeshBasicMaterial>;
  private placeholderDisposed = false;

  constructor(
    objectId: number,
    fallbackSize: number,
    loadTexture?: ObjectMaterialTextureLoader,
    textTexture?: ObjectTextTextureFactory,
    readonly modelId = 0,
    physics?: ObjectCollisionPhysics,
    collisionEnabled = false,
    cameraCollision = true,
  ) {
    this.materials = new ObjectMaterials(loadTexture, textTexture);
    this.collision = new ObjectCollision(this.wrapper, physics, collisionEnabled, cameraCollision);
    this.wrapper.name = `ServerObject:${objectId}`;
    this.placeholder = new Mesh(new BoxGeometry(1, 1, 1), this.fallbackMaterial);
    this.placeholder.name = 'ServerObjectFallback';
    this.placeholder.scale.setScalar(fallbackSize);
    this.wrapper.add(this.placeholder);
    this.materials.attach(this.placeholder);
  }

  applyAttachment(resolution: ObjectAttachmentResolution): void {
    this.wrapper.visible = resolution.worldMatrix !== null;
    if (resolution.attached && resolution.worldMatrix) {
      resolution.worldMatrix.decompose(this.wrapper.position, this.wrapper.quaternion, this.wrapper.scale);
    }
    this.collision.setEnabled(resolution.collisionAllowed);
    if (resolution.attached) this.collision.sync(resolution.teleport);
  }

  /** Swap the fallback box for the loaded model (no-op once already swapped). */
  attach(model: Object3D): void {
    if (this.placeholder.parent !== null) {
      this.wrapper.remove(this.placeholder);
      this.disposePlaceholder();
    }
    this.materials.attach(model);
    this.wrapper.add(model);
  }

  attachCollision(model: ModelColliders | null): void {
    this.collision.attach(model);
  }

  dispose(): void {
    this.collision.dispose();
    this.wrapper.removeFromParent();
    this.materials.dispose();
    this.disposePlaceholder();
  }

  setMaterial(index: number, data: ServerObjectMaterialData): void {
    this.materials.set(index, data);
  }

  /** Teleport (SA-MP SetObjectPosition): cancels any running move. */
  setPosition(position: GtaVector3): void {
    this.move = null;
    this.wrapper.position.set(position.x, position.y, position.z);
    this.collision.sync(true);
  }

  /**
   * Set the rotation outright (SA-MP SetObjectRotation). While a move is
   * running its next update resumes from the move's own snapshot, so the two
   * RPCs don't combine (the server does not send them together).
   */
  setRotation(rotation: GtaVector3): void {
    this.currentRot = { x: rotation.x, y: rotation.y, z: rotation.z };
    gtaEulerToQuaternion(this.currentRot, this.wrapper.quaternion);
    this.collision.sync(true);
  }

  /**
   * Begin moving to the target (SA-MP MoveObject): position and rotation both
   * lerp linearly over `distance / speed` seconds. `speed` is the wire value, GTA
   * units per second; `speed <= 0` snaps immediately. A second move while
   * one is running restarts from the currently rendered pose.
   */
  startMove(target: GtaVector3, targetRot: GtaVector3, speed: number, nowMs: number): void {
    const to = new Vector3(target.x, target.y, target.z);
    if (speed <= 0) {
      this.setPosition(target);
      this.setRotation(targetRot);

      return;
    }
    this.move = {
      durationMs: (this.wrapper.position.distanceTo(to) / speed) * 1000,
      from: this.wrapper.position.clone(),
      fromRot: { ...this.currentRot },
      startMs: nowMs,
      to,
      toRot: { x: targetRot.x, y: targetRot.y, z: targetRot.z },
    };
  }

  /** Freeze any running move where it stands (SA-MP StopObject). */
  stopMove(): void {
    this.move = null;
    this.collision.sync(true);
  }

  /** Advance the move animation to `nowMs` (clamped to [0, duration]). */
  update(nowMs: number): void {
    const move = this.move;
    if (move === null) {
      return;
    }
    const t = move.durationMs <= 0 ? 1 : Math.min(1, Math.max(0, (nowMs - move.startMs) / move.durationMs));
    this.wrapper.position.lerpVectors(move.from, move.to, t);
    this.currentRot = {
      x: lerp(move.fromRot.x, move.toRot.x, t),
      y: lerp(move.fromRot.y, move.toRot.y, t),
      z: lerp(move.fromRot.z, move.toRot.z, t),
    };
    gtaEulerToQuaternion(this.currentRot, this.wrapper.quaternion);
    this.collision.sync(false);
    if (t >= 1) {
      this.move = null; // arrived
    }
  }

  private disposePlaceholder(): void {
    if (this.placeholderDisposed) return;
    this.placeholderDisposed = true;
    this.placeholder.geometry.dispose();
    // ObjectMaterials may currently override mesh.material; the base material is separately owned.
    this.fallbackMaterial.dispose();
  }
}

function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}
