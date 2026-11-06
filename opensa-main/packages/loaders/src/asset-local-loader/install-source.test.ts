import { buildVer2Buffer } from '@opensa/renderware/archive';
import { describe, expect, it } from 'vitest';

import { browserInstallSource, isLocalLooseFile } from './install-source';

interface FakeHandle {
  getFile?: () => Promise<{
    arrayBuffer(): Promise<ArrayBuffer>;
    size: number;
    slice(a: number, b: number): { arrayBuffer(): Promise<ArrayBuffer> };
  }>;
  kind: string;
  name: string;
  values?: () => AsyncGenerator<FakeHandle>;
}

const copy = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer;

function file(name: string, bytes: Uint8Array): FakeHandle {
  return {
    getFile: () =>
      Promise.resolve({
        arrayBuffer: () => Promise.resolve(copy(bytes)),
        size: bytes.length,
        slice: (start, end) => ({ arrayBuffer: () => Promise.resolve(copy(bytes.subarray(start, end))) }),
      }),
    kind: 'file',
    name,
  };
}

function folder(name: string, children: FakeHandle[]): FakeHandle {
  return {
    kind: 'directory',
    name,
    // eslint-disable-next-line @typescript-eslint/require-await -- mirrors FSA's async iterator
    values: async function* (): AsyncGenerator<FakeHandle> {
      yield* children;
    },
  };
}

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const img = (...names: string[]): Uint8Array =>
  buildVer2Buffer(names.map((name) => ({ data: new Uint8Array([1, 2, 3]), name })));

function install(
  extra: FakeHandle[] = [],
  gta3: null | Uint8Array = img('admiral.dff', 'la.col'),
): FileSystemDirectoryHandle {
  return folder('GTA', [
    folder('models', [
      ...(gta3 ? [file('gta3.img', gta3)] : []),
      file('GTA_INT.IMG', img('int.dff')),
      file('player.img', img('vest.dff')),
      file('hud.txd', enc('hud')),
      file('cutscene.img', img('csammobox.txd')),
    ]),
    folder('data', [file('gta.dat', enc('x')), file('.DS_Store', enc(''))]),
    folder('anim', [
      file('ped.ifp', enc('ifp')),
      file('cuts.img', new Uint8Array(8)),
      file('anim.img', new Uint8Array(8)),
    ]),
    ...extra,
  ]) as unknown as FileSystemDirectoryHandle;
}

describe('isLocalLooseFile', () => {
  describe('negative cases', () => {
    it.each([
      'models/gta3.img',
      'anim/cuts.img',
      'models/cutscene.img',
      'audio/streams/ads',
      'audio/sfx/spc_ea',
      'audio/sfx/script',
      'gta_sa.exe',
      'samp.dll',
      'movies/logo.mpg',
      'cleo/x.cs',
      'moonloader/x.lua',
      'samp/samp.ipl',
      'samp/samp.img',
      'data/.ds_store',
      'readme',
    ])('rejects %s', (path) => {
      expect(isLocalLooseFile(path)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it.each([
      'anim/ped.ifp',
      'data/gta.dat',
      'data/maps/la/laxrf.ipl',
      'models/hud.txd',
      'models/generic/vehicle.txd',
      'text/american.gxt',
      'vehicles/admiral.dff',
      'player/cj.dff',
      'audio/config/pakfiles.dat',
      'audio/sfx/feet',
      'audio/sfx/genrl',
      'audio/sfx/pain_a',
      'samp/samp.ide',
      'samp/blanktex.txd',
    ])('accepts %s', (path) => {
      expect(isLocalLooseFile(path)).toBe(true);
    });
  });
});

describe('browserInstallSource', () => {
  describe('negative cases', () => {
    it('throws a clear error when models/gta3.img is missing (wrong folder)', async () => {
      await expect(browserInstallSource(install([], null))).rejects.toThrow(/gta3\.img not found/);
    });

    it('throws when gta3.img is not a VER2 archive', async () => {
      await expect(browserInstallSource(install([], new Uint8Array(64)))).rejects.toThrow(/unreadable/);
    });

    it('records (not swallows) an optional addon archive that is not VER2', async () => {
      const source = await browserInstallSource(install([folder('SAMP', [file('SAMP.img', new Uint8Array(64))])]));

      expect(source.addon).toEqual([]);
      expect(source.issues?.join(' ')).toMatch(/samp\/samp\.img could not be opened/);
    });

    it('keeps archives and non-game files out of the loose set', async () => {
      const source = await browserInstallSource(install([file('gta_sa.exe', enc('MZ'))]));
      const loose = await source.looseFiles();

      expect(loose).not.toContain('models/gta3.img');
      expect(loose).not.toContain('anim/cuts.img');
      expect(loose).not.toContain('gta_sa.exe');
    });
  });

  describe('positive cases', () => {
    it('opens gta3/gta_int/player and the addon archives lazily and lists whitelisted loose files', async () => {
      const source = await browserInstallSource(
        install([folder('SAMP', [file('SAMP.img', img('lapdna.dff')), file('SAMP.ide', enc('peds\nend'))])]),
      );

      expect(source.gta3.names).toEqual(['admiral.dff', 'la.col']);
      expect(source.gtaInt?.names).toEqual(['int.dff']);
      expect(source.player?.names).toEqual(['vest.dff']);
      expect(source.cutscene?.names).toEqual(['csammobox.txd']);
      expect(source.addon.map((archive) => archive.names)).toEqual([['lapdna.dff']]);
      expect((await source.looseFiles()).sort()).toEqual([
        'anim/ped.ifp',
        'data/gta.dat',
        'models/hud.txd',
        'samp/samp.ide',
      ]);
      expect(await source.readLooseText('samp/samp.ide')).toBe('peds\nend');
    });
  });
});
