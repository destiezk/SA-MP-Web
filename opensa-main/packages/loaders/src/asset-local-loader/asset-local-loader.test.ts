import { describe, expect, it, vi } from 'vitest';

import type { ProgressSnapshot } from '../types';
import type { AssetLocalLoaderConfig, AssetLocalLoaderDeps, LocalLoaderSink } from './asset-local-loader';
import type { InstallSource } from './build-vfs';

import { AssetLocalLoader } from './asset-local-loader';
import { InstallIncompleteError } from './install-report';
import { baseGta3Names, fakeArchive, fakeInstall } from './test-utils';

type AddFiles = LocalLoaderSink['addFiles'];

const DIR = { name: 'gta-sa' } as unknown as FileSystemDirectoryHandle;

/** Deps wired to a fake install (prompt → DIR, nothing remembered); override per test. */
function deps(source: InstallSource, overrides: Partial<AssetLocalLoaderDeps> = {}): AssetLocalLoaderDeps {
  return {
    acquireDir: () => Promise.resolve(DIR),
    openSource: () => Promise.resolve(source),
    restoreDir: () => Promise.resolve({ handle: null, ready: false }),
    ...overrides,
  };
}

function make(
  config: Partial<AssetLocalLoaderConfig> = {},
  source: InstallSource = fakeInstall(),
  overrides: Partial<AssetLocalLoaderDeps> = {},
): AssetLocalLoader {
  return new AssetLocalLoader(
    { game: 'gta-sa', version: '1.0.0', warn: () => undefined, ...config },
    deps(source, overrides),
  );
}

async function ready(...args: Parameters<typeof make>): Promise<AssetLocalLoader> {
  const loader = make(...args);
  await loader.prepare();

  return loader;
}

/** A GTA3 archive with real payload sizes so size/peak accounting is observable. */
function sizedGta3(extra: Record<string, number> = {}): ReturnType<typeof fakeArchive> {
  const files: Record<string, Uint8Array> = {};
  for (const name of baseGta3Names()) files[name] = new Uint8Array([1]);
  for (const [name, size] of Object.entries(extra)) files[name] = new Uint8Array(size).fill(7);

  return fakeArchive(files);
}

describe('AssetLocalLoader', () => {
  describe('negative cases', () => {
    it('init throws when no folder was prepared/restored', async () => {
      await expect(make().init()).rejects.toThrow(/folder not selected/i);
    });

    it('prepare forgets the stored handle when the prompt is rejected', async () => {
      const local = make({}, fakeInstall(), { acquireDir: () => Promise.reject(new Error('AbortError')) });

      await expect(local.prepare()).rejects.toThrow(/AbortError/);
    });

    it('init refuses an incomplete install, naming what is missing, and registers nothing with the VFS', async () => {
      const setCatalog = vi.fn();
      const local = await ready(
        { sink: { addFiles: vi.fn(), setCatalog } },
        fakeInstall({ loose: { 'data/peds.ide': null } }),
      );

      await expect(local.init()).rejects.toThrow(InstallIncompleteError);
      await expect(local.init()).rejects.toThrow(/data\/peds\.ide/);
      expect(setCatalog).not.toHaveBeenCalled();
    });

    it('init fails when the configured main character skin has no model in the install', async () => {
      const names = baseGta3Names().filter((name) => name !== 'bmypol1.dff');
      const local = await ready({ peds: ['bmypol1'] }, fakeInstall({ gta3: fakeArchive(names) }));

      await expect(local.init()).rejects.toThrow(/ped "bmypol1": bmypol1\.dff/);
    });

    it('init fails when a configured vehicle is not defined in vehicles.ide', async () => {
      const local = await ready({ vehicles: ['admiral', 'nosuchcar'] });

      await expect(local.init()).rejects.toThrow(/vehicle "nosuchcar" is not defined/);
    });

    it('init reports (not hides) a missing non-configured vehicle: warn + coverage, but boot continues', async () => {
      const warn = vi.fn();
      const names = baseGta3Names().filter((name) => name !== 'comet.dff');
      const local = await ready({ vehicles: ['admiral'], warn }, fakeInstall({ gta3: fakeArchive(names) }));
      await local.init();

      expect(local.coverage?.vehicles.missing).toEqual([{ id: 401, missing: ['comet.dff'], name: 'comet' }]);
      expect(warn).toHaveBeenCalledOnce();
      expect(String(warn.mock.calls[0][0])).toContain('missing vehicle comet (id 401): comet.dff');
    });

    it('ensure rejects a name that is not in the catalog without reading anything', async () => {
      const source = fakeInstall();
      const local = await ready({}, source);
      await local.init();

      await expect(local.ensure(['nosuchskin.dff'])).rejects.toThrow(
        /not in the local install catalog: nosuchskin\.dff/,
      );
      expect(local.stats.filesRead).toBe(source.reads.length); // only the init-time IDE/DAT reads
    });

    it('ensure delivers what it could read, then fails naming the entry that vanished from the archive', async () => {
      const gta3 = sizedGta3({ 'a.dff': 4, 'b.dff': 4 });
      const original = gta3.read.bind(gta3);
      gta3.read = (name): ReturnType<typeof original> => (name === 'b.dff' ? Promise.resolve(null) : original(name));
      const addFiles = vi.fn<AddFiles>();
      const local = await ready({ sink: { addFiles } }, fakeInstall({ gta3 }));
      await local.init();

      await expect(local.ensure(['a.dff', 'b.dff'])).rejects.toThrow(/b\.dff/);
      expect([...addFiles.mock.calls[0][1]].map(([name]) => name)).toEqual(['a.dff']);
      expect(local.stats.residentFiles).toBe(1);
    });

    it('does not cache a failed read: a later ensure retries it', async () => {
      const gta3 = sizedGta3({ 'a.dff': 4 });
      const original = gta3.read.bind(gta3);
      let fail = true;
      gta3.read = (name): ReturnType<typeof original> =>
        fail && name === 'a.dff' ? Promise.resolve(null) : original(name);
      const local = await ready({ sink: { addFiles: vi.fn() } }, fakeInstall({ gta3 }));
      await local.init();
      await expect(local.ensure(['a.dff'])).rejects.toThrow();
      fail = false;

      await expect(local.ensure(['a.dff'])).resolves.toBeUndefined();
    });
  });

  describe('positive cases', () => {
    it('init synthesises an indexed manifest covering EVERY catalog file, not just map-placed ones', async () => {
      const gta3 = sizedGta3({ 'unplaced_skin.dff': 10, 'unplaced_skin.txd': 20 });
      const local = await ready({}, fakeInstall({ gta3 }));
      const manifest = await local.init();

      expect(manifest.game).toBe('gta-sa');
      expect(manifest.entries?.['unplaced_skin.dff']).toMatchObject({ bytes: 10 });
      expect(manifest.entries?.['unplaced_skin.txd']).toMatchObject({ bytes: 20 });
      expect(manifest.entries).toHaveProperty(['cj/head.dff']);
      expect(manifest.entries).toHaveProperty(['data/gta.dat']);
      expect(manifest.chunks.textures[0].entries).toBeGreaterThanOrEqual(2);
    });

    it('init registers the whole catalog with the sink, wired to ensure', async () => {
      const setCatalog = vi.fn<NonNullable<LocalLoaderSink['setCatalog']>>();
      const addFiles = vi.fn<AddFiles>();
      const local = await ready({ sink: { addFiles, setCatalog } }, fakeInstall({ gta3: sizedGta3({ 'zz.dff': 3 }) }));
      await local.init();

      const [names, ensure] = setCatalog.mock.calls[0];
      expect(names).toContain('zz.dff');
      await ensure(['zz.dff']);
      expect(addFiles).toHaveBeenCalledOnce();
    });

    it('ensure reads an arbitrary IMG model on demand and caches it (second ensure reads nothing)', async () => {
      const gta3 = sizedGta3({ 'skin_299.dff': 1000 });
      const read = vi.spyOn(gta3, 'read');
      const addFiles = vi.fn<AddFiles>();
      const local = await ready({ sink: { addFiles } }, fakeInstall({ gta3 }));
      await local.init();

      await local.ensure(['skin_299.dff']);
      await local.ensure(['skin_299.dff']);

      expect(read).toHaveBeenCalledTimes(1);
      expect(addFiles).toHaveBeenCalledOnce();
      const [name, bytes] = [...addFiles.mock.calls[0][1]][0];
      expect(name).toBe('skin_299.dff');
      expect(bytes.length).toBe(1000);
    });

    it('does not read gta3 entries nobody asked for (lazy), only IDE/DAT metadata at init', async () => {
      const gta3 = sizedGta3({ 'big.dff': 5000 });
      const read = vi.spyOn(gta3, 'read');
      const local = await ready({}, fakeInstall({ gta3 }));
      await local.init();

      expect(read).not.toHaveBeenCalled();
      expect(local.stats.residentBytes).toBe(0);
    });

    it('shares one read between overlapping ensure calls for the same file', async () => {
      const gta3 = sizedGta3({ 'shared.dff': 10 });
      const read = vi.spyOn(gta3, 'read');
      const local = await ready({ sink: { addFiles: vi.fn() } }, fakeInstall({ gta3 }));
      await local.init();

      await Promise.all([local.ensure(['shared.dff']), local.ensure(['shared.dff'])]);

      expect(read).toHaveBeenCalledTimes(1);
      expect(local.stats.residentFiles).toBe(1);
      expect(local.stats.residentBytes).toBe(10);
    });

    it('bounds the transient peak: a big request is flushed in batches of about flushBytes', async () => {
      const files = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`m${index}.dff`, 1000]));
      const addFiles = vi.fn<AddFiles>();
      const local = await ready(
        { flushBytes: 3000, maxConcurrent: 2, maxInFlightBytes: 3000, sink: { addFiles } },
        fakeInstall({ gta3: sizedGta3(files) }),
      );
      await local.init();
      await local.ensure(Object.keys(files));

      const batchBytes = addFiles.mock.calls.map((call) =>
        [...call[1]].reduce((sum, [, bytes]) => sum + bytes.length, 0),
      );
      expect(Math.max(...batchBytes)).toBeLessThanOrEqual(3000);
      expect(batchBytes.length).toBeGreaterThanOrEqual(7);
      expect(local.stats.residentBytes).toBe(20_000);
      expect(local.stats.peakResidentBytes).toBeLessThanOrEqual(20_000 + 3000);
      expect(local.stats.peakResidentBytes).toBeGreaterThanOrEqual(20_000);
    });

    it('counts volume: bytesRead / filesRead include init metadata reads and ensured files', async () => {
      const local = await ready({ sink: { addFiles: vi.fn() } }, fakeInstall({ gta3: sizedGta3({ 'k.dff': 50 }) }));
      await local.init();
      const afterInit = local.stats;
      await local.ensure(['k.dff']);

      expect(afterInit.filesRead).toBeGreaterThanOrEqual(3); // peds.ide, vehicles.ide, default.ide
      expect(afterInit.bytesRead).toBeGreaterThan(0);
      expect(local.stats.filesRead).toBe(afterInit.filesRead + 1);
      expect(local.stats.bytesRead).toBe(afterInit.bytesRead + 50);
      expect(local.stats.ensureCalls).toBe(1);
    });

    it('records prepare/init/load timings from the injected clock', async () => {
      let t = 0;
      const local = make(
        { now: () => (t += 10), sink: { addFiles: vi.fn() } },
        fakeInstall({ gta3: sizedGta3({ 'k.dff': 5 }) }),
      );
      expect(local.stats.prepareMs).toBeNull();
      await local.prepare();
      await local.init();
      await local.ensure(['k.dff']);

      expect(local.stats.prepareMs).toBeGreaterThan(0);
      expect(local.stats.initMs).toBeGreaterThan(0);
      expect(local.stats.loadMs).toBeGreaterThan(0);
    });

    it('restore makes the loader ready (no prompt) when the remembered folder is already granted', async () => {
      const acquireDir = vi.fn(() => Promise.reject(new Error('should not prompt')));
      const local = make({}, fakeInstall(), {
        acquireDir,
        restoreDir: () => Promise.resolve({ handle: DIR, ready: true }),
      });
      await local.restore();

      await expect(local.init()).resolves.toBeDefined();
      expect(acquireDir).not.toHaveBeenCalled();
    });

    it('load(groups) ingests the catalog files of those groups with progress reaching 100%', async () => {
      const addFiles = vi.fn<AddFiles>();
      const local = await ready({ sink: { addFiles } }, fakeInstall());
      const snapshots: ProgressSnapshot[] = [];
      local.events.on('progress', (snapshot) => snapshots.push(snapshot));
      await local.load(['data']);

      const names = addFiles.mock.calls.flatMap((call) => [...call[1]].map(([name]) => name));
      expect(names).toContain('data/gta.dat');
      expect(names.every((name) => name.startsWith('data/'))).toBe(true);
      const last = snapshots[snapshots.length - 1];
      expect(last.loadedBytes).toBe(last.totalBytes);
    });

    it('prepare resolves the directory once (idempotent)', async () => {
      const acquireDir = vi.fn(() => Promise.resolve(DIR));
      const local = make({}, fakeInstall(), { acquireDir });
      await local.prepare();
      await local.prepare();

      expect(acquireDir).toHaveBeenCalledOnce();
    });
  });
});
