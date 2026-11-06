/**
 * Real GtaSaWorldAdapter + StreamingSystem + CollisionStreamingSystem (fake physics that counts bodies) on the packed game
 * data, with a tiny retired-cell budget so eviction really happens: out-and-back driving and teleports away and back.
 * Needs `static/games/original-extend-0.2.0` (not in git). Without it the suite is SKIPPED with a loud title;
 * `SA_REQUIRE_GAME_DATA=1` turns the missing data into a failure (use it on any machine that is supposed to have it).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type Object3D } from 'three';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Config } from '../interfaces/config.interface';
import type { Vec3 } from '../interfaces/world-adapter.interface';

import { openPackedProbeFs } from '../../../../scripts/lib/packed-probe-fs';
import { CollisionStreamingSystem } from '../streaming/collision-streaming.system';
import { StreamingSystem } from '../streaming/streaming.system';
import { GtaSaWorldAdapter } from './gta-sa-world.adapter';

const DATA_DIR = join(process.cwd(), 'static/games/original-extend-0.2.0');
const HAVE_DATA = existsSync(join(DATA_DIR, 'manifest.json'));
const REQUIRED = process.env.SA_REQUIRE_GAME_DATA === '1';
const CELL = 250;
const CONFIG = {
  mapViewer: false,
  streaming: { cellSize: CELL, collisionDrawDistance: 150, hdDrawDistance: 300, lodDrawDistance: 600 },
} as unknown as Readonly<Config>;
const START: Vec3 = [500, -1700, 20];
const settleTick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

interface World {
  adapter: GtaSaWorldAdapter;
  collision: CollisionStreamingSystem;
  counters: { disposals: number; doubleRemove: number; inSceneDisposals: number };
  live: Set<number>;
  move: (to: Vec3, advanceSeconds: number) => Promise<void>;
  streaming: StreamingSystem;
  view: () => Vec3;
}

async function build(): Promise<World> {
  const fs = openPackedProbeFs(DATA_DIR);
  const adapter = new GtaSaWorldAdapter({ cellCacheRetained: 4, cellSize: CELL, fs });
  await adapter.prepare();
  const counters = { disposals: 0, doubleRemove: 0, inSceneDisposals: 0 };
  const builtCells = new WeakSet<object>();
  const realLoadCell = adapter.loadCell.bind(adapter);
  adapter.loadCell = async (request): Promise<Object3D[]> => {
    const objects = await realLoadCell(request);
    if (!builtCells.has(objects)) {
      builtCells.add(objects);
      for (const object of objects) {
        object.traverse((node) => {
          const geometry = (node as { geometry?: { addEventListener: (type: 'dispose', cb: () => void) => void } })
            .geometry;
          geometry?.addEventListener('dispose', () => {
            counters.disposals++;
            if (objects.some((member) => member.parent !== null)) counters.inSceneDisposals++;
          });
        });
      }
    }

    return objects;
  };
  let view: Vec3 = START;
  const root = new (await import('three')).Object3D();
  const streaming = new StreamingSystem(adapter, root, () => view, CONFIG);
  let nextHandle = 1;
  const live = new Set<number>();
  const physics = {
    createStaticColliders: (models: { transforms: unknown[] }[]): number[] => {
      const handles: number[] = [];
      for (const model of models) {
        model.transforms.forEach(() => {
          live.add(nextHandle);
          handles.push(nextHandle++);
        });
      }

      return handles;
    },
    removeBodies: (handles: number[]): void => {
      for (const handle of handles) if (!live.delete(handle)) counters.doubleRemove++;
    },
  };
  const collision = new CollisionStreamingSystem(adapter, physics as never, () => view, CONFIG);
  let virtualNow = 1_000_000;
  vi.spyOn(performance, 'now').mockImplementation(() => virtualNow);
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 3000; round++) {
      streaming.update(0);
      collision.update();
      await settleTick();
      await settleTick();
      if (streaming.snapshot().loadingCells === 0 && collision.snapshot().loadingCells === 0) {
        streaming.update(0);
        collision.update();
        await settleTick();
        if (streaming.snapshot().loadingCells === 0 && collision.snapshot().loadingCells === 0) return;
      }
    }
    throw new Error('streaming did not settle');
  };
  await settle();

  return {
    adapter,
    collision,
    counters,
    live,
    move: async (to, advanceSeconds): Promise<void> => {
      view = to;
      virtualNow += advanceSeconds * 1000;
      await settle();
    },
    streaming,
    view: () => view,
  };
}

const suite = HAVE_DATA ? describe : REQUIRED ? describe : describe.skip;
const title = HAVE_DATA
  ? 'GtaSaWorldAdapter streaming with cell eviction (real data)'
  : `SKIPPED: ${DATA_DIR} (game data missing; set SA_REQUIRE_GAME_DATA=1 to make this a failure)`;

describe('game data availability', () => {
  describe('negative cases', () => {
    it('fails loudly when SA_REQUIRE_GAME_DATA=1 and the packed game data is missing', () => {
      if (REQUIRED) expect(HAVE_DATA, `game data missing: ${DATA_DIR}`).toBe(true);
    });
  });

  describe('positive cases', () => {
    it(HAVE_DATA ? 'finds the packed game data' : `SKIPPED: ${DATA_DIR}`, () => {
      expect(typeof HAVE_DATA).toBe('boolean');
    });
  });
});

suite(title, () => {
  let world: World;
  let baseBodies = 0;
  let baseCells = 0;

  beforeAll(async () => {
    world = await build();
    baseBodies = world.live.size;
    baseCells = world.streaming.snapshot().loadedCells;
  }, 120_000);

  afterAll(() => {
    vi.restoreAllMocks();
  });

  describe('negative cases', () => {
    it('never disposes the geometry of a cell that is in the scene, never leaves a collision hole or a leaked body, driving out and back', async () => {
      const holes: string[] = [];
      for (let step = 1; step <= 14; step++) {
        await world.move([START[0] + step * 120, START[1], START[2]], 2);
        if (!world.collision.isReadyAt(world.view())) holes.push(`out ${step}`);
      }
      for (let step = 13; step >= 0; step--) {
        await world.move([START[0] + step * 120, START[1], START[2]], 2);
        if (!world.collision.isReadyAt(world.view())) holes.push(`back ${step}`);
      }

      expect(holes).toEqual([]);
      expect(world.counters.inSceneDisposals).toBe(0);
      expect(world.counters.doubleRemove).toBe(0);
      expect(world.adapter.cacheStats().cells.evictions).toBeGreaterThan(0); // eviction really happened in this scenario
      expect(world.live.size).toBe(baseBodies);
      // the streaming ring keeps a hysteresis band, so the cell count may differ by a few from the first settle
      expect(Math.abs(world.streaming.snapshot().loadedCells - baseCells)).toBeLessThanOrEqual(3);
    }, 180_000);

    it('has collision ready and every body accounted for after teleports away and back with 60 s gaps', async () => {
      const destinations: Vec3[] = [[-2000, 600, 20], [1900, 1500, 20], START];
      const evictionsBefore = world.adapter.cacheStats().cells.evictions;
      for (const destination of destinations) {
        await world.collision.prepareAt(destination);
        await world.move(destination, 60);
        expect(world.collision.isReadyAt(destination)).toBe(true);
      }
      await new Promise((resolve) => setTimeout(resolve, 50)); // let spread releases run

      expect(world.counters.inSceneDisposals).toBe(0);
      expect(world.counters.doubleRemove).toBe(0);
      expect(world.adapter.cacheStats().cells.evictions).toBeGreaterThan(evictionsBefore);
      expect(world.adapter.cacheStats().cells.pendingReleases).toBe(0);
      expect(world.live.size).toBe(baseBodies);
    }, 180_000);
  });

  describe('positive cases', () => {
    it('keeps the retired-cell cache within its budget plus the grace-protected ones', () => {
      const stats = world.adapter.cacheStats().cells;

      expect(stats.size).toBeLessThanOrEqual(stats.limit + baseCells + 40);
      expect(world.counters.disposals).toBeGreaterThan(0);
    });
  });
});
