import type { Object3D } from 'three';

import type { ModelColliders } from '../interfaces/collider.interface';
import type { PhysicsWorld } from '../physics/physics-world';

export type ObjectCollisionPhysics = Partial<Pick<PhysicsWorld, 'setCameraCollision'>> &
  Pick<PhysicsWorld, 'createKinematicObjectCollider' | 'removeBodies' | 'setObjectColliderPose'>;
export type ObjectCollisionSnapshot = Readonly<{
  bodies: number;
  boxes: number;
  spheres: number;
  status: 'disabled' | 'empty' | 'failed' | 'missing' | 'pending' | 'ready';
  triangles: number;
}>;

/** Owns only this object's physical body; temporarily hidden attachments retain authored COL. */
export class ObjectCollision {
  private active: boolean;
  private body: null | number = null;
  private disposed = false;
  private model: ModelColliders | null | undefined;
  private state: ObjectCollisionSnapshot;

  constructor(
    private readonly object: Object3D,
    private readonly physics: ObjectCollisionPhysics | undefined,
    private readonly capable: boolean,
    private readonly cameraCollision = true,
  ) {
    this.active = capable && physics !== undefined;
    this.state = { bodies: 0, boxes: 0, spheres: 0, status: 'pending', triangles: 0 };
  }

  attach(model: ModelColliders | null): void {
    if (this.disposed || !this.capable) return;
    this.model = model;
    this.state = {
      bodies: 0,
      boxes: model?.shape.boxes.length ?? 0,
      spheres: model?.shape.spheres.length ?? 0,
      status: model === null ? 'missing' : 'ready',
      triangles: (model?.shape.indices.length ?? 0) / 3,
    };
    this.createBody();
  }

  dispose(): void {
    this.removeBody();
    this.disposed = true;
    this.model = undefined;
    this.active = false;
  }

  failed(): void {
    if (this.body === null) this.state = { ...this.state, status: 'failed' };
  }

  missing(): void {
    if (this.state.status === 'pending') this.state = { ...this.state, status: 'missing' };
  }

  retry(): void {
    if (this.state.status === 'failed') this.state = { ...this.state, status: 'pending' };
  }

  setEnabled(enabled: boolean): void {
    const active = enabled && this.capable && this.physics !== undefined && !this.disposed;
    if (active === this.active) return;
    this.active = active;
    if (active) this.createBody();
    else this.removeBody();
  }

  snapshot(): ObjectCollisionSnapshot {
    return { ...this.state, bodies: this.body === null ? 0 : 1, status: this.active ? this.state.status : 'disabled' };
  }

  sync(teleport: boolean): void {
    if (this.body !== null) this.physics?.setObjectColliderPose(this.body, this.position(), this.rotation(), teleport);
  }

  private createBody(): void {
    if (!this.active || !this.model || this.body !== null || !this.physics) return;
    this.body = this.physics.createKinematicObjectCollider(this.model.shape, this.position(), this.rotation());
    if (this.body !== null) this.physics.setCameraCollision?.(this.body, this.cameraCollision);
    this.state = { ...this.state, status: this.body === null ? 'empty' : 'ready' };
  }

  private position(): [number, number, number] {
    const p = this.object.position;

    return [p.x, p.y, p.z];
  }

  private removeBody(): void {
    if (this.body !== null) this.physics?.removeBodies([this.body]);
    this.body = null;
  }

  private rotation(): [number, number, number, number] {
    const q = this.object.quaternion;

    return [q.x, q.y, q.z, q.w];
  }
}
