import { describe, expect, it, vi } from 'vitest';

import { createVehicleModelLoads } from './vehicle-model-loads';

describe('vehicle model load failure gate', () => {
  describe('negative cases', () => {
    it('catches an unavailable model and suppresses repeated frame-driven requests and warnings', async () => {
      const warn = vi.fn();
      const loads = createVehicleModelLoads(warn);
      const spawn = vi
        .fn<() => Promise<{ despawn: () => void }>>()
        .mockRejectedValue(new Error('asset not found vehicles/mesa.dff'));
      for (let frame = 0; frame < 120; frame++) expect(await loads.load('mesa', spawn)).toBeNull();
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(loads.failed('mesa')).toBe(true);
    });

    it('disposes a stale successful model instead of seating it in a replacement session', async () => {
      const loads = createVehicleModelLoads(vi.fn());
      const spawned = { despawn: vi.fn() };
      let resolveSpawn: ((value: typeof spawned) => void) | undefined;
      const pending = loads.load(
        'admiral',
        () =>
          new Promise<typeof spawned>((resolve) => {
            resolveSpawn = resolve;
          }),
      );
      loads.reset();
      resolveSpawn?.(spawned);
      expect(await pending).toBeNull();
      expect(spawned.despawn).toHaveBeenCalledTimes(1);
    });

    it('does not let a previous session rejection poison the same model in a new session', async () => {
      const warn = vi.fn();
      const loads = createVehicleModelLoads(warn);
      let rejectSpawn: ((error: Error) => void) | undefined;
      const pending = loads.load(
        'mesa',
        () =>
          new Promise<{ despawn: () => void }>((_resolve, reject) => {
            rejectSpawn = reject;
          }),
      );
      loads.reset();
      rejectSpawn?.(new Error('stale failure'));
      expect(await pending).toBeNull();
      expect(loads.failed('mesa')).toBe(false);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('positive cases', () => {
    it('allows a different model immediately and retries a failed model after lifecycle reset', async () => {
      const loads = createVehicleModelLoads(vi.fn());
      const spawned = { despawn: vi.fn() };
      const spawn = vi
        .fn<() => Promise<typeof spawned>>()
        .mockRejectedValueOnce(new Error('missing mesa'))
        .mockResolvedValue(spawned);
      expect(await loads.load('mesa', spawn)).toBeNull();
      expect(await loads.load('admiral', spawn)).toBe(spawned);
      loads.reset();
      expect(await loads.load('mesa', spawn)).toBe(spawned);
      expect(spawn).toHaveBeenCalledTimes(3);
    });
  });
});
