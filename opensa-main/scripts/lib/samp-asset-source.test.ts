import { buildArchiveBuffer } from '@opensa/renderware/archive/img-archive';
import { zipSync } from 'fflate';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { openSampAddonSource, openSampAssetSource, packedAssetInventory } from './samp-asset-source';

describe('SA-MP inventory sources', () => {
  describe('negative cases', () => {
    it('reports an absent manifest as an empty packed inventory', () => {
      expect(packedAssetInventory('/nonexistent-samp-inventory')).toEqual(new Map());
    });
  });

  describe('positive cases', () => {
    it('keeps deterministic addon archive priority inside samp/ and never activates addon placements', () => {
      const root = mkdtempSync(join(tmpdir(), 'samp-addon-source-'));
      try {
        writeFileSync(join(root, 'SAMP.img'), buildArchiveBuffer([{ data: new Uint8Array([1]), name: 'same.txd' }]));
        writeFileSync(join(root, 'custom.img'), buildArchiveBuffer([{ data: new Uint8Array([2]), name: 'same.txd' }]));
        writeFileSync(
          join(root, 'SAMPCOL.img'),
          buildArchiveBuffer([{ data: new Uint8Array([3]), name: 'allsampcols.col' }]),
        );
        writeFileSync(join(root, 'SAMP.ide'), 'objs\nend');
        writeFileSync(join(root, 'SAMP.ipl'), 'inst\nend');
        const source = openSampAddonSource(root);
        expect(source.get('same.txd')).toBeNull();
        expect([...new Uint8Array(source.get('samp/same.txd')!)]).toEqual([1]);
        expect(source.originOf('samp/allsampcols.col')).toBe('SAMPCOL.img');
        expect(source.getText('samp/samp.ide')).toBe('objs\nend');
        expect(source.names).not.toContain('samp/samp.ipl');
        expect(source.duplicateArchiveNames).toEqual([
          { name: 'samp/same.txd', selected: 'SAMP.img', skipped: 'custom.img' },
        ]);
      } finally {
        rmSync(root, { force: true, recursive: true });
      }
    });

    it('keeps primary IMG precedence, fallback archives and loose vehicle aliases', () => {
      const root = mkdtempSync(join(tmpdir(), 'samp-source-'));
      try {
        mkdirSync(join(root, 'models'));
        mkdirSync(join(root, 'vehicles'));
        writeFileSync(
          join(root, 'models/gta3.img'),
          buildArchiveBuffer([
            { data: new Uint8Array([1]), name: 'a.dff' },
            { data: new Uint8Array([1]), name: 'car.dff' },
          ]),
        );
        writeFileSync(
          join(root, 'models/gta_int.img'),
          buildArchiveBuffer([
            { data: new Uint8Array([2]), name: 'a.dff' },
            { data: new Uint8Array([3]), name: 'b.dff' },
          ]),
        );
        writeFileSync(join(root, 'vehicles/car.dff'), new Uint8Array([4, 5]));
        const source = openSampAssetSource(root);
        expect([...new Uint8Array(source.get('a.dff')!)]).toEqual([1]);
        expect([...new Uint8Array(source.get('b.dff')!)]).toEqual([3]);
        expect([...new Uint8Array(source.get('car.dff')!)]).toEqual([4, 5]);
        expect(source.originOf('a.dff')).toBe('gta3.img');
        expect(source.originOf('b.dff')).toBe('gta_int.img');
        expect(source.originOf('car.dff')).toBe('loose');
        expect(source.sizeOf('car.dff')).toBe(2);
      } finally {
        rmSync(root, { force: true, recursive: true });
      }
    });

    it('audits ZIP entry metadata without extracting assets', () => {
      const root = mkdtempSync(join(tmpdir(), 'samp-packed-'));
      try {
        writeFileSync(
          join(root, 'manifest.json'),
          JSON.stringify({ chunks: { models: [{ file: 'models-test.zip' }] } }),
        );
        writeFileSync(
          join(root, 'models-test.zip'),
          zipSync({ 'a.dff': new Uint8Array(123), 'b.txd': new Uint8Array(456) }),
        );
        const inventory = packedAssetInventory(root);
        expect(inventory.get('a.dff')).toEqual({ bytes: 123, chunk: 'models-test.zip' });
        expect(inventory.get('b.txd')?.bytes).toBe(456);
      } finally {
        rmSync(root, { force: true, recursive: true });
      }
    });
  });
});
