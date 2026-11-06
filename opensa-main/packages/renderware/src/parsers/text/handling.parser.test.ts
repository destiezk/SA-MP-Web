import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseBikeHandling, parseBoatHandling, parseHandling } from './handling.parser';

const handlingPath = join(process.cwd(), 'tests', 'original', 'data', 'handling.cfg');

describe('parseHandling', () => {
  describe('negative cases', () => {
    it('returns an empty map for blank input', () => {
      expect(parseHandling('').size).toBe(0);
    });

    it('skips comments and the bike/boat/plane sub-tables', () => {
      const result = parseHandling([';comment', '!BIKE 1 2 3', '$PLANE 4 5 6', '%BOAT 7 8 9'].join('\n'));
      expect(result.size).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('keys car entries by id with their raw fields', () => {
      const result = parseHandling('ADMIRAL 1650.0 3851.4 2.0 F P');
      const entry = result.get('ADMIRAL');
      expect(entry?.id).toBe('ADMIRAL');
      expect(entry?.fields).toEqual(['1650.0', '3851.4', '2.0', 'F', 'P']);
    });

    it('parses the real handling.cfg (admiral + camper present)', () => {
      if (!existsSync(handlingPath)) {
        return;
      }
      const result = parseHandling(readFileSync(handlingPath, 'utf8'));
      expect(result.has('ADMIRAL')).toBe(true);
      expect(result.has('CAMPER')).toBe(true);
      expect(result.get('ADMIRAL')?.fields.length ?? 0).toBeGreaterThan(10);
    });
  });
});

describe('specialized handling tables', () => {
  describe('negative cases', () => {
    it('ignores truncated, non-finite and wrong table rows', () => {
      expect(parseBikeHandling('! BIKE 1 2\n! BIKE ' + Array(15).fill('NaN').join(' ')).size).toBe(0);
      expect(parseBoatHandling('$ SEAPLANE ' + Array(14).fill('1').join(' ')).size).toBe(0);
      expect(parseBoatHandling('% BOAT ' + Array(13).fill('1').join(' ')).size).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('reads bike angles in degrees and signed source parameters', () => {
      const bike = parseBikeHandling(
        '! BIKE 0.35 0.15 0.34 0.10 45 38 0.93 0.7 0.5 0.1 35 -40 -0.009 0.7 0.6 ; native',
      ).get('BIKE');
      expect(bike).toMatchObject({
        desiredLean: 0.93,
        maxLeanDegrees: 45,
        stoppieAngleDegrees: -40,
        wheelieSteer: -0.009,
      });
    });

    it('reads boat vector columns without treating dollar flying rows as boats', () => {
      const boat = parseBoatHandling('% DINGHY 0.70 0.6 0.4 5 0.30 -0.8 3 0.94 0.993 0.997 0.85 0.94 0.94 3').get(
        'DINGHY',
      );
      expect(boat).toMatchObject({
        aqPlaneOffset: -0.8,
        lookBehindCameraHeight: 3,
        moveRes: [0.94, 0.993, 0.997],
        thrustY: 0.7,
        turnRes: [0.85, 0.94, 0.94],
      });
    });
  });
});
