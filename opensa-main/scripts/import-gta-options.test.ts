import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { parseImportGtaOptions, validateImportGtaSource } from './import-gta-options';

const temporary: string[] = [];
const fixture = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'opensa-import-'));
  temporary.push(root);

  return root;
};

afterEach(() => temporary.splice(0).forEach((root) => rmSync(root, { force: true, recursive: true })));

describe('import GTA options', () => {
  describe('negative cases', () => {
    it('rejects unknown flags and positional arguments', () => {
      expect(() => parseImportGtaOptions(['--overwrite'], '/repo')).toThrow('Unknown argument');
      expect(() => parseImportGtaOptions(['game'], '/repo')).toThrow('Unknown argument');
    });

    it('rejects absent or ambiguous option values', () => {
      expect(() => parseImportGtaOptions(['--source'], '/repo')).toThrow('requires a value');
      expect(() => parseImportGtaOptions(['--source', '--audit-only'], '/repo')).toThrow('requires a value');
      expect(() => parseImportGtaOptions(['--report', 'a', '--report', 'b'], '/repo')).toThrow('Duplicate');
    });

    it('rejects unsupported profiles and game path traversal', () => {
      expect(() => parseImportGtaOptions(['--game', '../outside'], '/repo')).toThrow('original-extend');
      expect(() => parseImportGtaOptions(['--profile', 'missions'], '/repo')).toThrow('samp');
    });

    it('rejects reports that would overwrite a pack, manifest or native source', () => {
      expect(() =>
        parseImportGtaOptions(['--report', 'static/games/original-extend-0.2.0/manifest.json'], '/repo'),
      ).toThrow('Report');
      expect(() => parseImportGtaOptions(['--report', 'static/games/models-a.zip'], '/repo')).toThrow('Report');
      expect(() => parseImportGtaOptions(['--report', 'game-src/original-extend/data/handling.cfg'], '/repo')).toThrow(
        'Report',
      );
    });

    it('reports incomplete source before any build starts', () => {
      expect(() => validateImportGtaSource(fixture())).toThrow('models/gta3.img');
    });
  });

  describe('positive cases', () => {
    it('uses the accepted local source and report location by default', () => {
      expect(parseImportGtaOptions([], '/repo')).toMatchObject({
        auditOnly: false,
        game: 'original-extend',
        reportPath: '/repo/static/games/original-extend-0.2.0/import-coverage.json',
        sourceRoot: '/repo/game-src/original-extend',
      });
    });

    it('resolves explicit paths without copying or shell interpolation', () => {
      expect(
        parseImportGtaOptions(
          [
            '--source',
            '/games/GTA San Andreas',
            '--addon-dir',
            '/games/SAMP',
            '--report',
            'reports/assets.json',
            '--browser-evidence',
            'proof.json',
            '--audit-only',
          ],
          '/repo',
        ),
      ).toMatchObject({
        addonRoot: '/games/SAMP',
        auditOnly: true,
        browserEvidencePath: '/repo/proof.json',
        reportPath: '/repo/reports/assets.json',
        sourceRoot: '/games/GTA San Andreas',
      });
    });

    it('accepts a complete source layout', () => {
      const root = fixture();
      for (const name of [
        'models/gta3.img',
        'models/gta_int.img',
        'models/player.img',
        'data/gta.dat',
        'data/default.ide',
        'data/peds.ide',
        'data/vehicles.ide',
        'data/weapon.dat',
      ]) {
        mkdirSync(dirname(join(root, name)), { recursive: true });
        writeFileSync(join(root, name), 'fixture');
      }
      expect(() => validateImportGtaSource(root)).not.toThrow();
    });
  });
});
