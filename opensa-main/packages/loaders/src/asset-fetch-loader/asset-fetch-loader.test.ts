import { zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AssetSink, Manifest } from '../types';

import { buildZipEntryIndex } from '../../../../scripts/game-build/entry-index';
import { AssetFetchLoader } from './asset-fetch-loader';
import { entryCacheUrl } from './entry-range';

const zip = zipSync({
  'car.dff': new TextEncoder().encode('native car'.repeat(80)),
  'other.dff': new TextEncoder().encode('unused'),
});
const manifest: Manifest = {
  chunks: {
    audio: [],
    data: [],
    models: [{ bytes: zip.length, cached: true, entries: 2, file: 'models-abc.zip', hash: 'abc' }],
    others: [],
    textures: [],
  },
  entries: buildZipEntryIndex(zip, 'models-abc.zip'),
  game: 'test',
  version: 'test-1',
};

function setup(mode: 'bad-crc' | 'bad-range' | 'fail-once' | 'full' | 'range' = 'range'): {
  files: Map<string, Uint8Array>;
  loader: AssetFetchLoader;
  requests: string[];
} {
  const files = new Map<string, Uint8Array>();
  const sink: AssetSink = {
    addChunk: vi.fn(),
    addFiles: (_id, entries) => {
      for (const [name, bytes] of entries) files.set(name, bytes);
    },
    setCatalog: vi.fn(),
  };
  const requests: string[] = [];
  let failed = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options?: RequestInit) => {
      await Promise.resolve();
      if (url.endsWith('manifest.json')) return new Response(JSON.stringify(manifest));
      const header = (options?.headers as Record<string, string> | undefined)?.Range;
      requests.push(header ?? 'full');
      if (mode === 'fail-once' && !failed) {
        failed = true;

        return new Response('', { status: 503 });
      }
      if (mode === 'full' || !header) return new Response(zip.slice());
      const [start, stop] = header.slice(6).split('-').map(Number);
      const bytes = zip.slice(start, stop + 1);
      if (mode === 'bad-crc') bytes[bytes.length - 1] ^= 255;

      return new Response(bytes, {
        headers: { 'Content-Range': mode === 'bad-range' ? 'bytes 1-2/3' : `bytes ${start}-${stop}/${zip.length}` },
        status: 206,
      });
    }),
  );

  return { files, loader: new AssetFetchLoader({ manifestUrl: 'http://host/manifest.json', sink }), requests };
}

afterEach(() => vi.unstubAllGlobals());

function memoryCache(entries: Map<string, Uint8Array>): void {
  vi.stubGlobal('caches', {
    delete: () => Promise.resolve(true),
    open: () =>
      Promise.resolve({
        delete: (url: string) => Promise.resolve(entries.delete(url)),
        keys: () => Promise.resolve([...entries.keys()].map((url) => new Request(url))),
        match: (url: string) => Promise.resolve(entries.has(url) ? new Response(entries.get(url)!.slice()) : undefined),
        put: async (url: string, response: Response) => {
          entries.set(url, new Uint8Array(await response.arrayBuffer()));
        },
      }),
  });
}

describe('AssetFetchLoader demand loading', () => {
  describe('negative cases', () => {
    it('evicts corrupted cached bytes and permits a clean subsequent retry', async () => {
      const entry = manifest.entries!['car.dff'];
      const cacheUrl = entryCacheUrl('http://host/models-abc.zip', 'car.dff');
      const entries = new Map([[cacheUrl, new Uint8Array(entry.bytes)]]);
      memoryCache(entries);
      const { files, loader, requests } = setup();
      await expect(loader.ensure(['car.dff'])).rejects.toThrow();
      expect(entries.has(cacheUrl)).toBe(false);
      expect(files.size).toBe(0);
      expect(requests.length).toBe(0);
      await loader.ensure(['car.dff']);
      expect(files.has('car.dff')).toBe(true);
      expect(entries.has(cacheUrl)).toBe(true);
      expect(requests.length).toBe(1);
    });

    it('rejects absent entries before any asset request', async () => {
      const { loader, requests } = setup();
      await loader.init();
      await expect(loader.ensure(['missing.dff'])).rejects.toThrow('not in the packed catalog');
      expect(requests).toEqual([]);
    });

    it('rejects a mismatched server range without publishing bytes', async () => {
      const { files, loader } = setup('bad-range');
      await expect(loader.ensure(['car.dff'])).rejects.toThrow('Content-Range');
      expect(files.size).toBe(0);
    });

    it('does not publish corrupt compressed entry bytes', async () => {
      const { files, loader } = setup('bad-crc');
      await expect(loader.ensure(['car.dff'])).rejects.toThrow();
      expect(files.size).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('limits overlapping ensure calls with a shared queue', async () => {
      const source = Object.fromEntries(
        Array.from({ length: 7 }, (_, index) => [`car${index}.dff`, new Uint8Array([index])]),
      );
      const pack = zipSync(source);
      const indexed: Manifest = {
        ...manifest,
        chunks: { ...manifest.chunks, models: [{ ...manifest.chunks.models[0], bytes: pack.length, entries: 7 }] },
        entries: buildZipEntryIndex(pack, 'models-abc.zip'),
      };
      let active = 0;
      let peak = 0;
      const unblock: (() => void)[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, options?: RequestInit) => {
          if (url.endsWith('manifest.json')) return new Response(JSON.stringify(indexed));
          active += 1;
          peak = Math.max(peak, active);
          await new Promise<void>((resolve) => unblock.push(resolve));
          const [start, stop] = (options!.headers as Record<string, string>).Range.slice(6).split('-').map(Number);
          active -= 1;

          return new Response(pack.slice(start, stop + 1), { status: 206 });
        }),
      );
      const loader = new AssetFetchLoader({ concurrency: 2, manifestUrl: 'http://host/manifest.json' });
      await loader.init();
      const done = Promise.all([
        loader.ensure(['car0.dff', 'car1.dff', 'car2.dff', 'car3.dff']),
        loader.ensure(['car2.dff', 'car4.dff', 'car5.dff', 'car6.dff']),
      ]);
      for (let turn = 0; turn < 30; turn += 1) {
        for (const release of unblock.splice(0)) release();
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      await done;
      expect(peak).toBe(2);
      expect(loader.demandStats.rangeRequests).toBe(7);
    });

    it('reuses verified cached ranges across loader instances', async () => {
      const entries = new Map<string, Uint8Array>();
      memoryCache(entries);
      const first = setup();
      await first.loader.ensure(['car.dff']);
      const second = setup();
      await second.loader.ensure(['car.dff']);
      expect(second.requests).toEqual([]);
      expect(second.loader.demandStats.cacheHits).toBe(1);
      expect(second.files.has('car.dff')).toBe(true);
    });

    it('deduplicates concurrent whole chunk fallback responses', async () => {
      const { loader } = setup('full');
      await loader.init();
      await Promise.all([loader.ensure(['car.dff']), loader.ensure(['other.dff'])]);
      expect(loader.demandStats.fallbackChunks).toBe(1);
      expect(loader.demandStats.downloadedBytes).toBe(zip.length);
      expect(loader.demandStats.residentEntries).toBe(2);
    });

    it('requests one exact range for concurrent and repeated requests without fetching unused files', async () => {
      const { files, loader, requests } = setup();
      await loader.init();
      expect(requests).toEqual([]);
      await Promise.all([loader.ensure(['car.dff']), loader.ensure(['car.dff'])]);
      await loader.ensure(['car.dff']);
      const entry = manifest.entries!['car.dff'];
      expect(requests).toEqual([`bytes=${entry.offset}-${entry.offset + entry.bytes - 1}`]);
      expect([...files.keys()]).toEqual(['car.dff']);
      expect(new TextDecoder().decode(files.get('car.dff'))).toBe('native car'.repeat(80));
      expect(loader.demandStats).toMatchObject({ downloadedBytes: entry.bytes, rangeRequests: 1, residentEntries: 1 });
    });

    it('allows retry after a network failure', async () => {
      const { files, loader, requests } = setup('fail-once');
      await expect(loader.ensure(['car.dff'])).rejects.toThrow('503');
      await loader.ensure(['car.dff']);
      expect(requests.length).toBe(2);
      expect(files.has('car.dff')).toBe(true);
    });

    it('supports hosts ignoring Range via an explicit full chunk fallback', async () => {
      const { loader, requests } = setup('full');
      await loader.ensure(['car.dff']);
      await loader.ensure(['other.dff']);
      expect(requests.length).toBe(1);
      expect(loader.demandStats).toMatchObject({ downloadedBytes: zip.length, fallbackChunks: 1, residentEntries: 2 });
    });
  });
});
