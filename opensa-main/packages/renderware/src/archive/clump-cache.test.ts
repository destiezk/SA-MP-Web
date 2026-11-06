import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RWClump } from '../parsers/binary/types';
import type { ImgArchive } from './img-archive';

import { assetCacheStats, clumpBytes, DEFAULT_CLUMP_CACHE_BYTES, getClump, setClumpCacheBudget } from './asset-cache';

const parsed: string[] = [];

vi.mock('../parsers/binary/dff', () => ({
  // The "file" is its size in bytes: the parsed clump carries that many bytes of positions.
  parseDff: (buffer: ArrayBuffer): RWClump => {
    parsed.push(String(buffer.byteLength));

    return {
      atomics: [],
      frames: [],
      geometries: [
        {
          flags: 0,
          lights: [],
          materials: [],
          nightColors: null,
          normals: null,
          numUVLayers: 0,
          positions: new Float32Array(buffer.byteLength / 4),
          prelitColors: null,
          triangles: [],
          uvLayers: [],
        },
      ],
    };
  },
}));

function archive(sizes: Record<string, number>): ImgArchive {
  return { get: (name: string) => (name in sizes ? new ArrayBuffer(sizes[name]) : null) } as unknown as ImgArchive;
}

describe('clump cache budget', () => {
  beforeEach(() => {
    setClumpCacheBudget(DEFAULT_CLUMP_CACHE_BYTES);
    setClumpCacheBudget(0); // drop everything left by earlier tests, then restore below
    setClumpCacheBudget(DEFAULT_CLUMP_CACHE_BYTES);
    parsed.length = 0;
  });

  describe('negative cases', () => {
    it('does not keep more estimated bytes than the budget while many models are requested', () => {
      setClumpCacheBudget(10_000);
      const evictionsBefore = assetCacheStats().clump.evictions;
      const files: Record<string, number> = {};
      for (let index = 0; index < 100; index++) files[`m${index}.dff`] = 4000;
      const img = archive(files);

      for (let index = 0; index < 100; index++) getClump(img, `m${index}`);

      const { clump } = assetCacheStats();
      expect(clump.bytes).toBeLessThanOrEqual(10_000);
      expect(clump.evictions - evictionsBefore).toBeGreaterThan(90);
    });

    it('does not return a stale or wrong clump after eviction: a re-request re-parses the same bytes', () => {
      setClumpCacheBudget(5000);
      const img = archive({ 'x1.dff': 4000, 'x2.dff': 4000 });
      const first = getClump(img, 'x1');
      getClump(img, 'x2');

      const again = getClump(img, 'x1');

      expect(again).not.toBe(first);
      expect(clumpBytes(again)).toBe(clumpBytes(first));
      expect(parsed).toEqual(['4000', '4000', '4000']);
    });

    it('does not parse a model twice while it stays within the budget', () => {
      const img = archive({ 'once.dff': 4000 });
      const first = getClump(img, 'once');

      expect(getClump(img, 'once')).toBe(first);
      expect(getClump(img, 'ONCE')).toBe(first); // names are case-insensitive
      expect(parsed).toHaveLength(1);
    });

    it('does not evict a model the archive does not contain: it stays cached as an empty clump', () => {
      setClumpCacheBudget(5000);
      const img = archive({ 'f1.dff': 4000, 'f2.dff': 4000, 'f3.dff': 4000 });
      const empty = getClump(img, 'missing');

      for (const name of ['f1', 'f2', 'f3']) getClump(img, name);

      expect(empty.geometries).toEqual([]);
      expect(getClump(img, 'missing')).toBe(empty);
    });
  });

  describe('positive cases', () => {
    it('keeps the recently used models and drops the least recently used', () => {
      setClumpCacheBudget(14_000); // two clumps of 6,500 estimated bytes fit, three do not
      const img = archive({ 'y1.dff': 4000, 'y2.dff': 4000, 'y3.dff': 4000 });
      getClump(img, 'y1');
      getClump(img, 'y2');
      getClump(img, 'y1'); // refresh a
      getClump(img, 'y3'); // evicts b
      parsed.length = 0;

      getClump(img, 'y1');
      expect(parsed).toEqual([]);
      getClump(img, 'y2');
      expect(parsed).toEqual(['4000']);
    });

    it('charges materials, frames and atomics as well as the typed arrays (the old estimate ignored them, 0.74x of the measured size)', () => {
      const geometry = {
        flags: 0,
        lights: [],
        materials: [{}, {}] as unknown as RWClump['geometries'][number]['materials'],
        nightColors: null,
        normals: null,
        numUVLayers: 0,
        positions: new Float32Array(3),
        prelitColors: null,
        triangles: [],
        uvLayers: [],
      };
      const clump: RWClump = {
        atomics: [{}] as unknown as RWClump['atomics'],
        frames: [{}, {}] as unknown as RWClump['frames'],
        geometries: [geometry],
      };

      expect(clumpBytes(clump)).toBe(2000 + 3 * 200 + 500 + 2 * 300 + 12);
    });

    it('charges nothing for a clump without geometry (a model the archive lacks)', () => {
      expect(clumpBytes({ atomics: [], frames: [], geometries: [] })).toBe(0);
    });

    it('estimates typed-array bytes plus the calibrated per-object overhead (64 per triangle, 500 per geometry, 2000 per clump)', () => {
      const clump: RWClump = {
        atomics: [],
        frames: [],
        geometries: [
          {
            flags: 0,
            lights: [],
            materials: [],
            nightColors: new Uint8Array(8),
            normals: new Float32Array(3),
            numUVLayers: 1,
            positions: new Float32Array(3),
            prelitColors: new Uint8Array(4),
            triangles: [{ a: 0, b: 1, c: 2, materialIndex: 0 }],
            uvLayers: [new Float32Array(2)],
          },
        ],
      };

      expect(clumpBytes(clump)).toBe(12 + 12 + 4 + 8 + 8 + 64 + 500 + 2000);
    });
  });
});
