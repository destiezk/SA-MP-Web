import { describe, expect, it, type Mock, vi } from 'vitest';

import type { ModelColliders } from '../interfaces/collider.interface';
import type { Config } from '../interfaces/config.interface';
import type { Vec3 } from '../interfaces/world-adapter.interface';

import { CollisionStreamingSystem } from './collision-streaming.system';

function config(collisionDrawDistance: number): Config {
  return {
    camera: {
      followDistance: 12,
      followHeight: 1.5,
      followLerp: 3,
      followMaxPolar: 1.5,
      followMinPolar: 0.25,
      followPolar: 1.15,
      followZoom: true,
      followZoomMax: 40,
      followZoomMin: 6,
    },
    controls: { back: 'KeyS', forward: 'KeyW', jump: 'Space', left: 'KeyA', right: 'KeyD' },
    fog: { distance: 800 },
    fonts: { hud: { clock: 'SixCaps-Regular', zone: 'SixCaps-Regular' } },
    gameState: 'play',
    graphics: {
      bloom: { enabled: true, intensity: 0.7, threshold: 0.7 },
      clouds: { coverage: 0.5, opacity: 0.85 },
      effects: { drawDistance: 150, enabled: true },
      headlights: {
        coronaIntensity: 0.8,
        coronaSize: 0.28,
        intensity: 1,
      },
      lights: { enabled: true, nightEndHour: 6, nightStartHour: 20 },
      moon: { brightness: 1, elevationDeg: 35, size: 150 },
      night: {
        coronaDrawDistance: 120,
        dynamicObjectsFill: { rim: 0.5, strength: 0.35 },
        litFade: { dawnEnd: 7, dawnStart: 6, duskEnd: 21, duskStart: 20 },
        skylight: 0.6,
        windowGlow: 1,
      },
      procobj: {
        bushes: { density: 1, drawDistance: 80, enabled: true },
        cacti: { density: 1, drawDistance: 100, enabled: true },
        flowers: { density: 1, drawDistance: 50, enabled: true },
        grass: { density: 1, drawDistance: 50, enabled: true },
        rocks: { density: 1, drawDistance: 80, enabled: true },
        trees: { density: 1, drawDistance: 150, enabled: true },
        underwater: { density: 1, drawDistance: 60, enabled: true },
      },
      shadows: { enabled: true },
      sky: { density: 0.96, exposure: 0.5, weight: 0.4 },
      ssao: { enabled: true, intensity: 1.5, radius: 0.2 },
      stars: { enabled: true },
      sun: { godrays: true, godraysSize: 30, sunSize: 15 },
      toneMapping: false,
      vehicleReflection: { intensity: 1, preset: 'enhanced' },
      water: { darkness: 0.55, glint: 1.5, reflection: 0.6 },
      worldLight: {
        dayBrightness: 0.85,
        duskBrightness: 0.45,
        lodNightAmbScale: 1.6,
        nightPrelitBrightness: 0.7,
        shadowStrength: 0.55,
      },
    },
    hud: {
      clock: { borderColor: '#000', borderWidth: 1, color: '#fff', fontSize: 52 },
      zone: { borderColor: '#000', borderWidth: 1, color: '#fff', fontSize: 40 },
    },
    mapViewer: false,
    movement: { accel: 20, airControl: 0.3, deceleration: 25, jumpSpeed: 6, runSpeed: 26, walkSpeed: 10 },
    showCollision: false,
    showLogs: false,
    staticUrl: '',
    streaming: { cellSize: 250, collisionDrawDistance, hdDrawDistance: 300, lodDrawDistance: 1500 },
    time: { secondsPerGameMinute: 3 },
    vehicle: { hdDistance: 80, lodDistance: 250, unloadDistance: 500 },
    weatherTransitionSeconds: 0,
  };
}

function modelColliders(name: string): ModelColliders {
  return {
    name,
    shape: { boxes: [], indices: new Uint32Array(), spheres: [], vertices: new Float32Array() },
    transforms: [],
  };
}

function stubAdapter(): {
  cellSize: number;
  loadCellColliders: Mock<(cx: number, cy: number) => Promise<ModelColliders[]>>;
} {
  return {
    cellSize: 250,
    loadCellColliders: vi.fn(
      (cx: number, cy: number): Promise<ModelColliders[]> => Promise.resolve([modelColliders(`${cx},${cy}`)]),
    ),
  };
}

function stubPhysics(): {
  createStaticColliders: Mock<
    (models: readonly ModelColliders[], onBreakable?: (key: string, handle: number) => void) => number[]
  >;
  removeBodies: Mock<(handles: readonly number[]) => void>;
} {
  let nextHandle = 0;

  return {
    createStaticColliders: vi.fn(
      (models: readonly ModelColliders[], onBreakable?: (key: string, handle: number) => void): number[] =>
        models.map((model) => {
          const handle = nextHandle++;
          for (const key of model.instanceKeys ?? []) {
            onBreakable?.(key, handle);
          }

          return handle;
        }),
    ),
    removeBodies: vi.fn<(handles: readonly number[]) => void>(),
  };
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('CollisionStreamingSystem initial physics preparation', () => {
  describe('negative cases', () => {
    it('propagates a destination failure and permits a fresh retry', async () => {
      const adapter = stubAdapter();
      adapter.loadCellColliders.mockRejectedValueOnce(new Error('collision transfer failed'));
      const physics = stubPhysics();
      const system = new CollisionStreamingSystem(adapter, physics, () => [125, 125, 0], config(0));
      await expect(system.prepareAt([125, 125, 0])).rejects.toThrow('collision transfer failed');
      expect(physics.createStaticColliders).not.toHaveBeenCalled();
      expect(system.snapshot().loadingCells).toBe(0);
      await system.prepareAt([125, 125, 0]);
      expect(system.isReadyAt([125, 125, 0])).toBe(true);
      expect(adapter.loadCellColliders).toHaveBeenCalledTimes(2);
    });

    it('waits for replacement collision when the world revision changes during preparation', async () => {
      let revision = 0;
      const pending: ((models: ModelColliders[]) => void)[] = [];
      const adapter = {
        cellSize: 250,
        loadCellColliders: vi.fn(() => new Promise<ModelColliders[]>((resolve) => pending.push(resolve))),
        worldRevision: (): number => revision,
      };
      const physics = stubPhysics();
      const system = new CollisionStreamingSystem(adapter, physics, () => [125, 125, 0], config(0));
      let ready = false;
      const preparation = system.prepareAt([125, 125, 0]).then(() => {
        ready = true;
      });
      revision = 1;
      pending[0]([modelColliders('obsolete exterior')]);
      await flush();
      expect(ready).toBe(false);
      expect(physics.createStaticColliders).not.toHaveBeenCalled();
      expect(pending).toHaveLength(2);
      pending[1]([modelColliders('current interior')]);
      await preparation;
      expect(ready).toBe(true);
      expect(physics.createStaticColliders.mock.calls[0][0][0].name).toBe('current interior');
    });

    it('keeps a replacement same-cell request single flight after an explicit reload', async () => {
      const pending: ((models: ModelColliders[]) => void)[] = [];
      const adapter = {
        cellSize: 250,
        loadCellColliders: vi.fn(() => new Promise<ModelColliders[]>((resolve) => pending.push(resolve))),
      };
      const physics = stubPhysics();
      const system = new CollisionStreamingSystem(adapter, physics, () => [125, 125, 0], config(0));
      const preparation = system.prepareAt([125, 125, 0]);
      system.reload();
      system.update();
      pending[0]([modelColliders('obsolete')]);
      await flush();
      system.update();
      expect(adapter.loadCellColliders).toHaveBeenCalledTimes(2);
      expect(system.snapshot().loadingCells).toBe(1);
      pending[1]([modelColliders('replacement')]);
      await preparation;
      expect(physics.createStaticColliders).toHaveBeenCalledTimes(1);
      expect(system.isReadyAt([125, 125, 0])).toBe(true);
    });
  });

  describe('positive cases', () => {
    it('awaits installed colliders and shares an update request without double installation', async () => {
      let deliver!: (models: ModelColliders[]) => void;
      const adapter = {
        cellSize: 250,
        loadCellColliders: vi.fn(
          () =>
            new Promise<ModelColliders[]>((resolve) => {
              deliver = resolve;
            }),
        ),
      };
      const physics = stubPhysics();
      const system = new CollisionStreamingSystem(adapter, physics, () => [125, 125, 0], config(0));
      system.update();
      let ready = false;
      const preparation = system.prepareAt([125, 125, 0]).then(() => {
        ready = true;
      });
      await flush();
      expect(ready).toBe(false);
      expect(system.isReadyAt([125, 125, 0])).toBe(false);
      deliver([modelColliders('actual ground')]);
      await preparation;
      await system.prepareAt([125, 125, 0]);
      system.update();
      expect(system.isReadyAt([125, 125, 0])).toBe(true);
      expect(adapter.loadCellColliders).toHaveBeenCalledTimes(1);
      expect(physics.createStaticColliders).toHaveBeenCalledTimes(1);
    });

    it('accepts an authored empty destination and releases its temporary pin', async () => {
      const adapter = stubAdapter();
      adapter.loadCellColliders.mockResolvedValue([]);
      let view: Vec3 = [125, 125, 0];
      const system = new CollisionStreamingSystem(adapter, stubPhysics(), () => view, config(0));
      await system.prepareAt([125, 125, 0]);
      expect(system.isReadyAt([125, 125, 0])).toBe(true);
      view = [100125, 100125, 0];
      system.update();
      expect(system.isReadyAt([125, 125, 0])).toBe(false);
    });
  });
});

describe('CollisionStreamingSystem world selection', () => {
  describe('negative cases', () => {
    it('rejects old area collision and keeps a replacement same-cell load single-flight', async () => {
      let revision = 0;
      const pending: ((models: ModelColliders[]) => void)[] = [];
      const adapter = {
        cellSize: 250,
        loadCellColliders: vi.fn(() => new Promise<ModelColliders[]>((resolve) => pending.push(resolve))),
        worldRevision: (): number => revision,
      };
      const physics = stubPhysics();
      const system = new CollisionStreamingSystem(adapter, physics, () => [125, 125, 0], config(0));
      system.update();
      revision++;
      system.update();
      pending[0]([modelColliders('exterior')]);
      await flush();
      system.update();
      expect(physics.createStaticColliders).not.toHaveBeenCalled();
      expect(adapter.loadCellColliders).toHaveBeenCalledTimes(2);
      pending[1]([modelColliders('pizza')]);
      await flush();
      expect(physics.createStaticColliders.mock.calls[0][0][0].name).toBe('pizza');
      expect(system.snapshot()).toMatchObject({ bodies: 1, loadedCells: 1, loadingCells: 0, revision: 1 });
    });

    it('invalidates pending collider loads when an explicit reload occurs', async () => {
      const pending: ((models: ModelColliders[]) => void)[] = [];
      const adapter = {
        cellSize: 250,
        loadCellColliders: vi.fn(() => new Promise<ModelColliders[]>((resolve) => pending.push(resolve))),
      };
      const physics = stubPhysics();
      const system = new CollisionStreamingSystem(adapter, physics, () => [125, 125, 0], config(0));
      system.update();
      system.reload();
      system.update();
      pending[0]([modelColliders('old')]);
      await flush();
      system.update();
      expect(adapter.loadCellColliders).toHaveBeenCalledTimes(2);
      expect(physics.createStaticColliders).not.toHaveBeenCalled();
    });
  });

  describe('positive cases', () => {
    it('removes old area physics before adding same-cell room collision and restores exterior on another revision', async () => {
      let revision = 0;
      const adapter = { ...stubAdapter(), worldRevision: (): number => revision };
      const physics = stubPhysics();
      const system = new CollisionStreamingSystem(adapter, physics, () => [125, 125, 0], config(0));
      system.update();
      await flush();
      revision++;
      system.update();
      expect(physics.removeBodies).toHaveBeenCalledWith([0]);
      expect(system.snapshot().bodies).toBe(0);
      await flush();
      expect(system.snapshot().bodies).toBe(1);
      revision++;
      system.update();
      await flush();
      expect(physics.removeBodies).toHaveBeenCalledWith([1]);
      expect(system.snapshot().revision).toBe(2);
      expect(physics.createStaticColliders).toHaveBeenCalledTimes(3);
    });
  });
});

describe('CollisionStreamingSystem destination readiness', () => {
  describe('negative cases', () => {
    it('does not consider a pending destination ready when neighboring cells have loaded', async () => {
      const pending = new Map<string, (models: ModelColliders[]) => void>();
      const adapter = {
        cellSize: 250,
        loadCellColliders: vi.fn(
          (cx: number, cy: number) => new Promise<ModelColliders[]>((resolve) => pending.set(`${cx},${cy}`, resolve)),
        ),
      };
      const system = new CollisionStreamingSystem(adapter, stubPhysics(), () => [2536, -1681, 13.4], config(150));
      expect(system.isReadyAt([2536, -1681, 13.4])).toBe(false);
      system.update();
      for (const [key, resolve] of pending) {
        if (key !== '10,-7') resolve([modelColliders(key)]);
      }
      await flush();
      expect(system.snapshot().loadedCells).toBeGreaterThan(0);
      expect(system.isReadyAt([2536, -1681, 13.4])).toBe(false);
      pending.get('10,-7')!([modelColliders('destination')]);
      await flush();
      expect(system.isReadyAt([2536, -1681, 13.4])).toBe(true);
    });

    it('invalidates readiness immediately on a world revision and after explicit reload', async () => {
      let revision = 0;
      const adapter = { ...stubAdapter(), worldRevision: (): number => revision };
      const system = new CollisionStreamingSystem(adapter, stubPhysics(), () => [125, 125, 0], config(0));
      system.update();
      await flush();
      expect(system.isReadyAt([125, 125, 0])).toBe(true);
      revision++;
      expect(system.isReadyAt([125, 125, 0])).toBe(false);
      system.update();
      expect(system.isReadyAt([125, 125, 0])).toBe(false);
      await flush();
      expect(system.isReadyAt([125, 125, 0])).toBe(true);
      system.reload();
      expect(system.isReadyAt([125, 125, 0])).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('reports completed authored-empty cells without waiting for unrelated pending cells or a ground hit', async () => {
      const pending = new Map<string, (models: ModelColliders[]) => void>();
      const adapter = {
        cellSize: 250,
        loadCellColliders: vi.fn(
          (cx: number, cy: number) => new Promise<ModelColliders[]>((resolve) => pending.set(`${cx},${cy}`, resolve)),
        ),
      };
      const physics = stubPhysics();
      const system = new CollisionStreamingSystem(adapter, physics, () => [2536, -1681, 13.4], config(150));
      system.update();
      pending.get('10,-7')!([]);
      await flush();
      expect(system.snapshot()).toMatchObject({ bodies: 0, loadedCells: 1 });
      expect(system.snapshot().loadingCells).toBeGreaterThan(0);
      expect(system.isReadyAt([2536, -1681, -100])).toBe(true);
      expect(system.isReadyAt([2495, -1675, 13.4])).toBe(false);
      expect(physics.createStaticColliders).toHaveBeenCalledWith([], expect.any(Function));
    });
  });
});

describe('CollisionStreamingSystem', () => {
  describe('negative cases', () => {
    it('removeBreakable is a no-op for an unknown key', () => {
      const system = new CollisionStreamingSystem(stubAdapter(), stubPhysics(), () => [0, 0, 0] as Vec3, config(100));
      expect(system.removeBreakable('nope')).toBe(false);
    });

    it('breakableKeyOf returns undefined for a null or unknown body handle', () => {
      const system = new CollisionStreamingSystem(stubAdapter(), stubPhysics(), () => [0, 0, 0] as Vec3, config(100));
      expect(system.breakableKeyOf(null)).toBeUndefined();
      expect(system.breakableKeyOf(999)).toBeUndefined();
    });
  });

  describe('positive cases', () => {
    it('drops a smashed breakable body without disturbing the rest of the cell', async () => {
      const adapter = stubAdapter();
      adapter.loadCellColliders.mockImplementation((cx, cy) =>
        Promise.resolve([{ ...modelColliders(`${cx},${cy}`), instanceKeys: ['bin@0'] }]),
      );
      const physics = stubPhysics();
      const system = new CollisionStreamingSystem(adapter, physics, () => [125, 125, 0] as Vec3, config(100));

      system.update();
      await flush();

      expect(system.breakableKeyOf(0)).toBe('bin@0'); // contact-force impact resolves the prop
      expect(system.removeBreakable('bin@0')).toBe(true);
      expect(physics.removeBodies).toHaveBeenCalledWith([0]); // only the prop's body
      expect(system.breakableKeyOf(0)).toBeUndefined(); // reverse lookup cleared
      expect(system.removeBreakable('bin@0')).toBe(false); // already gone
    });

    it('creates static colliders for cells within the radius', async () => {
      const adapter = stubAdapter();
      const physics = stubPhysics();
      const system = new CollisionStreamingSystem(adapter, physics, () => [125, 125, 0] as Vec3, config(100));

      system.update();
      await flush();

      expect(adapter.loadCellColliders).toHaveBeenCalledWith(0, 0);
      expect(physics.createStaticColliders).toHaveBeenCalledTimes(1);
    });

    it('removes a cell’s bodies when the view leaves it and loads the new cell', async () => {
      const adapter = stubAdapter();
      const physics = stubPhysics();
      let view: Vec3 = [125, 125, 0];
      const system = new CollisionStreamingSystem(adapter, physics, () => view, config(100));

      system.update();
      await flush();

      view = [100125, 100125, 0]; // a far cell (400, 400)
      system.update();
      await flush();

      expect(physics.removeBodies).toHaveBeenCalledWith([0]); // the old cell's handles freed
      expect(adapter.loadCellColliders).toHaveBeenCalledWith(400, 400);
    });

    it('reload drops every loaded cell and re-streams it on the next update', async () => {
      const adapter = stubAdapter();
      const physics = stubPhysics();
      const system = new CollisionStreamingSystem(adapter, physics, () => [125, 125, 0] as Vec3, config(100));

      system.update();
      await flush();
      expect(adapter.loadCellColliders).toHaveBeenCalledTimes(1);

      system.reload(); // clutter knobs changed — physics must match the new rendered set
      expect(physics.removeBodies).toHaveBeenCalledWith([0]);

      system.update();
      await flush();
      expect(adapter.loadCellColliders).toHaveBeenCalledTimes(2); // same cell rebuilt
    });
  });
});
