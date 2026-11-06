import { describe, expect, it } from 'vitest';

import { startupAssetNames } from './startup-assets';

describe('startupAssetNames', () => {
  describe('negative cases', () => {
    it('leaves vehicle, ped, texture, animation and audio binaries for runtime demand', () => {
      expect(startupAssetNames(['mesa.dff', 'mesa.txd', 'anim/ped.ifp', 'cj/player.dff', 'audio/SFX/GENRL'])).toEqual(
        [],
      );
    });
  });

  describe('positive cases', () => {
    it('prepares actual world metadata, collision libraries and text resources', () => {
      const names = ['data/gta.dat', 'data/vehicles.ide', 'lae.ipl', 'lae.col', 'text/american.gxt'];
      expect(startupAssetNames(names)).toEqual(names);
    });
  });
});
