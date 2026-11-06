import { zipSync } from 'fflate';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { openPackedProbeFs } from './packed-probe-fs';

describe('packed probe file system', () => {
  describe('negative cases', () => {
    it('fails clearly when no build exists', () => {
      expect(() => openPackedProbeFs(join(tmpdir(), 'no-such-opensa-build'))).toThrow('No packed assets');
    });
  });
  describe('positive cases', () => {
    it('indexes all entries without inflating them and caches only explicitly requested files', () => {
      const directory = mkdtempSync(join(tmpdir(), 'opensa-probe-fs-'));
      try {
        writeFileSync(join(directory, 'manifest.json'), JSON.stringify({ chunks: { models: [{ file: 'test.zip' }] } }));
        writeFileSync(
          join(directory, 'test.zip'),
          zipSync({ 'unrequested.txd': new Uint8Array(10000), 'wanted.dff': new Uint8Array([1, 2, 3]) }),
        );
        const fs = openPackedProbeFs(directory);
        expect(fs.stats()).toMatchObject({ indexedFiles: 2, inflatedBytes: 0, inflatedFiles: 0 });
        expect(fs.has('UNREQUESTED.TXD')).toBe(true);
        expect(fs.get('absent')).toBeNull();
        const selected = fs.get('wanted.dff');
        expect(new Uint8Array(selected!)).toEqual(new Uint8Array([1, 2, 3]));
        expect(fs.get('WANTED.DFF')).toBe(selected);
        expect(fs.stats()).toMatchObject({ inflatedBytes: 3, inflatedFiles: 1 });
      } finally {
        rmSync(directory, { force: true, recursive: true });
      }
    });
  });
});
