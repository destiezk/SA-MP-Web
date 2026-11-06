import { Group, type Object3D } from 'three';

import { PARACHUTE_MODEL_ID, parachuteLink, type ParachuteSnapshot } from '../character/parachute';

/** Diagnostics row for browser verification (the held-weapon snapshot precedent). */
export interface ParachuteCanopySnapshot {
  error: null | string;
  loadState: 'loading' | 'missing' | 'no-host' | 'ready';
  modelId: null | number;
  openProgress: number;
  parentIsPedWrapper: boolean;
  visible: boolean;
}

/**
 * The open parachute canopy (model 3131 `PARACHUTE`, dll canopy create 0x100A7D90: opcode 0x0107 model
 * 0xC3B, 0x069B attach to the actor with offset (0,0,0) rotation (0,0,0), 0x0750 hidden, then visible)
 * as a visual-only layer over one ped. The wrapper-child identity binding IS the native attach: offset
 * zero, rotation zero, at the ped root — no invented offsets. The scale ramp replays the script's 500 ms
 * `08D2 scale_model` (PLCHUTE_3184) from the planner's openProgress. Model bytes come from the shared
 * object-model loader (borrowed, like every RPC 113 attachment) through {@link parachuteLink.host};
 * until a host registers, the layer stays hidden and reports `no-host` — never a guessed model.
 */
export class ParachuteCanopyPresentation {
  readonly object = new Group();
  private disposed = false;
  private error: null | string = null;
  private loading = false;
  private modelAdded = false;
  private sequenceSeen = -1;
  private shown = false;

  constructor() {
    this.object.name = 'ParachuteCanopy';
    this.object.visible = false;
    this.object.matrixAutoUpdate = true; // a plain wrapper child: identity local + scale only
  }

  dispose(): void {
    this.disposed = true;
    this.object.removeFromParent();
    this.object.clear();
    this.modelAdded = false;
    this.shown = false;
  }

  snapshot(character: null | Object3D): ParachuteCanopySnapshot {
    return {
      error: this.error,
      loadState: this.loadState(),
      modelId: this.modelAdded ? PARACHUTE_MODEL_ID : null,
      openProgress: this.object.scale.x,
      parentIsPedWrapper: character !== null && this.object.parent === character,
      visible: this.object.visible,
    };
  }

  update(snapshot: null | ParachuteSnapshot, character: null | Object3D): void {
    if (this.disposed) return;
    if (character === null || !snapshot?.deployed) {
      this.shown = false;
      this.object.visible = false;

      return;
    }
    if (this.object.parent !== character) {
      character.add(this.object); // identity local: the native attach at the ped root
      this.object.position.set(0, 0, 0);
      this.object.rotation.set(0, 0, 0);
    }
    if (!this.modelAdded && !this.loading) this.load();
    if (snapshot.sequence !== this.sequenceSeen) {
      this.sequenceSeen = snapshot.sequence; // a fresh deploy re-arms the ramp
      this.shown = true;
    }
    const scale = Number.isFinite(snapshot.openProgress) ? Math.max(0.001, snapshot.openProgress) : 0.001;
    this.object.scale.setScalar(scale);
    this.object.visible = this.shown && this.modelAdded;
  }

  private loadState(): ParachuteCanopySnapshot['loadState'] {
    if (this.modelAdded) return 'ready';
    if (this.loading) return 'loading';

    return this.error !== null ? 'missing' : 'no-host';
  }

  private load(): void {
    const host = parachuteLink.host;
    if (!host) return;
    this.loading = true;
    void host
      .load(PARACHUTE_MODEL_ID)
      .then((model) => {
        this.loading = false;
        if (this.disposed || this.modelAdded) return;
        this.modelAdded = true;
        this.object.add(model);
      })
      .catch((error: unknown) => {
        this.loading = false;
        this.error = error instanceof Error ? error.message : String(error);
      });
  }
}
