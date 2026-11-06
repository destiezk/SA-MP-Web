import { describe, expect, it } from 'vitest';

import { loadWeaponIndex } from '../../weapons/weapon-info';
import { WeaponSkillProfiles } from './weapon-skill-profiles';

const data = [
  '$ DESERT_EAGLE INSTANT_HIT 25 30 348 -1 2 pythonbad 7 70 .41 .03 .12 0 0 .75 1 7 36 8 6 30 7 40 7001',
  '$ DESERT_EAGLE INSTANT_HIT 30 35 348 -1 2 python 7 140 .41 .03 .12 1 200 1 1.2 6 30 7 6 28 7 40 7011',
  '$ DESERT_EAGLE INSTANT_HIT 35 35 348 -1 2 python 7 140 .41 .03 .12 2 999 1.25 1.5 6 28 7 6 28 7 40 7031',
  '$ SHOTGUN INSTANT_HIT 30 40 349 -1 3 shotgunbad 1 10 .82 -.02 .23 0 0 1 1 6 40 7 6 40 7 28 2001',
  '$ SHOTGUN INSTANT_HIT 35 40 349 -1 3 shotgun 1 10 .82 -.02 .25 1 200 1.2 1.1 6 38 7 6 40 7 20 2011',
  '$ SHOTGUN INSTANT_HIT 40 40 349 -1 3 shotgun 1 10 .82 -.02 .25 2 999 1.4 1.3 6 38 7 6 40 7 25 2031',
].join('\n');
const create = (): WeaponSkillProfiles => new WeaponSkillProfiles(loadWeaponIndex(data));

describe('player-specific native weapon profiles', () => {
  describe('negative cases', () => {
    it('rejects malformed player, type and stat values without changing a held profile', () => {
      const profiles = create();
      profiles.set(7, 2, 0);
      for (const [playerId, skill, level] of [
        [65535, 2, 999],
        [7, 11, 999],
        [7, 2, NaN],
        [7, 2, -1],
        [7, 2, 1.5],
      ]) {
        expect(profiles.set(playerId, skill, level)).toBe(false);
      }
      expect(profiles.info(7, 24)?.skill).toBe('poor');
    });

    it('does not apply another player skill or invent damage for unsupported weapons', () => {
      const profiles = create();
      profiles.set(7, 2, 0);
      expect(profiles.info(8, 24)?.skill).toBe('std');
      expect(profiles.damage(7, 16)).toBeUndefined();
      expect(profiles.info(7, 999)).toBeNull();
      expect(profiles.shotgun(7, 24)).toBeUndefined();
    });
  });

  describe('positive cases', () => {
    it('seeds native network defaults without overwriting earlier script effects', () => {
      const profiles = create();
      profiles.set(7, 2, 0);
      profiles.ensureDefaults(7, 999);
      expect(profiles.snapshot()).toHaveLength(11);
      expect(profiles.info(7, 24)?.skill).toBe('poor');
      profiles.ensureDefaults(8, 999);
      expect(profiles.info(8, 24)?.skill).toBe('pro');
    });

    it('uses stream-in stats and later RPC changes for the sender damage profile', () => {
      const profiles = create();
      profiles.seed(7, Array<number>(11).fill(0));
      expect(profiles.damage(7, 24)).toBe(23.1);
      profiles.set(7, 2, 1);
      expect(profiles.info(7, 24)?.skill).toBe('std');
      expect(profiles.damage(7, 24)).toBe(46.2);
      profiles.set(7, 2, 999);
      expect(profiles.info(7, 24)?.skill).toBe('pro');
    });

    it('uses each shotgun sender accuracy without changing its pellet damage contract', () => {
      const profiles = create();
      profiles.set(7, 3, 0);
      profiles.set(8, 3, 999);
      expect(profiles.shotgun(7, 25)).toMatchObject({ accuracy: 1, name: 'SHOTGUN' });
      expect(profiles.shotgun(7, 25)?.perPellet).toBeCloseTo(3.3);
      expect(profiles.shotgun(8, 25)).toMatchObject({ accuracy: 1.4, name: 'SHOTGUN' });
      expect(profiles.shotgun(8, 25)?.perPellet).toBeCloseTo(3.3);
    });

    it('replaces a revisited stream and clears removed or disconnected identities', () => {
      const profiles = create();
      profiles.set(7, 2, 0);
      profiles.seed(7, Array<number>(11).fill(999));
      expect(profiles.info(7, 24)?.skill).toBe('pro');
      profiles.remove(7);
      expect(profiles.info(7, 24)?.skill).toBe('std');
      profiles.set(8, 2, 0);
      profiles.clear();
      expect(profiles.snapshot()).toEqual([]);
    });
  });
});
