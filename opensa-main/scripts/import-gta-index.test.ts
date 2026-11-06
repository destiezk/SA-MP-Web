import { zipSync } from 'fflate';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { indexImportManifest } from './import-gta-index';

const temporary: string[] = [];
function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'opensa-index-'));
  temporary.push(root);

  return root;
}
afterEach(() => temporary.splice(0).forEach((root) => rmSync(root, { force: true, recursive: true })));

describe('import manifest demand index', () => {
  describe('negative cases', () => {
    it('rejects chunk paths outside the packed directory without replacing the manifest', () => {
      const root = fixture();
      const manifest = JSON.stringify({ chunks: { models: [{ file: '../outside.zip' }] } });
      writeFileSync(join(root, 'manifest.json'), manifest);
      expect(() => indexImportManifest(root)).toThrow('Invalid chunk');
      expect(readFileSync(join(root, 'manifest.json'), 'utf8')).toBe(manifest);
    });

    it('leaves the manifest unchanged when a ZIP is missing or invalid', () => {
      const root = fixture();
      const manifest = JSON.stringify({ chunks: { models: [{ file: 'models-a.zip' }] } });
      writeFileSync(join(root, 'manifest.json'), manifest);
      expect(() => indexImportManifest(root)).toThrow();
      expect(readFileSync(join(root, 'manifest.json'), 'utf8')).toBe(manifest);
      writeFileSync(join(root, 'models-a.zip'), 'not a zip');
      expect(() => indexImportManifest(root)).toThrow();
      expect(readFileSync(join(root, 'manifest.json'), 'utf8')).toBe(manifest);
    });

    it('leaves the published manifest unchanged when a candidate references a missing package', () => {
      const root = fixture();
      const previous = JSON.stringify({ chunks: { models: [] }, version: 'published' });
      writeFileSync(join(root, 'manifest.json'), previous);
      expect(() => indexImportManifest(root, { chunks: { models: [{ file: 'missing.zip' }] } })).toThrow();
      expect(readFileSync(join(root, 'manifest.json'), 'utf8')).toBe(previous);
    });
  });

  describe('positive cases', () => {
    it('atomically publishes and indexes a supplied candidate without a preliminary manifest write', () => {
      const root = fixture();
      writeFileSync(join(root, 'models-new.zip'), zipSync({ 'm4.dff': new Uint8Array([1, 2]) }));
      expect(indexImportManifest(root, { chunks: { models: [{ file: 'models-new.zip' }] } })).toEqual({
        chunks: 1,
        entries: 1,
      });
      const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
      expect(manifest.entries['m4.dff'].chunk).toBe('models-new.zip');
    });

    it('adds exact entry locations while preserving every ZIP byte and manifest field', () => {
      const root = fixture();
      const zipped = zipSync({ 'admiral.dff': new Uint8Array([1, 2, 3]) });
      writeFileSync(join(root, 'models-a.zip'), zipped);
      writeFileSync(
        join(root, 'manifest.json'),
        JSON.stringify({
          chunks: { models: [{ cached: true, file: 'models-a.zip' }] },
          game: 'original-extend',
          version: 'fixture',
        }),
      );
      expect(indexImportManifest(root)).toEqual({ chunks: 1, entries: 1 });
      const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as {
        entries: Record<string, { chunk: string; size: number }>;
        version: string;
      };
      expect(manifest.version).toBe('fixture');
      expect(manifest.entries['admiral.dff']).toMatchObject({ chunk: 'models-a.zip', size: 3 });
      expect(readFileSync(join(root, 'models-a.zip'))).toEqual(Buffer.from(zipped));
    });
  });
});
