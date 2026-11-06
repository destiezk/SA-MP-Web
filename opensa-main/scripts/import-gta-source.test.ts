import { describe, expect, it } from 'vitest';

import { isImportGtaSourceFile } from './import-gta-source';

describe('GTA import source selection', () => {
  describe('negative cases', () => {
    it('excludes executables, plugins, radio archives and unrelated root directories', () => {
      for (const name of [
        'gta_sa.exe',
        'samp.dll',
        'SAMP/SAMP.img',
        'movies/intro.mpg',
        'modloader/car.dff',
        'moonloader/main.lua',
        'audio/streams/AA',
        'audio/sfx/CUTSCENE',
        'data/.DS_Store',
        '../models/a.dff',
      ])
        expect(isImportGtaSourceFile(name)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('includes supported native roots and the bounded gameplay sound profile', () => {
      for (const name of [
        'data/handling.cfg',
        'models/generic/vehicle.txd',
        'anim/ped.ifp',
        'text/american.gxt',
        'player/custom.dff',
        'vehicles/admiral.dff',
        'audio/CONFIG/BankLkup.dat',
        'audio/SFX/FEET',
        'audio/SFX/GENRL',
        'audio/SFX/PAIN_A',
      ])
        expect(isImportGtaSourceFile(name)).toBe(true);
    });
  });
});
