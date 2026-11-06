import { Matrix4 } from 'three';
import { describe, expect, it, type Mock, vi } from 'vitest';

import type { ModelColliders } from '../interfaces/collider.interface';
import type { Config } from '../interfaces/config.interface';
import type { Vec3 } from '../interfaces/world-adapter.interface';

import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';
import { CollisionStreamingSystem } from './collision-streaming.system';

interface CellLoad {
  key: string;
  promise: Promise<ModelColliders[]>;
  reject(error: Error): void;
  resolve(models: ModelColliders[]): void;
}

interface Fixture {
  adapter: {
    cellSize: number;
    loadCellColliders: Mock<(cx: number, cy: number) => Promise<ModelColliders[]>>;
    worldRevision(): number;
  };
  loads: CellLoad[];
  physics: { createStaticColliders: Mock<() => number[]>; removeBodies: Mock };
  revise(): void;
  system: CollisionStreamingSystem;
  view(position: Vec3): void;
}

const settings = { streaming: { collisionDrawDistance: 0 } } as Config;
const HOME: Vec3 = [125, 125, 0];
const TARGET: Vec3 = [625, 125, 0];
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function fixture(): Fixture {
  let revision = 0;
  let view = HOME;
  const loads: CellLoad[] = [];
  const adapter = {
    cellSize: 250,
    loadCellColliders: vi.fn((cx: number, cy: number): Promise<ModelColliders[]> => {
      let reject!: CellLoad['reject'];
      let resolve!: CellLoad['resolve'];
      const promise = new Promise<ModelColliders[]>((accept, fail) => {
        resolve = accept;
        reject = fail;
      });
      loads.push({ key: `${cx},${cy}`, promise, reject, resolve });

      return promise;
    }),
    worldRevision: (): number => revision,
  };
  let nextBody = 0;
  const physics = {
    createStaticColliders: vi.fn((): number[] => [nextBody++]),
    removeBodies: vi.fn(),
  };
  const system = new CollisionStreamingSystem(adapter, physics, () => view, settings);

  return {
    adapter,
    loads,
    physics,
    revise(): void {
      revision++;
    },
    system,
    view(position: Vec3): void {
      view = position;
    },
  };
}

function floor(z: number): ModelColliders[] {
  return [
    {
      name: 'authored-test-floor',
      shape: {
        boxes: [{ max: [3, 3, 0], min: [-3, -3, -1] }],
        indices: new Uint32Array(),
        spheres: [],
        vertices: new Float32Array(),
      },
      transforms: [new Matrix4().makeTranslation(TARGET[0], TARGET[1], z)],
    },
  ];
}

describe('Native destination preparation cancellation and replacement', () => {
  describe('negative cases', () => {
    it('rejects an already cancelled request without starting a transfer or retaining a pin', async () => {
      const f = fixture();
      const controller = new AbortController();
      controller.abort();
      await expect(f.system.prepareAt(TARGET, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
      expect(f.loads).toHaveLength(0);
      expect(f.system.snapshot().preparingCells).toBe(0);
    });

    it('rejects non-finite coordinates instead of loading a meaningless destination cell', async () => {
      const f = fixture();
      await expect(f.system.prepareAt([NaN, 125, 0])).rejects.toThrow('must be finite');
      expect(f.system.isReadyAt([125, Infinity, 0])).toBe(false);
      expect(f.loads).toHaveLength(0);
    });

    it('cancels immediately and never installs a late abandoned off-view floor without needing another update', async () => {
      const f = fixture();
      const controller = new AbortController();
      const preparing = f.system.prepareAt(TARGET, controller.signal);
      const rejected = expect(preparing).rejects.toMatchObject({ name: 'AbortError' });
      expect(f.system.snapshot().preparingCells).toBe(1);
      controller.abort();
      f.loads[0].resolve(floor(0));
      await rejected;
      await flush();
      expect(f.system.snapshot().preparingCells).toBe(0);
      expect(f.physics.createStaticColliders).not.toHaveBeenCalled();
      expect(f.system.isReadyAt(TARGET)).toBe(false);
    });

    it('does not let one cancellation abort another requester sharing the same cell transfer', async () => {
      const f = fixture();
      const controller = new AbortController();
      const first = f.system.prepareAt(TARGET, controller.signal);
      const rejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
      const second = f.system.prepareAt(TARGET);
      controller.abort();
      await rejected;
      expect(f.loads).toHaveLength(1);
      expect(f.system.snapshot().preparingCells).toBe(1);
      f.loads[0].resolve(floor(0));
      await second;
      expect(f.physics.createStaticColliders).toHaveBeenCalledTimes(1);
      expect(f.system.isReadyAt(TARGET)).toBe(true);
      expect(f.system.snapshot().preparingCells).toBe(0);
    });

    it('restarts preparation on revision change without waiting for an obsolete area transfer', async () => {
      const f = fixture();
      let completed = false;
      const preparing = f.system.prepareAt(TARGET).then(() => {
        completed = true;
      });
      f.revise();
      f.system.update();
      await flush();
      const replacement = f.loads.find((load, index) => index > 0 && load.key === '2,0');
      expect(replacement).toBeDefined();
      expect(completed).toBe(false);
      replacement!.resolve(floor(4));
      await preparing;
      expect(completed).toBe(true);
      expect(f.physics.createStaticColliders).toHaveBeenCalledTimes(1);
      expect(f.physics.createStaticColliders).toHaveBeenCalledWith(floor(4), expect.any(Function));
      f.loads[0].reject(new Error('obsolete exterior transfer failed'));
      await flush();
      expect(f.system.isReadyAt(TARGET)).toBe(true);
    });

    it('does not pin an abandoned destination across rapid interior/removal generations', async () => {
      const f = fixture();
      const controller = new AbortController();
      const first = f.system.prepareAt(TARGET, controller.signal);
      const rejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
      controller.abort();
      const newer: Vec3 = [1125, 125, 0];
      const second = f.system.prepareAt(newer);
      f.revise();
      f.system.update();
      f.revise();
      f.system.update();
      await rejected;
      await flush();
      const candidates = f.loads.filter((load) => load.key === '4,0');
      const active = candidates[candidates.length - 1];
      active.resolve(floor(8));
      await second;
      for (const load of f.loads) if (load !== active) load.resolve(floor(-10));
      await flush();
      expect(f.system.isReadyAt(TARGET)).toBe(false);
      expect(f.system.isReadyAt(newer)).toBe(true);
      expect(f.system.snapshot().preparingCells).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('preserves an on-view load when its explicit preparation is cancelled', async () => {
      const f = fixture();
      f.view(TARGET);
      const controller = new AbortController();
      const preparing = f.system.prepareAt(TARGET, controller.signal);
      const rejected = expect(preparing).rejects.toMatchObject({ name: 'AbortError' });
      controller.abort();
      await rejected;
      f.loads[0].resolve(floor(0));
      await flush();
      expect(f.physics.createStaticColliders).toHaveBeenCalledTimes(1);
      expect(f.system.isReadyAt(TARGET)).toBe(true);
    });

    it('prepares the requested position even if the caller later mutates its array', async () => {
      const f = fixture();
      const position: Vec3 = [...TARGET];
      const preparing = f.system.prepareAt(position);
      position[0] = 1125;
      f.loads[0].resolve(floor(0));
      await preparing;
      expect(f.system.isReadyAt(TARGET)).toBe(true);
      expect(f.system.isReadyAt(position)).toBe(false);
    });

    it('installs replacement authored geometry into real Rapier and accepts empty collision without inventing a floor', async () => {
      const f = fixture();
      const physics = new PhysicsWorld(await initRapier());
      const capsule = physics.createKinematicCapsule([TARGET[0], TARGET[1], 10], 0.3, 0.6);
      const system = new CollisionStreamingSystem(f.adapter, physics, () => TARGET, settings);
      try {
        const initial = system.prepareAt(TARGET);
        f.loads[0].resolve(floor(0));
        await initial;
        physics.step(1 / 60);
        expect(physics.raycast([TARGET[0], TARGET[1], 10], [0, 0, -1], 20, capsule.body)?.point[2]).toBeCloseTo(0, 4);
        f.revise();
        const replacement = system.prepareAt(TARGET);
        expect(system.isReadyAt(TARGET)).toBe(false);
        f.loads[1].resolve(floor(4));
        await replacement;
        physics.step(1 / 60);
        expect(physics.raycast([TARGET[0], TARGET[1], 10], [0, 0, -1], 20, capsule.body)?.point[2]).toBeCloseTo(4, 4);
        f.revise();
        const empty = system.prepareAt(TARGET);
        f.loads[2].resolve([]);
        await empty;
        physics.step(1 / 60);
        expect(system.isReadyAt(TARGET)).toBe(true);
        expect(system.snapshot().bodies).toBe(0);
        expect(physics.raycast([TARGET[0], TARGET[1], 10], [0, 0, -1], 20, capsule.body)).toBeNull();
      } finally {
        physics.dispose();
      }
    });
  });
});
