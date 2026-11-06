import type { Matrix4, Object3D } from 'three';

import type { GtaColour, GtaVector3 } from '../server-world/types';

/** RPC 113, structurally identical to the protocol's SetPlayerAttachedObject payload. */
export interface PlayerAttachedObject {
  AttachmentData: {
    bone: number;
    colour1: GtaColour;
    colour2: GtaColour;
    model: number;
    offset: GtaVector3;
    rotation: GtaVector3;
    scale: GtaVector3;
  };
  Create: boolean;
  Index: number;
  PlayerID: number;
}

export interface PlayerAttachmentsDeps {
  /** Fresh object clone from the existing model loader; its geometry/textures remain borrowed. */
  loadModel(modelId: number): Promise<Object3D>;
  /** Animated bone matrix in Three scene WORLD, not native GTA-world coordinates. Null hides it. */
  resolveBoneWorldMatrix(playerId: number, boneId: number): Matrix4 | null;
  /** Parent for attachment wrappers, usually game.getEntityRoot(). */
  root: Object3D;
}

export type PlayerAttachmentStatus = 'failed-model' | 'missing-bone' | 'pending-model' | 'ready' | 'unsupported-bone';
