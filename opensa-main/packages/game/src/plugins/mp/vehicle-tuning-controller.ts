import type { RemoteVehicle, VehicleEvent } from '@samp-web/client/samp-session.js';
import type { Object3D } from 'three';

import type { TuningSnapshot } from '../../vehicle/tuning-state';
import type { TuningTemplateCache } from '../../vehicle/tuning-template-cache';
import type { TuningVisualDeps } from '../../vehicle/tuning-visual';

import { VehicleTuningState } from '../../vehicle/tuning-state';
import { TuningVisual } from '../../vehicle/tuning-visual';

/** The body a vehicle's tuning layer was last requested for. */
export interface TuningBody {
  colour: null | { colour1: number; colour2: number };
  object: Object3D;
}

/** What the host provides: model loading and palette (everything the pure tuning modules inject). */
export type VehicleTuningDeps = Omit<TuningVisualDeps, 'templates'> & {
  /** vehicles.ide ModelID -> model name; null for a model the world renders with a fallback body (no tuning then). */
  modelNameOf: (modelId: number) => null | string;
  templates: TuningTemplateCache;
};

interface Tracked {
  appliedBody: null | Object3D;
  appliedRevision: number;
  /** Pool row fingerprint last seen: a CHANGED row reseeds the state, an unchanged (possibly lagging) one never reverts a newer event. */
  rowKey: string;
  state: VehicleTuningState;
  visual: TuningVisual;
}

/**
 * Per-server-vehicle tuning for the multiplayer world: the state machine ({@link VehicleTuningState}) seeded
 * from the session pool row and kept current by RPC 96/57 events, and one {@link TuningVisual} per vehicle
 * that redraws the layer on the car body whenever the state or the body changes (a repaint swaps the body).
 * The pool row is authoritative for the seed; events give immediacy and the row catches up.
 */
export class VehicleTuningController {
  private readonly tracked = new Map<number, Tracked>();

  constructor(private readonly deps: VehicleTuningDeps) {}

  /** A visual for a body the world does not own (the local driving twin); shares the template cache. */
  createVisual(): TuningVisual {
    return new TuningVisual(this.deps);
  }

  dispose(): void {
    for (const vehicleId of [...this.tracked.keys()]) this.drop(vehicleId);
  }

  /** Forget a vehicle (stream-out / id reuse): an apply still loading is discarded. */
  drop(vehicleId: number): void {
    this.tracked.get(vehicleId)?.visual.dispose();
    this.tracked.delete(vehicleId);
  }

  /** Model name tuning was validated against for this vehicle (null when untracked). */
  modelNameOf(vehicleId: number): null | string {
    return this.tracked.get(vehicleId)?.state.modelName ?? null;
  }

  /** RPC 96 add / paintjob and RPC 57 remove applied to the state at once (the row catches up). */
  onEvent(event: VehicleEvent): void {
    if (event.type !== 'component' && event.type !== 'paintjob' && event.type !== 'removeComponent') return;
    const tracked = this.tracked.get(event.data.VehicleID);
    if (tracked === undefined) return;
    if (event.type === 'component') tracked.state.add(event.data.Component);
    else if (event.type === 'paintjob') tracked.state.setPaintjob(event.data.Paintjob);
    else tracked.state.remove(event.data.Component);
  }

  /** The tuning state the host should draw on a body of its own for this vehicle; null when untracked. */
  snapshotOf(vehicleId: number): null | TuningSnapshot {
    return this.tracked.get(vehicleId)?.state.snapshot() ?? null;
  }

  /**
   * Once per tick per streamed vehicle: follow the pool row, then (re)draw when the state or the body changed.
   * `body` is null until the car model is attached.
   */
  sync(vehicleId: number, remote: RemoteVehicle, body: null | TuningBody): void {
    const modelName = this.deps.modelNameOf(remote.ModelID);
    if (modelName === null) {
      return;
    }
    let tracked = this.tracked.get(vehicleId);
    if (tracked === undefined || tracked.state.modelName !== modelName) {
      tracked?.visual.dispose();
      tracked = {
        appliedBody: null,
        appliedRevision: -1,
        rowKey: '',
        state: new VehicleTuningState(modelName),
        visual: new TuningVisual(this.deps),
      };
      this.tracked.set(vehicleId, tracked);
    }
    const rowKey = `${remote.Mods.join(',')}|${(remote.ModsAdded ?? []).join(',')}|${remote.Paintjob}`;
    if (rowKey !== tracked.rowKey) {
      tracked.rowKey = rowKey;
      tracked.state.seed(remote.Mods, remote.ModsAdded ?? [], remote.Paintjob);
    }
    if (body !== null && (tracked.appliedBody !== body.object || tracked.appliedRevision !== tracked.state.revision)) {
      tracked.appliedBody = body.object;
      tracked.appliedRevision = tracked.state.revision;
      void tracked.visual.apply(
        { colour: body.colour ?? { colour1: remote.Colour1, colour2: remote.Colour2 }, modelName, object: body.object },
        tracked.state.snapshot(),
      );
    }
  }
}
