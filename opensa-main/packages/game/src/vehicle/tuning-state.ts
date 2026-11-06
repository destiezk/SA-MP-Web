import {
  isComponentValidForModel,
  linkedComponentOf,
  placementKeyOf,
  tuningComponentOf,
  type TuningPlacement,
} from './tuning-catalog';

export type TuningAddResult =
  | { added: readonly number[]; ok: true; replaced: readonly number[] }
  | { ok: false; reason: TuningRejection };

export type TuningRejection = 'no-placement' | 'not-valid-for-model' | 'unknown-component';

/** What a renderer needs: installed component ids (install order) and the paintjob index (null = none). */
export interface TuningSnapshot {
  readonly components: readonly number[];
  readonly paintjob: null | number;
}

/** The paintjobs a model can carry at most (`CVehicleModelInfo::m_anRemapTxds` has four slots). */
const MAX_PAINTJOBS = 4;

/**
 * Tuning state of one server vehicle: which components are installed and which paintjob is applied.
 * A component occupies its native placement (an upgrade frame, a replaced node, wheels, ...); installing one
 * evicts whatever held that placement, and the carmods.dat `link` partner (left/right pairs) is installed and
 * removed together with it. Components the model cannot carry are rejected, never stored.
 */
export class VehicleTuningState {
  /** Bumps on every change; a renderer re-applies when it differs from the revision it last drew. */
  get revision(): number {
    return this.rev;
  }
  private readonly installed = new Map<string, number>();
  private paintjob: null | number = null;

  private rev = 0;

  constructor(
    readonly modelName: string,
    private readonly validate = true,
  ) {}

  /** Install a component (and its linked partner). */
  add(id: number): TuningAddResult {
    const component = tuningComponentOf(id);
    if (component === null) {
      return { ok: false, reason: 'unknown-component' };
    }
    if (component.placement === null) {
      return { ok: false, reason: 'no-placement' };
    }
    if (this.validate && !isComponentValidForModel(this.modelName, id)) {
      return { ok: false, reason: 'not-valid-for-model' };
    }
    const partner = linkedComponentOf(id);
    const group = partner === null ? [id] : [id, partner];
    const added: number[] = [];
    const replaced: number[] = [];
    for (const member of group) {
      const placement = tuningComponentOf(member)?.placement;
      if (placement === null || placement === undefined) {
        continue;
      }
      const key = placementKeyOf(placement);
      const holder = this.installed.get(key);
      if (holder === member) {
        // Re-adding moves it last (install order) without a duplicate.
        this.installed.delete(key);
      } else if (holder !== undefined) {
        replaced.push(...this.evictGroup(holder));
      }
      this.installed.set(key, member);
      added.push(member);
    }
    this.rev++;

    return { added, ok: true, replaced };
  }

  /** The currently installed components (install order, oldest first). */
  componentIds(): number[] {
    return [...this.installed.values()];
  }

  /** Whether this component is installed right now. */
  has(id: number): boolean {
    return [...this.installed.values()].includes(id);
  }

  /** RPC 57 RemoveVehicleComponent: the ids that were actually removed (the component and its linked partner). */
  remove(id: number): number[] {
    if (!this.has(id)) {
      return [];
    }
    const removed = this.evictGroup(id);
    this.rev++;

    return removed;
  }

  /**
   * Replace everything from a stream-in pool row: the wire `Mods` snapshot (slot order), then `ModsAdded`
   * (arrival order), and the stream-in encoded paintjob. Invalid entries are dropped like a live add.
   */
  seed(mods: readonly number[], added: readonly number[], streamPaintjob: number): void {
    this.installed.clear();
    for (const id of [...mods, ...added]) {
      if (id !== 0) this.add(id);
    }
    this.setPaintjob(streamPaintjob);
    this.rev++;
  }

  /**
   * The stream-in `Paintjob` encoding (`StreamInVehicle.Paintjob`): 0 = none, n = paintjob index n-1. An index the
   * model has no remap slot for (>= 4) is none, like `CVehicle::SetRemap` finding no TXD.
   */
  setPaintjob(streamValue: number): void {
    const index = Number.isInteger(streamValue) && streamValue >= 1 ? streamValue - 1 : null;
    const next = index !== null && index < MAX_PAINTJOBS ? index : null;
    if (next !== this.paintjob) {
      this.paintjob = next;
      this.rev++;
    }
  }

  /** Install order of the same state — a renderer's input. */
  snapshot(): TuningSnapshot {
    return { components: this.componentIds(), paintjob: this.paintjob };
  }

  /** The component's own slot plus its partner's, removed as a unit. */
  private evictGroup(id: number): number[] {
    const partner = linkedComponentOf(id);
    const removed: number[] = [];
    for (const member of partner === null ? [id] : [id, partner]) {
      const placement: null | TuningPlacement | undefined = tuningComponentOf(member)?.placement;
      if (placement === null || placement === undefined) continue;
      const key = placementKeyOf(placement);
      if (this.installed.get(key) === member) {
        this.installed.delete(key);
        removed.push(member);
      }
    }

    return removed;
  }
}
