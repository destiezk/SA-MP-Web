import { describe, expect, it, vi } from 'vitest';

import type { ObjectModelSources } from '../server-world/object-model-loader';

import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';
import { createObjectCollisionLoader } from './gta-sa-object-collision';

/** Minimal authored COL2 with a box. Wire fields are explicit, independent of production codecs. */
function col(name: string, top: number): ArrayBuffer {
  const buffer = new ArrayBuffer(132);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  bytes.set(new TextEncoder().encode('COL2'));
  view.setUint32(4, 124, true);
  bytes.set(new TextEncoder().encode(name), 8);
  view.setUint16(8 + 66, 1, true); // box count (body +64 sphere count +2)
  view.setUint32(8 + 80, 100, true); // box bytes at body +96, offset is relative to size field
  [-2, -3, 0, 2, 3, top].forEach((value, i) => view.setFloat32(104 + i * 4, value, true));

  return buffer;
}

function sources(files: Record<string, ArrayBuffer | string>): ObjectModelSources {
  return {
    get: (name) =>
      typeof files[name] === 'string' ? new TextEncoder().encode(files[name]).buffer : (files[name] ?? null),
    getText: (name) => (typeof files[name] === 'string' ? files[name] : null),
    names: Object.keys(files),
  };
}

const EMPTY_DFF = new Uint32Array([16, 16, 0, 1, 4, 0, 0]).buffer;

const ide = (id: number, name: string): string => `objs\n${id}, ${name}, texture, 1, 100, 0\nend`;

describe('GTA numeric object collision loader', () => {
  describe('negative cases', () => {
    it('allows an explicit retry after a genuine collision metadata transfer rejection', async () => {
      const data = sources({
        'objects.col': col('platform', 1.5),
        'objects.ide': ide(7, 'platform'),
        'platform.dff': EMPTY_DFF,
      });
      const ensure = vi
        .fn<(names: readonly string[]) => Promise<void>>()
        .mockRejectedValueOnce(new Error('temporary collision transfer failure'))
        .mockResolvedValue(undefined);
      const load = createObjectCollisionLoader({ ...data, ensure });
      const first = load(7);
      expect(load(7)).toBe(first);
      await expect(first).rejects.toThrow('temporary collision transfer failure');
      const retry = load(7);
      expect(retry).not.toBe(first);
      expect(load(7)).toBe(retry);
      expect((await retry)?.shape.boxes[0].max[2]).toBe(1.5);
      expect(await load(7)).toBe(await retry);
      expect(ensure).toHaveBeenCalledTimes(3);
    });

    it('retries a rejected DFF transfer without forgetting successful collision metadata', async () => {
      const data = sources({
        'objects.col': col('platform', 1.5),
        'objects.ide': ide(7, 'platform'),
        'platform.dff': EMPTY_DFF,
      });
      const ensure = vi
        .fn<(names: readonly string[]) => Promise<void>>()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('temporary DFF transfer failure'))
        .mockResolvedValue(undefined);
      const load = createObjectCollisionLoader({ ...data, ensure });
      await expect(load(7)).rejects.toThrow('temporary DFF transfer failure');
      expect((await load(7))?.shape.boxes).toHaveLength(1);
      expect(ensure.mock.calls).toEqual([[['objects.col', 'objects.ide']], [['platform.dff']], [['platform.dff']]]);
    });

    it('never invents collision for undefined ids, missing DFFs or absent COL', async () => {
      const load = createObjectCollisionLoader(
        sources({
          'defined.ide': ide(7, 'missing'),
          'empty.ide': ide(8, 'withoutcol'),
          'ghost.col': col('missing', 1),
          'withoutcol.dff': EMPTY_DFF,
        }),
      );
      expect(await load(404)).toBeNull();
      expect(await load(7)).toBeNull();
      expect(await load(8)).toBeNull();
    });

    it('does not borrow a native model-name COL for a namespaced addon without its own collision', async () => {
      const load = createObjectCollisionLoader(
        sources({
          'native.col': col('shared', 9),
          'samp/samp.ide': ide(19000, 'shared'),
          'samp/shared.dff': EMPTY_DFF,
        }),
      );
      expect(await load(19000)).toBeNull();
    });

    it('ignores malformed libraries while retaining a later valid library', async () => {
      const load = createObjectCollisionLoader(
        sources({
          'broken.col': new ArrayBuffer(1),
          'objects.ide': ide(7, 'platform'),
          'platform.dff': EMPTY_DFF,
          'valid.col': col('platform', 1),
        }),
      );
      expect((await load(7))?.shape.boxes).toHaveLength(1);
    });
  });

  describe('positive cases', () => {
    it('keeps absent and authored empty models memoized instead of retrying them', async () => {
      const authored = col('decorative', 1);
      new DataView(authored).setUint16(8 + 66, 0, true);
      const ensure = vi.fn<(names: readonly string[]) => Promise<void>>().mockResolvedValue(undefined);
      const load = createObjectCollisionLoader({
        ...sources({
          'decorative.dff': EMPTY_DFF,
          'objects.col': authored,
          'objects.ide': ide(7, 'decorative'),
        }),
        ensure,
      });
      const absent = load(404);
      expect(await absent).toBeNull();
      expect(load(404)).toBe(absent);
      const empty = load(7);
      expect((await empty)?.shape.boxes).toHaveLength(0);
      expect(load(7)).toBe(empty);
      expect(ensure).toHaveBeenCalledTimes(2);
    });

    it('resolves native and addon objects with the same DFF name to independent authored COL libraries', async () => {
      const load = createObjectCollisionLoader(
        sources({
          'native.col': col('shared', 1),
          'objects.ide': ide(7, 'shared'),
          'samp/allsampcols.col': col('shared', 3),
          'samp/samp.ide': ide(19000, 'shared'),
          'samp/shared.dff': EMPTY_DFF,
          'shared.dff': EMPTY_DFF,
        }),
      );
      const native = await load(7);
      const addon = await load(19000);
      expect(native?.shape.boxes[0].max[2]).toBe(1);
      expect(addon?.shape.boxes[0].max[2]).toBe(3);
      expect(native?.transforms).toEqual([]);
      expect(await load(7)).toBe(native);
    });

    it('preserves an explicitly empty external COL instead of substituting DFF collision', async () => {
      const authored = col('decorative', 1);
      // Keep a valid zero-shape library header, with the authored empty model name.
      new DataView(authored).setUint16(8 + 66, 0, true);
      const load = createObjectCollisionLoader(
        sources({
          'samp/allsampcols.col': authored,
          'samp/decorative.dff': EMPTY_DFF,
          'samp/samp.ide': ide(19000, 'decorative'),
        }),
      );
      const result = await load(19000);
      expect(result).not.toBeNull();
      expect(result!.shape.boxes).toHaveLength(0);
      expect(result!.shape.spheres).toHaveLength(0);
      expect(result!.shape.indices).toHaveLength(0);
    });

    it('passes parsed authored COL into actual Rapier physical queries', async () => {
      const load = createObjectCollisionLoader(
        sources({
          'objects.col': col('platform', 1.5),
          'objects.ide': ide(7, 'platform'),
          'platform.dff': EMPTY_DFF,
        }),
      );
      const shape = (await load(7))!.shape;
      const physics = new PhysicsWorld(await initRapier());
      const handle = physics.createKinematicObjectCollider(shape, [10, 20, 30], [0, 0, 0, 1]);
      expect(handle).not.toBeNull();
      physics.step(1 / 60);
      expect(physics.raycast([10, 20, 35], [0, 0, -1], 10)?.point[2]).toBeCloseTo(31.5);
      expect(physics.raycast([15, 20, 35], [0, 0, -1], 10)).toBeNull();
      physics.dispose();
    });
  });
});
