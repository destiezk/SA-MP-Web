import { describe, expect, it } from 'vitest';

import type { WireQuaternion, WireVector3 } from './remote-vehicle';

import { parseTrainTrack } from '../../vehicle/train-track';
import { type TrainChainDeps, type TrainChainEntity, TrainChainSystem } from './remote-train-chain';

const LOOP = parseTrainTrack('4\n0 0 0 0\n1000 0 0 0\n1000 1000 0 0\n0 1000 0 0');
const PARTS = new Map([
  [537, { height: 1, length: 20 }],
  [569, { height: 1, length: 12 }],
  [590, { height: 1, length: 10 }],
]);
const FACE_PLUS_X: WireQuaternion = { w: Math.SQRT1_2, x: 0, y: 0, z: -Math.SQRT1_2 };

type Spy = TrainChainEntity & {
  poses: { position: WireVector3; rotation: WireQuaternion }[];
  released: number;
  accept: boolean;
};

function spy(): Spy {
  const e: Spy = {
    accept: true,
    applyChainPose(position, rotation): boolean {
      if (!e.accept) return false;
      e.poses.push({ position, rotation });

      return true;
    },
    poses: [],
    releaseChainPose(): void {
      e.released += 1;
    },
    released: 0,
  };

  return e;
}

function build(overrides: Partial<TrainChainDeps> = {}): {
  entities: Map<number, Spy>;
  pool: { id: number; modelId: number }[];
  system: TrainChainSystem;
} {
  const entities = new Map([[1, spy()], [2, spy()], [3, spy()]]);
  const pool = [
    { id: 1, modelId: 537 },
    { id: 2, modelId: 569 },
    { id: 3, modelId: 590 },
  ];
  const system = new TrainChainSystem({
    entityOf: (id) => entities.get(id) ?? null,
    localLeader: () => null,
    now: () => 1000,
    partOf: (modelId) => PARTS.get(modelId) ?? null,
    poseOf: (id) => (id === 1 ? { position: { x: 510, y: 0, z: 1 }, rotation: FACE_PLUS_X } : null),
    tracks: () => [LOOP],
    vehicles: () => pool,
    ...overrides,
  });

  return { entities, pool, system };
}

describe('TrainChainSystem', () => {
  describe('negative cases', () => {
    it('places nothing until the track data is loaded', () => {
      const h = build({ tracks: () => null });
      h.system.update();
      expect([...h.entities.values()].every((e) => e.poses.length === 0)).toBe(true);
    });

    it('places nothing while any chain model has no size yet', () => {
      const h = build({ partOf: (modelId) => (modelId === 590 ? null : (PARTS.get(modelId) ?? null)) });
      h.system.update();
      expect([...h.entities.values()].every((e) => e.poses.length === 0)).toBe(true);
    });

    it('leaves carriages alone when the locomotive pose is unknown or off every track', () => {
      for (const poseOf of [() => null, () => ({ position: { x: 5000, y: 5000, z: 1 }, rotation: FACE_PLUS_X })]) {
        const h = build({ poseOf });
        h.system.update();
        expect(h.entities.get(2)!.poses).toHaveLength(0);
      }
    });

    it('never poses the locomotive itself and ignores a carriage-less locomotive', () => {
      const h = build();
      h.system.update();
      expect(h.entities.get(1)!.poses).toHaveLength(0);
      const lone = build({ vehicles: () => [{ id: 1, modelId: 537 }] });
      lone.system.update();
      expect(lone.entities.get(2)!.poses).toHaveLength(0);
      expect(lone.system.carriageCountOf(1)).toBe(0);
    });

    it('retries a pose an entity refused (unseeded or claimed) on the next frame', () => {
      const h = build();
      h.entities.get(2)!.accept = false;
      h.system.update();
      expect(h.entities.get(2)!.poses).toHaveLength(0);
      h.entities.get(2)!.accept = true;
      h.system.update();
      expect(h.entities.get(2)!.poses).toHaveLength(1);
    });
  });

  describe('positive cases', () => {
    it('chains a standing locomotive from its shown pose, each carriage butting against its neighbour', () => {
      const h = build();
      h.system.update();
      const first = h.entities.get(2)!.poses[0];
      const second = h.entities.get(3)!.poses[0];
      expect(first.position.x).toBeCloseTo(510 - (20 + 12) / 2, 2);
      expect(second.position.x).toBeCloseTo(510 - (20 + 12) / 2 - (12 + 10) / 2, 2);
      expect(first.position.y).toBeCloseTo(0, 2);
      expect(first.position.z).toBeCloseTo(1, 2);
      expect(first.rotation.z).toBeCloseTo(-Math.SQRT1_2, 3); // faces +X like its locomotive
      expect(h.system.carriageCountOf(1)).toBe(2);
    });

    it('uses the local twin rail state, with the carriages the other way round for counter-clockwise', () => {
      const h = build({
        localLeader: () => ({ clockwise: false, state: { distance: 500, speed: -0.2 }, track: LOOP, vehicleId: 1 }),
      });
      h.system.update();
      expect(h.entities.get(2)!.poses[0].position.x).toBeCloseTo(510 + (20 + 12) / 2, 2);
      expect(h.entities.get(2)!.poses[0].rotation.z).toBeCloseTo(Math.SQRT1_2, 3); // faces -X
    });

    it('does not repeat an unchanged pose and follows a moving locomotive', () => {
      let distance = 500;
      const h = build({
        localLeader: () => ({ clockwise: true, state: { distance, speed: 0.3 }, track: LOOP, vehicleId: 1 }),
      });
      h.system.update();
      h.system.update();
      expect(h.entities.get(2)!.poses).toHaveLength(1);
      distance = 530;
      h.system.update();
      expect(h.entities.get(2)!.poses).toHaveLength(2);
      expect(h.entities.get(2)!.poses[1].position.x).toBeCloseTo(530 - 6, 2);
    });

    it('releases the carriages when their locomotive streams out', () => {
      const h = build();
      h.system.update();
      h.pool.splice(0, 1);
      h.system.update();
      expect(h.entities.get(2)!.released).toBe(1);
      expect(h.entities.get(3)!.released).toBe(1);
    });
  });
});
