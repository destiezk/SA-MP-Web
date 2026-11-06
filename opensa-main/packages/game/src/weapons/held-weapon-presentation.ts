import { Group, Matrix4, type Object3D, Vector3 } from 'three';

import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { WeaponInfo } from './weapon-info';

import { resolvePedBoneWorldMatrix } from '../adapters/gta-sa-ped-bones';
import { HELD_FIREARMS, HELD_SPINE_WEAPON_ID, HELD_WEAPON_MODELS, type HeldWeaponEntry } from './held-weapon-models';

/** Bone (SA-MP attach id + HAnim tag) and local binding that carry one instance (RenderWeaponPedsForPC 0x732F30). */
export interface HeldWeaponAttachment {
  readonly binding: Matrix4;
  readonly boneTag: number;
  readonly sampBone: number;
}
export interface HeldWeaponInput {
  readonly ped: null | Object3D;
  readonly profile: null | WeaponInfo;
  readonly visible: boolean;
  readonly weaponId: number;
}
/** Ownership is explicit: this handle owns its GPU resources, never the ped or VFS bytes. */
export interface HeldWeaponModel {
  readonly dispose: () => void;
  readonly object: Object3D;
}
export type HeldWeaponModelLoader = (modelId: number) => Promise<HeldWeaponModel>;
export interface HeldWeaponSnapshot {
  dual: boolean;
  error: null | string;
  instances: {
    bindingMatrix: number[];
    boneTag: number;
    hand: 'left' | 'right';
    handMatrixWorld: null | number[];
    matrixWorld: number[];
    uuid: string;
    visible: boolean;
  }[];
  modelId: null | number;
  status: 'disposed' | 'hidden' | 'loading' | 'missing' | 'ready';
  weaponId: number;
}
type Hand = 'left' | 'right';
interface Instance {
  attachment: HeldWeaponAttachment;
  group: Group;
  hand: Hand;
  model: HeldWeaponModel;
}

/** Per-ped presentation; call after native animation and IK. No inferred hand names/offsets. */
export class HeldWeaponPresentation {
  readonly rootGroup = new Group();
  private disposed = false;
  private dual = false;
  private error: null | string = null;
  private generation = 0;
  private readonly handMatrix = new Matrix4();
  private readonly instances: Instance[] = [];
  private readonly inverseParent = new Matrix4();
  private modelId: null | number = null;
  private ped: null | Object3D = null;
  private status: 'disposed' | 'hidden' | 'loading' | 'missing' | 'ready' = 'hidden';
  private weaponId = 0;

  constructor(
    parent: Object3D,
    private readonly loader: HeldWeaponModelLoader,
  ) {
    this.rootGroup.name = 'HeldWeapons';
    parent.add(this.rootGroup);
  }

  dispose(): void {
    if (this.disposed) return;
    this.release();
    this.disposed = true;
    this.ped = null;
    this.status = 'disposed';
    this.rootGroup.removeFromParent();
  }

  /** Actual authored gunflash frame; missing/unloaded models never acquire a guessed muzzle. */
  muzzlePosition(): null | Vec3 {
    if (this.status !== 'ready') return null;
    const instance = this.instances.find(({ hand }) => hand === 'right');
    if (!instance?.group.visible) return null;
    const muzzle = instance.model.object.getObjectByName('gunflash');
    if (!muzzle) return null;
    const position = muzzle.getWorldPosition(new Vector3());
    const result: Vec3 = [position.x, -position.z, position.y];

    return result.every(Number.isFinite) ? result : null;
  }

  /** Reuse the native model loader's documented model-root forward axis, never a guessed flash-frame axis. */
  muzzlePose(): null | { direction: Vec3; origin: Vec3 } {
    const origin = this.muzzlePosition();
    const instance = this.instances.find(({ hand }) => hand === 'right');
    if (!origin || !instance) return null;
    const metadata = instance.model.object.userData.nativeWeapon as
      | undefined
      | { forwardAxis?: unknown; modelId?: unknown };
    const axis = metadata?.forwardAxis;
    if (metadata?.modelId !== this.modelId || !Array.isArray(axis) || axis.length !== 3) return null;
    const [x, y, z] = axis as [unknown, unknown, unknown];
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      typeof z !== 'number' ||
      ![x, y, z].every(Number.isFinite) ||
      Math.hypot(x, y, z) === 0
    )
      return null;
    instance.model.object.updateWorldMatrix(true, false);
    const forward = new Vector3(x, y, z).transformDirection(instance.model.object.matrixWorld);
    const direction: Vec3 = [forward.x, -forward.z, forward.y];

    return direction.every(Number.isFinite) && Math.hypot(...direction) > 0 ? { direction, origin } : null;
  }

  snapshot(): HeldWeaponSnapshot {
    this.rootGroup.updateWorldMatrix(true, true);

    return {
      dual: this.dual,
      error: this.error,
      instances: this.instances.map(({ attachment, group, hand }) => {
        const bone = resolvePedBoneWorldMatrix(this.ped, attachment.sampBone);

        return {
          bindingMatrix: attachment.binding.toArray(),
          boneTag: attachment.boneTag,
          hand,
          handMatrixWorld: bone?.toArray() ?? null,
          matrixWorld: group.matrixWorld.toArray(),
          uuid: group.uuid,
          visible: group.visible,
        };
      }),
      modelId: this.modelId,
      status: this.status,
      weaponId: this.weaponId,
    };
  }

  update(input: HeldWeaponInput): void {
    if (this.disposed) return;
    const entry = HELD_WEAPON_MODELS.get(input.weaponId);
    const eligible = input.visible && input.ped && entry && profileAllows(entry, input.weaponId, input.profile);
    const ped = eligible ? input.ped : null;
    const weaponId = eligible ? input.weaponId : 0;
    const modelId = eligible ? entry.modelId : null;
    const dual = Boolean(eligible && input.profile && (input.profile.flags & 0x0800) !== 0);
    if (ped !== this.ped || weaponId !== this.weaponId || dual !== this.dual) {
      this.release();
      this.ped = ped;
      this.weaponId = weaponId;
      this.modelId = modelId;
      this.dual = dual;
      if (ped && modelId !== null) this.load(modelId, this.generation, dual, weaponId);
    }
    this.bind();
  }

  private bind(): void {
    this.rootGroup.updateWorldMatrix(true, false);
    const parentMatrix = this.rootGroup.matrixWorld;
    const validParent = parentMatrix.elements.every(Number.isFinite) && Math.abs(parentMatrix.determinant()) > 1e-12;
    if (validParent) this.inverseParent.copy(parentMatrix).invert();
    for (const { attachment, group } of this.instances) {
      const bone = resolvePedBoneWorldMatrix(this.ped, attachment.sampBone, this.handMatrix);
      group.visible = Boolean(validParent && bone);
      if (validParent && bone) {
        group.matrix.copy(this.inverseParent).multiply(bone).multiply(attachment.binding);
        group.matrixWorldNeedsUpdate = true;
      }
    }
  }

  private load(modelId: number, generation: number, dual: boolean, weaponId: number): void {
    this.status = 'loading';
    for (const hand of (dual ? ['right', 'left'] : ['right']) as Hand[]) {
      void Promise.resolve()
        .then(() => this.loader(modelId))
        .then((model) => {
          if (this.disposed || generation !== this.generation || this.status === 'missing') {
            model.dispose();

            return;
          }
          const attachment = heldWeaponAttachment(weaponId, hand);
          const group = new Group();
          group.name = `HeldWeapon:${hand}`;
          group.userData.heldWeapon = { boneTag: attachment.boneTag, hand, modelId };
          group.matrixAutoUpdate = false;
          group.add(model.object);
          this.rootGroup.add(group);
          this.instances.push({ attachment, group, hand, model });
          this.status = this.instances.length === (dual ? 2 : 1) ? 'ready' : 'loading';
          this.bind();
        })
        .catch((error: unknown) => {
          if (this.disposed || generation !== this.generation) return;
          for (const { group, model } of this.instances) {
            group.removeFromParent();
            model.dispose();
          }
          this.instances.length = 0;
          this.status = 'missing';
          this.error = error instanceof Error ? error.message : String(error);
        });
    }
  }

  private release(): void {
    this.generation++;
    for (const { group, model } of this.instances) {
      group.removeFromParent();
      model.dispose();
    }
    this.instances.length = 0;
    this.status = 'hidden';
    this.error = null;
  }
}

/** Column-vector form of the two PRECONCAT calls: bone * translation(0.1,-0.15,0) * rotationY(+90 deg). The positive
 * angle is the usual right-handed rotation (axis-angle helper 0x7F1D00, held-parachute README section 2). */
export function heldParachuteBinding(): Matrix4 {
  return new Matrix4().makeTranslation(0.1, -0.15, 0).multiply(new Matrix4().makeRotationY(Math.PI / 2));
}

/** Bone and binding of a held instance. The parachute pack (type 46) hangs on SPINE1 (HAnim 3, SA-MP bone 1) with
 * RwMatrixTranslate(0.1,-0.15,0) then RwMatrixRotate(Y,+90), both PRECONCAT (0x733053-0x733065); every other weapon
 * uses {@link heldWeaponBinding}. `hand` is the instance slot: the pack is the primary ('right') instance. */
export function heldWeaponAttachment(weaponId: number, hand: Hand): HeldWeaponAttachment {
  if (weaponId === HELD_SPINE_WEAPON_ID) return { binding: heldParachuteBinding(), boneTag: 3, sampBone: 1 };

  return { binding: heldWeaponBinding(hand), boneTag: hand === 'right' ? 24 : 34, sampBone: hand === 'right' ? 6 : 5 };
}

/** VisibilityPlugins::RenderWeaponPedsForPC (0x732F30): right = R_HAND,
 * left = L_HAND, then local X180 and translation(.04,-.05,0), both PRECONCAT.
 * Three uses column vectors, hence hand * rotation * translation. */
export function heldWeaponBinding(hand: Hand): Matrix4 {
  return hand === 'right'
    ? new Matrix4()
    : new Matrix4().makeRotationX(Math.PI).multiply(new Matrix4().makeTranslation(0.04, -0.05, 0));
}

/** Firearms must carry their own weapon.dat profile. A non-firearm is chosen by weapon type alone (native
 * AddWeaponModel takes the type's modelId1); a profile, when supplied, must still agree with it. */
function profileAllows(entry: HeldWeaponEntry, weaponId: number, profile: HeldWeaponInput['profile']): boolean {
  if (profile === null) return !HELD_FIREARMS.has(weaponId);

  return profile.modelId === entry.modelId && profile.name === entry.weaponName;
}
