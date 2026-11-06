import { expect, test } from '@playwright/test';

/**
 * E2E for the local loader (`packages/loaders/src/asset-local-loader/**`) running in a real browser: it serves a
 * raw GTA install (a fake File System Access directory tree built in-page) into the real {@link Vfs} — EVERY
 * archive entry is catalogued (not only map-placed models) and read on demand — and checks the result. The folder PICKER (`showDirectoryPicker`) is a native dialog Playwright can't drive,
 * so `acquireDir` is injected to return the fake root — but `browserInstallSource` (the directory walk + lazy
 * VER2 reader) and the whole selection/ingest pipeline run for real. Runs on the Vite origin so `import('/src/
 * ...')` resolves. IndexedDB handle persistence is unit-tested separately (real handles aren't synthesisable).
 */
const ALL = '/packages/loaders/src/asset-local-loader/asset-local-loader.ts';
const INSTALL = '/packages/loaders/src/asset-local-loader/install-source.ts';
const ARCHIVE = '/packages/renderware/src/archive/img-archive.ts';
const VFS = '/packages/vfs/src/vfs.ts';

const IDE = ['objs', '100, cj, cjtxd, 100, 0', '200, tree, treetxd, 80, 0', 'end'].join('\n');
const IPL = ['inst', '100, cj, 0, 0, 0, 0, 0, 0, 0, 1, 0', 'end'].join('\n');
const CJ_PLAYER = [
  'vest.dff',
  'head.dff',
  'hands.dff',
  'jeans.dff',
  'sneaker.dff',
  'torso.txd',
  'vest.txd',
  'head.txd',
  'jeansdenim.txd',
  'sneakerbincblk.txd',
];

test.describe('local loader', () => {
  test('catalogues a raw install (fake FSA tree) and serves any archive model on demand', async ({ page }) => {
    await page.goto('/');

    const result = await page.evaluate(
      async ({ all, archive, cjPlayer, ide, install, ipl, vfsModule }) => {
        interface FakeFile {
          arrayBuffer(): Promise<ArrayBuffer>;
          size: number;
          slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
        }
        interface FakeHandle {
          getFile?(): Promise<FakeFile>;
          kind: string;
          name: string;
          values?(): AsyncGenerator<FakeHandle>;
        }
        interface ArchiveModule {
          buildVer2Buffer(entries: { data: Uint8Array; name: string }[]): Uint8Array;
        }
        interface InstallModule {
          browserInstallSource(dir: FileSystemDirectoryHandle): Promise<unknown>;
        }
        interface LocalLoaderModule {
          AssetLocalLoader: new (
            config: { game: string; sink: unknown; version: string },
            deps: {
              acquireDir: (stored: FileSystemDirectoryHandle | null) => Promise<FileSystemDirectoryHandle>;
              openSource: (dir: FileSystemDirectoryHandle) => Promise<unknown>;
              restoreDir: () => Promise<{ handle: FileSystemDirectoryHandle | null; ready: boolean }>;
            },
          ) => { ensure(names: string[]): Promise<void>; init(): Promise<unknown>; prepare(): Promise<void> };
        }
        interface VfsModule {
          Vfs: new () => { get(name: string): ArrayBuffer | null; has(name: string): boolean; names: string[] };
        }

        const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
        const range = (bytes: Uint8Array, start: number, end: number): ArrayBuffer => bytes.slice(start, end).buffer;
        const fileFrom = (bytes: Uint8Array): FakeFile => ({
          arrayBuffer: () => Promise.resolve(range(bytes, 0, bytes.length)),
          size: bytes.length,
          slice: (start, end) => ({ arrayBuffer: () => Promise.resolve(range(bytes, start, end)) }),
        });
        const fileHandle = (name: string, bytes: Uint8Array): FakeHandle => ({
          getFile: () => Promise.resolve(fileFrom(bytes)),
          kind: 'file',
          name,
        });
        const dirHandle = (name: string, children: FakeHandle[]): FakeHandle => ({
          kind: 'directory',
          name,
          // eslint-disable-next-line @typescript-eslint/require-await -- async generator to match FSA's values()
          values: async function* (): AsyncGenerator<FakeHandle> {
            for (const child of children) {
              yield child;
            }
          },
        });

        const archiveMod = (await import(/* @vite-ignore */ archive)) as ArchiveModule;
        const installMod = (await import(/* @vite-ignore */ install)) as InstallModule;
        const localMod = (await import(/* @vite-ignore */ all)) as LocalLoaderModule;
        const vfsMod = (await import(/* @vite-ignore */ vfsModule)) as VfsModule;

        const gta3 = archiveMod.buildVer2Buffer([
          { data: new Uint8Array([1, 2, 3]), name: 'cj.dff' },
          { data: new Uint8Array([4, 5]), name: 'cjtxd.txd' },
          { data: new Uint8Array([6]), name: 'la.col' },
          { data: new Uint8Array([7]), name: 'tree.dff' }, // NOT placed on the map — must still be served
          { data: new Uint8Array([8]), name: 'player.dff' },
        ]);
        const player = archiveMod.buildVer2Buffer(cjPlayer.map((name) => ({ data: new Uint8Array([9]), name })));
        const root = dirHandle('gta-sa', [
          dirHandle('models', [
            fileHandle('gta3.img', gta3),
            fileHandle('gta_int.img', archiveMod.buildVer2Buffer([{ data: new Uint8Array([5]), name: 'int.dff' }])),
            fileHandle('player.img', player),
            fileHandle('hud.txd', enc('hud')),
            dirHandle('generic', [fileHandle('vehicle.txd', enc('veh'))]),
          ]),
          dirHandle('anim', [fileHandle('ped.ifp', enc('ifp')), fileHandle('cuts.img', enc('skipped'))]),
          dirHandle('data', [
            fileHandle('gta.dat', enc('')),
            fileHandle('carcols.dat', enc('')),
            fileHandle('default.ide', enc('')),
            fileHandle('handling.cfg', enc('')),
            fileHandle('peds.ide', enc('peds\nend')),
            fileHandle('vehicles.ide', enc('cars\nend')),
            fileHandle('weapon.dat', enc('')),
            dirHandle('maps', [fileHandle('test.ide', enc(ide)), fileHandle('test.ipl', enc(ipl))]),
          ]),
          fileHandle('gta_sa.exe', enc('MZ')),
        ]) as unknown as FileSystemDirectoryHandle;

        const vfs = new vfsMod.Vfs();
        const loader = new localMod.AssetLocalLoader(
          { game: 'gta-sa', sink: vfs, version: '1.0.0' },
          {
            acquireDir: (): Promise<FileSystemDirectoryHandle> => Promise.resolve(root),
            openSource: (dir): Promise<unknown> => installMod.browserInstallSource(dir),
            restoreDir: (): Promise<{ handle: FileSystemDirectoryHandle | null; ready: boolean }> =>
              Promise.resolve({ handle: null, ready: false }),
          },
        );
        await loader.prepare();
        await loader.init();
        const catalog = [...vfs.names].sort();
        const residentBefore = vfs.has('tree.dff');
        await loader.ensure(['tree.dff', 'data/maps/test.ide', 'cj/head.dff']);

        return {
          catalog,
          head: [...new Uint8Array(vfs.get('cj/head.dff')!)],
          ide: new TextDecoder().decode(vfs.get('data/maps/test.ide')!),
          residentBefore,
          tree: [...new Uint8Array(vfs.get('tree.dff')!)],
        };
      },
      { all: ALL, archive: ARCHIVE, cjPlayer: CJ_PLAYER, ide: IDE, install: INSTALL, ipl: IPL, vfsModule: VFS },
    );

    // Everything is catalogued (incl. the unplaced tree.dff and gta_int), nothing is resident until requested;
    // anim/cuts.img and gta_sa.exe are not game data.
    expect(result.catalog).toContain('tree.dff');
    expect(result.catalog).toContain('int.dff');
    expect(result.catalog).toContain('cj/head.dff');
    expect(result.catalog).toContain('anim/ped.ifp');
    expect(result.catalog).not.toContain('anim/cuts.img');
    expect(result.catalog).not.toContain('gta_sa.exe');
    expect(result.residentBefore).toBe(false);
    expect(result.tree).toEqual([7]);
    expect(result.ide).toBe(IDE);
    expect(result.head).toEqual([9]);
  });
});
