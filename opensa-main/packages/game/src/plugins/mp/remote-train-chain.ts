import { Matrix4, Quaternion, Vector3 } from 'three';

import type { System } from '../../core/system';
import type { TrainChainPart } from '../../vehicle/train-chain';
import type { TrainChainLink } from '../../vehicle/train-chain-links';
import type { TrainRailState } from '../../vehicle/train-dynamics';
import type { TrainRailBody } from '../../vehicle/train-rail-body';
import type { TrainTrack } from '../../vehicle/train-track';
import type { WireQuaternion, WireVector3 } from './remote-vehicle';

import { trainChainPoses } from '../../vehicle/train-chain';
import { resolveTrainChains } from '../../vehicle/train-chain-links';
import { closestTrainTrackNode, projectTrainOnTrack, trainTrackPosition } from '../../vehicle/train-track';

export type TrainChainEntity = {
  applyChainPose(position: WireVector3, rotation: WireQuaternion, nowMs: number): boolean;
  releaseChainPose(): void;
};

export type TrainChainDeps = {
  entityOf: (vehicleId: number) => null | TrainChainEntity;
  /** The locomotive the local player drives on the rail (its live rail state), or null. */
  localLeader: () => null | { clockwise: boolean; state: TrainRailState; track: TrainTrack; vehicleId: number };
  now: () => number;
  /** COL length and rail height of a rail model, null until its model has loaded. */
  partOf: (modelId: number) => null | TrainChainPart;
  /** Pose of a streamed locomotive as shown (native Z-up), null if unknown. */
  poseOf: (vehicleId: number) => null | { position: WireVector3; rotation: WireQuaternion };
  tracks: () => null | readonly TrainTrack[];
  vehicles: () => Iterable<{ id: number; modelId: number }>;
};

type Head = { clockwise: boolean; distance: number; speed: number; track: TrainTrack };

const UP = new Vector3(0, 0, 1);

/**
 * Keeps streamed rail carriages (569/570/590) behind their locomotive: native CreateMissionTrain/ProcessControl
 * spacing (train-chain.ts) on the locomotive's rail distance. The distance is the local twin's live rail state
 * while the local player drives, otherwise the locomotive's shown pose projected onto the nearest track, so a
 * standing or remotely driven train is chained too. Followers ignore received sync while chained.
 */
export class TrainChainSystem implements System {
  readonly name = 'train-chain';

  private readonly applied = new Map<number, { entity: TrainChainEntity; key: string }>();
  private carriageCounts = new Map<number, number>();
  private readonly quaternion = new Quaternion();

  constructor(private readonly deps: TrainChainDeps) {}

  /** Carriages behind a locomotive (for the native force divisor `carriagesPulled`). */
  carriageCountOf(leaderId: number): number {
    return this.carriageCounts.get(leaderId) ?? 0;
  }

  update(): void {
    const tracks = this.deps.tracks();
    const models = new Map<number, number>();
    for (const { id, modelId } of this.deps.vehicles()) models.set(id, modelId);
    const chains = resolveTrainChains([...models].map(([id, modelId]) => ({ id, modelId })));
    this.carriageCounts = new Map(chains.map((chain) => [chain.leaderId, chain.carriageIds.length]));
    const active = new Set<number>();
    if (tracks !== null) {
      for (const chain of chains) this.placeChain(chain, models, tracks, active);
    }
    for (const [id, { entity }] of this.applied) {
      if (!active.has(id)) {
        entity.releaseChainPose();
        this.applied.delete(id);
      }
    }
  }

  private headOf(
    chain: TrainChainLink,
    leaderPart: TrainChainPart,
    tracks: readonly TrainTrack[],
  ): Head | null {
    const local = this.deps.localLeader();
    if (local !== null && local.vehicleId === chain.leaderId) {
      return { clockwise: local.clockwise, distance: local.state.distance, speed: local.state.speed, track: local.track };
    }
    const pose = this.deps.poseOf(chain.leaderId);
    if (pose === null) return null;
    const { position: p, rotation: r } = pose;
    const rail: [number, number, number] = [p.x, p.y, p.z - leaderPart.height];
    if (rail.some((value) => !Number.isFinite(value))) return null;
    const closest = closestTrainTrackNode(tracks, rail);
    if (closest === null) return null;
    const track = tracks[closest.trackIndex];
    const projected = projectTrainOnTrack(track, rail, leaderPart.length);
    if (projected === null) return null;
    const start = trainTrackPosition(track, projected.railDistance);
    const end = trainTrackPosition(track, projected.railDistance + leaderPart.length);
    const forward = new Vector3(0, 1, 0).applyQuaternion(this.quaternion.set(r.x, r.y, r.z, r.w));
    const along = forward.x * (end[0] - start[0]) + forward.y * (end[1] - start[1]) + forward.z * (end[2] - start[2]);

    return { clockwise: along >= 0, distance: projected.railDistance, speed: 0, track };
  }

  private placeChain(
    chain: TrainChainLink,
    models: ReadonlyMap<number, number>,
    tracks: readonly TrainTrack[],
    active: Set<number>,
  ): void {
    if (chain.carriageIds.length === 0) return;
    const parts: TrainChainPart[] = [];
    for (const id of [chain.leaderId, ...chain.carriageIds]) {
      const part = this.deps.partOf(models.get(id)!);
      if (part === null) return; // a model has not loaded yet: keep what is shown
      parts.push(part);
    }
    const head = this.headOf(chain, parts[0], tracks);
    if (head === null) return;
    const trackIndex = tracks.indexOf(head.track);
    const key = `${trackIndex}|${head.clockwise ? 1 : 0}|${head.distance.toFixed(4)}`;
    const entities = chain.carriageIds.map((id) => this.deps.entityOf(id));
    let poses: (null | TrainRailBody)[] | null = null;
    chain.carriageIds.forEach((id, index) => {
      const entity = entities[index];
      if (entity === null) return;
      active.add(id);
      const done = this.applied.get(id);
      if (done?.entity === entity && done.key === key) return;
      poses ??= trainChainPoses(head.track, { distance: head.distance, speed: head.speed }, parts, head.clockwise);
      const pose = poses?.[index + 1];
      if (!pose) return;
      if (entity.applyChainPose(vectorOf(pose.position), this.rotationOf(pose.forward), this.deps.now())) {
        this.applied.set(id, { entity, key });
      }
    });
  }

  private rotationOf(forward: readonly [number, number, number]): WireQuaternion {
    const front = new Vector3(...forward);
    const right = new Vector3().crossVectors(front, UP).normalize();
    const up = new Vector3().crossVectors(right, front);
    this.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(right, front, up));

    return { w: this.quaternion.w, x: this.quaternion.x, y: this.quaternion.y, z: this.quaternion.z };
  }
}

function vectorOf(position: readonly [number, number, number]): WireVector3 {
  return { x: position[0], y: position[1], z: position[2] };
}
