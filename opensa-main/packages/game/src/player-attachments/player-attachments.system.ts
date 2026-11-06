import { Group, Matrix4, Quaternion, Vector3, type Object3D } from 'three';

import type { System } from '../core/system';
import type { PlayerAttachedObject, PlayerAttachmentsDeps, PlayerAttachmentStatus } from './types';

import { SAMP_PED_BONES } from '../adapters/gta-sa-ped-bones';
import { parachuteLink } from '../character/parachute';
import { gtaEulerToQuaternion } from '../server-world/gta-rotation';
import { attachmentColours } from './attachment-colours';

interface Entry {
  data: PlayerAttachedObject;
  disposeColours: () => void;
  local: Matrix4;
  modelLoaded: boolean;
  status: PlayerAttachmentStatus;
  wrapper: Group;
}

/** Visual-only RPC 113 pool, separate from script world objects. Update after ped animation. */
export class PlayerAttachmentsSystem implements System {
  readonly name = 'player-attachments';
  private readonly entries = new Map<string, Entry>();
  private disposed = false;
  private readonly inverseRoot = new Matrix4();
  /** The loader this system lent to the parachute canopy layer (identity-checked on dispose). */
  private readonly lentCanopyHost = { load: (modelId: number): Promise<Object3D> => this.deps.loadModel(modelId) };

  constructor(private readonly deps: PlayerAttachmentsDeps) {
    parachuteLink.host = this.lentCanopyHost;
  }

  set(data: PlayerAttachedObject): void {
    if (this.disposed) return;
    if (!validKey(data.PlayerID, data.Index)) return;
    const key = `${data.PlayerID}:${data.Index}`;
    this.remove(key);
    if (!data.Create || !validTransform(data)) return;
    const copy = structuredClone(data);
    const wrapper = new Group();
    wrapper.name = `PlayerAttachment:${copy.PlayerID}:${copy.Index}`;
    wrapper.matrixAutoUpdate = false;
    wrapper.visible = false;
    const entry: Entry = {
      data: copy,
      disposeColours: (): void => undefined,
      local: new Matrix4().compose(
        new Vector3(copy.AttachmentData.offset.x, copy.AttachmentData.offset.y, copy.AttachmentData.offset.z),
        gtaEulerToQuaternion(copy.AttachmentData.rotation, new Quaternion()),
        new Vector3(copy.AttachmentData.scale.x, copy.AttachmentData.scale.y, copy.AttachmentData.scale.z),
      ),
      modelLoaded: false,
      status: SAMP_PED_BONES.has(copy.AttachmentData.bone) ? 'pending-model' : 'unsupported-bone',
      wrapper,
    };
    this.entries.set(key, entry);
    this.deps.root.add(wrapper);
    if (entry.status === 'unsupported-bone') return;
    void Promise.resolve()
      .then(() => (this.entries.get(key) === entry ? this.deps.loadModel(copy.AttachmentData.model) : null))
      .then((model) => {
        if (!model || this.entries.get(key) !== entry) return;
        entry.disposeColours = attachmentColours(model, [copy.AttachmentData.colour1, copy.AttachmentData.colour2]);
        wrapper.add(model);
        entry.modelLoaded = true;
        entry.status = 'missing-bone';
      })
      .catch(() => {
        if (this.entries.get(key) === entry) entry.status = 'failed-model';
      });
  }

  update(): void {
    if (this.disposed) return;
    this.deps.root.updateWorldMatrix(true, false);
    if (
      !this.deps.root.matrixWorld.elements.every(Number.isFinite) ||
      Math.abs(this.deps.root.matrixWorld.determinant()) < 1e-12
    ) {
      for (const entry of this.entries.values()) {
        entry.wrapper.visible = false;
        if (entry.modelLoaded) entry.status = 'missing-bone';
      }

      return;
    }
    this.inverseRoot.copy(this.deps.root.matrixWorld).invert();
    for (const entry of this.entries.values()) {
      if (!entry.modelLoaded) continue;
      const bone = this.deps.resolveBoneWorldMatrix(entry.data.PlayerID, entry.data.AttachmentData.bone);
      if (!bone || !bone.elements.every(Number.isFinite)) {
        entry.wrapper.visible = false;
        entry.status = 'missing-bone';
        continue;
      }
      entry.wrapper.matrix.multiplyMatrices(this.inverseRoot, bone).multiply(entry.local);
      if (!entry.wrapper.matrix.elements.every(Number.isFinite)) {
        entry.wrapper.visible = false;
        entry.status = 'missing-bone';
        continue;
      }
      entry.wrapper.matrixWorldNeedsUpdate = true;
      entry.wrapper.visible = true;
      entry.status = 'ready';
    }
  }

  removePlayer(playerId: number): void {
    for (const [key, entry] of this.entries) if (entry.data.PlayerID === playerId) this.remove(key);
  }

  clear(): void {
    for (const key of this.entries.keys()) this.remove(key);
  }

  dispose(): void {
    this.disposed = true;
    if (parachuteLink.host === this.lentCanopyHost) parachuteLink.host = null;
    this.clear();
  }

  snapshot(): readonly {
    boneId: number;
    colour1: PlayerAttachedObject['AttachmentData']['colour1'];
    colour2: PlayerAttachedObject['AttachmentData']['colour2'];
    index: number;
    matrix: number[];
    modelId: number;
    playerId: number;
    status: PlayerAttachmentStatus;
    visible: boolean;
  }[] {
    return [...this.entries.values()].map((entry) => ({
      boneId: entry.data.AttachmentData.bone,
      colour1: entry.data.AttachmentData.colour1,
      colour2: entry.data.AttachmentData.colour2,
      index: entry.data.Index,
      matrix: entry.wrapper.matrix.toArray(),
      modelId: entry.data.AttachmentData.model,
      playerId: entry.data.PlayerID,
      status: entry.status,
      visible: entry.wrapper.visible,
    }));
  }

  private remove(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    entry.disposeColours();
    entry.wrapper.removeFromParent();
    entry.wrapper.clear();
  }
}

function validKey(playerId: number, index: number): boolean {
  return (
    Number.isInteger(playerId) &&
    playerId >= 0 &&
    playerId < 65535 &&
    Number.isInteger(index) &&
    index >= 0 &&
    index < 10
  );
}

function validTransform(data: PlayerAttachedObject): boolean {
  const { bone, model, offset, rotation, scale } = data.AttachmentData;

  return (
    Number.isInteger(model) &&
    model >= 0 &&
    Number.isInteger(bone) &&
    [offset, rotation, scale].every((vector) => [vector.x, vector.y, vector.z].every(Number.isFinite))
  );
}
