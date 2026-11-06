import { describe, expect, it } from 'vitest';

import { worldGangZoneQuadsEnabled } from './render-fix-gangzone-quads';

describe('worldGangZoneQuadsEnabled', () => {
  describe('negative cases', () => {
    it.each([
      ['an empty query string', ''],
      ['a bare question mark', '?'],
      ['unrelated parameters', '?nocull=1&shadowdebug=1'],
      ['the parameter set to 0', '?gangzonequads=0'],
      ['the parameter empty', '?gangzonequads='],
      ['a truthy-looking word', '?gangzonequads=true'],
      ['a prefix-colliding name', '?gangzonequadsx=1'],
      ['the value only as another parameter value', '?x=gangzonequads%3D1'],
    ])('keeps the world quads off for %s', (_label, search) => {
      expect(worldGangZoneQuadsEnabled(search)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('turns them on only for gangzonequads=1', () => {
      expect(worldGangZoneQuadsEnabled('?gangzonequads=1')).toBe(true);
      expect(worldGangZoneQuadsEnabled('?nocull=1&gangzonequads=1')).toBe(true);
      expect(worldGangZoneQuadsEnabled('gangzonequads=1')).toBe(true);
    });
  });
});
