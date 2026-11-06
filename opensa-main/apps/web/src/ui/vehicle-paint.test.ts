import { BoxGeometry, Group, Material, Mesh, MeshStandardMaterial } from 'three';
import { describe, expect, it, vi } from 'vitest';

import { copyVehiclePaint, createLatestOnlyRunner, vehicleMaterials } from './vehicle-paint';

function car(...colours: number[][]): Group {
  const root = new Group();
  for (const row of colours) {
    const mesh = new Mesh(
      new BoxGeometry(),
      row.map((hex) => new MeshStandardMaterial({ color: hex })),
    );
    root.add(mesh);
  }

  return root;
}

const hexes = (root: Group): number[] => vehicleMaterials(root).map((m) => (m as MeshStandardMaterial).color.getHex());

const deferred = (): { promise: Promise<void>; reject: (e: unknown) => void; resolve: () => void } => {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, reject, resolve };
};

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
}

describe('vehicle paint helpers', () => {
  describe('negative cases', () => {
    it('leaves the target untouched and reports both counts when the material counts differ', () => {
      const target = car([0x111111, 0x222222]);
      const source = car([0xff0000], [0x00ff00], [0x0000ff]);
      const onMismatch = vi.fn();

      const copied = copyVehiclePaint(target, source, onMismatch);

      expect(copied).toBe(false);
      expect(hexes(target)).toEqual([0x111111, 0x222222]);
      expect(onMismatch).toHaveBeenCalledWith(2, 3);
    });

    it('copies nothing between an empty car and a painted one', () => {
      expect(copyVehiclePaint(new Group(), car([0xff0000]))).toBe(false);
    });

    it('skips materials that carry no colour without throwing', () => {
      const target = new Group();
      target.add(new Mesh(new BoxGeometry(), [new Material(), new MeshStandardMaterial({ color: 0x010101 })]));
      const source = new Group();
      source.add(new Mesh(new BoxGeometry(), [new Material(), new MeshStandardMaterial({ color: 0x020202 })]));

      expect(copyVehiclePaint(target, source)).toBe(true);
      expect((vehicleMaterials(target)[1] as MeshStandardMaterial).color.getHex()).toBe(0x020202);
    });

    it('reports a rejected task, keeps the runner usable and never overlaps tasks', async () => {
      const first = deferred();
      const seen: number[] = [];
      const onError = vi.fn();
      const runner = createLatestOnlyRunner<number>((value) => {
        seen.push(value);

        return value === 1 ? first.promise : Promise.resolve();
      }, onError);

      runner.request(1);
      runner.request(2);
      expect(seen).toEqual([1]);
      first.reject(new Error('boom'));
      await settle();
      expect(onError).toHaveBeenCalledTimes(1);
      expect(seen).toEqual([1, 2]);

      runner.request(3);
      await settle();
      expect(seen).toEqual([1, 2, 3]);
    });

    it('does not re-run anything when no request arrived during a task', async () => {
      const task = vi.fn(() => Promise.resolve());
      const runner = createLatestOnlyRunner<number>(task);

      runner.request(1);
      await settle();

      expect(task).toHaveBeenCalledTimes(1);
    });
  });

  describe('positive cases', () => {
    it('flattens meshes and material arrays in traversal order', () => {
      const root = car([0xaa0000, 0xbb0000], [0xcc0000]);

      expect(hexes(root)).toEqual([0xaa0000, 0xbb0000, 0xcc0000]);
    });

    it('copies the paint of an identically structured car onto the live one', () => {
      const target = car([0x111111, 0x222222], [0x333333]);
      const source = car([0xff0000, 0x00ff00], [0x0000ff]);

      expect(copyVehiclePaint(target, source)).toBe(true);
      expect(hexes(target)).toEqual([0xff0000, 0x00ff00, 0x0000ff]);
      expect(hexes(source)).toEqual([0xff0000, 0x00ff00, 0x0000ff]);
    });

    it('coalesces requests made during a task to the newest value', async () => {
      const first = deferred();
      const seen: number[] = [];
      const runner = createLatestOnlyRunner<number>((value) => {
        seen.push(value);

        return value === 1 ? first.promise : Promise.resolve();
      });

      runner.request(1);
      runner.request(2);
      runner.request(3);
      runner.request(4);
      first.resolve();
      await settle();

      expect(seen).toEqual([1, 4]);
    });
  });
});
