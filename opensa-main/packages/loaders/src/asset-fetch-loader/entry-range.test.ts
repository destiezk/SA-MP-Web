import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { buildZipEntryIndex } from '../../../../scripts/game-build/entry-index';
import { decodeEntry, validateContentRange } from './entry-range';

const source = new TextEncoder().encode('native model data'.repeat(40));
const zip = zipSync({ 'car.dff': source });
const entry = buildZipEntryIndex(zip, 'test.zip')['car.dff'];
const packed = zip.subarray(entry.offset, entry.offset + entry.bytes);

describe('entry ranges', () => {
  describe('negative cases', () => {
    it('rejects truncated, incorrectly decoded and corrupted content', () => {
      expect(() => decodeEntry(packed.subarray(1), entry, 'car.dff')).toThrow('compressed size');
      expect(() => decodeEntry(packed, { ...entry, size: entry.size + 1 }, 'car.dff')).toThrow('decoded size');
      expect(() => decodeEntry(packed, { ...entry, crc: entry.crc ^ 1 }, 'car.dff')).toThrow('CRC mismatch');
    });

    it('rejects an incorrect Content-Range even if it has the right length', () => {
      expect(() => validateContentRange(`bytes 1-${entry.bytes}/${zip.length}`, entry, zip.length)).toThrow(
        'Content-Range',
      );
    });
  });

  describe('positive cases', () => {
    it('decodes an individual compressed entry and validates its CRC', () => {
      expect(decodeEntry(packed, entry, 'car.dff')).toEqual(source);
    });

    it('accepts the exact server range or an unexposed cross-origin header', () => {
      expect(() =>
        validateContentRange(
          `bytes ${entry.offset}-${entry.offset + entry.bytes - 1}/${zip.length}`,
          entry,
          zip.length,
        ),
      ).not.toThrow();
      expect(() => validateContentRange(null, entry, zip.length)).not.toThrow();
    });
  });
});
