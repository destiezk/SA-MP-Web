import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { buildZipEntryIndex } from './entry-index';

describe('buildZipEntryIndex', () => {
  describe('negative cases', () => {
    it('rejects malformed and truncated archives', () => {
      expect(() => buildZipEntryIndex(new Uint8Array(30), 'bad.zip')).toThrow('Invalid ZIP directory');
      const zip = zipSync({ 'car.dff': new Uint8Array([1, 2, 3]) });
      expect(() => buildZipEntryIndex(zip.subarray(0, zip.length - 1), 'short.zip')).toThrow();
    });

    it('rejects encrypted and unsupported compression methods', () => {
      const zip = zipSync({ 'car.dff': new Uint8Array([1, 2, 3]) });
      const view = new DataView(zip.buffer);
      const directory = view.getUint32(zip.length - 6, true);
      view.setUint16(directory + 8, 1, true);
      expect(() => buildZipEntryIndex(zip, 'encrypted.zip')).toThrow('Unsupported ZIP entry');
      view.setUint16(directory + 8, 0, true);
      view.setUint16(directory + 10, 99, true);
      expect(() => buildZipEntryIndex(zip, 'unsupported.zip')).toThrow('Unsupported ZIP entry');
    });
  });

  describe('positive cases', () => {
    it('indexes stored and deflated files without inflating them', () => {
      for (const level of [0, 6] as const) {
        const zip = zipSync(
          {
            'car.dff': new TextEncoder().encode('original vehicle model'.repeat(50)),
            'data/test.ide': new Uint8Array([4, 5]),
          },
          { level },
        );
        const entries = buildZipEntryIndex(zip, 'models-abc.zip');
        expect(Object.keys(entries)).toEqual(['car.dff', 'data/test.ide']);
        expect(entries['car.dff']).toMatchObject({ chunk: 'models-abc.zip', method: level === 0 ? 0 : 8, size: 1100 });
        expect(entries['car.dff'].offset + entries['car.dff'].bytes).toBeLessThan(zip.length);
        expect(entries['car.dff'].crc).toBeGreaterThan(0);
      }
    });
  });
});
