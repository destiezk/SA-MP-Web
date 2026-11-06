import { describe, expect, it } from 'vitest';

import { buildCatalog } from './build-vfs';
import {
  analyseInstall,
  formatReport,
  InstallIncompleteError,
  RADAR_TILE_COUNT,
  REQUIRED_FILES,
} from './install-report';
import { baseGta3Names, fakeArchive, fakeInstall, RADAR_TILES } from './test-utils';

async function analyse(
  overrides: Parameters<typeof fakeInstall>[0] = {},
  options: Parameters<typeof analyseInstall>[2] = {},
): ReturnType<typeof analyseInstall> {
  const source = fakeInstall(overrides);
  const catalog = buildCatalog(source, await source.looseFiles());

  return analyseInstall(source, catalog, options);
}

describe('analyseInstall', () => {
  describe('negative cases', () => {
    it.each(REQUIRED_FILES)('reports required loose file %s as missing', async (path) => {
      const report = await analyse({ loose: { [path]: null } });

      expect(report.missingRequired).toContain(path);
    });

    it('reports a missing gta_int.img and player.img as required', async () => {
      const report = await analyse({ gtaInt: null, player: null });

      expect(report.missingRequired).toEqual(expect.arrayContaining(['models/gta_int.img', 'models/player.img']));
    });

    it('reports missing CJ outfit files (skin 0) as required', async () => {
      const report = await analyse({ player: fakeArchive(['vest.dff']) });

      expect(report.missingRequired).toContain('cj/head.dff');
    });

    it('lists a skin whose dff/txd is absent from every archive, naming the files', async () => {
      const names = baseGta3Names().filter((name) => name !== 'bmypol1.txd');
      const report = await analyse({ gta3: fakeArchive(names) });

      expect(report.peds.missing).toEqual([{ id: 66, missing: ['bmypol1.txd'], name: 'bmypol1' }]);
      expect(report.peds.available).toBe(0);
    });

    it('lists a vehicle with a missing model', async () => {
      const names = baseGta3Names().filter((name) => name !== 'comet.dff');
      const report = await analyse({ gta3: fakeArchive(names) });

      expect(report.vehicles.missing).toEqual([{ id: 401, missing: ['comet.dff'], name: 'comet' }]);
    });

    it('lists missing weapon models and radar tiles', async () => {
      const names = baseGta3Names().filter((name) => name !== 'colt45.dff' && name !== 'radar07.txd');
      const report = await analyse({ gta3: fakeArchive(names) });

      expect(report.weapons.missing.map((gap) => gap.name)).toEqual(['colt45']);
      expect(report.radarTiles.missing).toEqual(['radar07.txd']);
    });

    it('fails the configured main character / vehicles when they are unknown or incomplete', async () => {
      const names = baseGta3Names().filter((name) => name !== 'admiral.txd');
      const report = await analyse(
        { gta3: fakeArchive(names) },
        { peds: ['nosuchped'], vehicles: ['admiral', 'comet'] },
      );

      expect(report.missingRequired).toEqual(
        expect.arrayContaining(['ped "nosuchped" is not defined in peds.ide', 'vehicle "admiral": admiral.txd']),
      );
      expect(report.missingRequired.some((line) => line.includes('"comet"'))).toBe(false);
    });

    it('flags skins 300+ as missing when the SA-MP addon folder is absent, and says why', async () => {
      const report = await analyse();

      expect(report.missingRecommended.some((line) => /SAMP\/SAMP\.img/.test(line))).toBe(true);
    });

    it('treats special actors (290-299) as unsupported, not silently available', async () => {
      const report = await analyse();

      expect(report.peds.unsupported.map((gap) => gap.name)).toEqual(['null', 'special01']);
    });
  });

  describe('positive cases', () => {
    it('reports a complete minimal install as clean', async () => {
      const report = await analyse({}, { peds: ['bmypol1'], vehicles: ['admiral', 'comet'] });

      expect(report.missingRequired).toEqual([]);
      expect(report.peds).toMatchObject({ available: 1, missing: [], total: 1 });
      expect(report.vehicles).toMatchObject({ available: 2, missing: [], total: 2 });
      expect(report.weapons).toMatchObject({ missing: [], total: 1 });
      expect(report.radarTiles).toEqual({ missing: [], total: RADAR_TILES });
      expect(RADAR_TILE_COUNT).toBe(RADAR_TILES);
    });

    it('resolves SA-MP skins from samp/ namespaced addon files (ids absent from peds.ide)', async () => {
      const addon = fakeArchive(['lapdna.dff', 'lapd1.txd']);
      const report = await analyse({
        addon: [addon],
        loose: {
          'samp/samp.ide': ['peds', '300, lapdna, lapd1, COP, STAT_COP, swat, 1FFF, 0, null, 9,9, X, Y, Z', 'end'].join(
            '\n',
          ),
        },
      });

      expect(report.peds.total).toBe(2);
      expect(report.peds.available).toBe(2);
      expect(report.addon.present).toBe(true);
      expect(report.missingRecommended.some((line) => /SAMP\/SAMP\.img/.test(line))).toBe(false);
    });

    it('reports an addon skin whose files are not in the addon archives', async () => {
      const report = await analyse({
        addon: [fakeArchive(['other.dff'])],
        loose: {
          'samp/samp.ide': ['peds', '300, lapdna, lapd1, COP, STAT_COP, swat, 1FFF, 0, null, 9,9, X, Y, Z', 'end'].join(
            '\n',
          ),
        },
      });

      expect(report.peds.missing).toEqual([{ id: 300, missing: ['lapdna.dff', 'lapd1.txd'], name: 'lapdna' }]);
    });

    it('carries open-time issues through', async () => {
      const source = { ...fakeInstall(), issues: ['samp/custom.img is not VER2'] };
      const report = await analyseInstall(source, buildCatalog(source, await source.looseFiles()), {});

      expect(report.issues).toEqual(['samp/custom.img is not VER2']);
    });
  });
});

describe('InstallIncompleteError', () => {
  describe('positive cases', () => {
    it('lists every missing required item in its message and keeps the report', async () => {
      const report = await analyse({ loose: { 'anim/ped.ifp': null, 'data/peds.ide': null } });
      const error = new InstallIncompleteError(report);

      expect(error.message).toContain('data/peds.ide');
      expect(error.message).toContain('anim/ped.ifp');
      expect(error.report).toBe(report);
    });
  });
});

describe('formatReport', () => {
  describe('positive cases', () => {
    it('prints one line per gap class and names missing skins/vehicles', async () => {
      const names = baseGta3Names().filter((name) => name !== 'bmypol1.dff');
      const lines = formatReport(await analyse({ gta3: fakeArchive(names) }));

      expect(lines.join('\n')).toMatch(/skins: 0\/1/);
      expect(lines.join('\n')).toContain('bmypol1 (id 66): bmypol1.dff');
    });

    it('lists no per-model detail lines when nothing is missing', async () => {
      const lines = formatReport(await analyse());

      expect(lines.join('\n')).toContain('skins: 1/1');
      expect(lines.some((line) => line.includes('(id '))).toBe(false);
    });
  });
});
