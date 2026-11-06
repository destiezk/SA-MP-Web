import { describe, expect, it } from 'vitest';

import { animationIndexSize, animationOfId, idOfClip } from './animation-index';
import { ANIMATION_INDEX_NAMES, ANIMATION_INDEX_SOURCE } from './animation-index-data';
import { ANIMATION_LIBRARY_POLICY, classifyAnimationLibrary } from './animation-library-policy';
import { SPECIAL_ACTION_ANIMATIONS, UNMAPPED_SPECIAL_ACTIONS } from './special-action-animations';

const POLICY_STEMS = new Set<string>([
  ...ANIMATION_LIBRARY_POLICY.starter,
  ...Object.values(ANIMATION_LIBRARY_POLICY.optIn).flat(),
  ...ANIMATION_LIBRARY_POLICY.denied,
]);

function tableLibraries(): Set<string> {
  return new Set(ANIMATION_INDEX_NAMES.map((record) => record.slice(0, record.indexOf(':')).toLowerCase()));
}

describe('animationOfId', () => {
  describe('negative cases', () => {
    it.each([0, -1, -1812, 1813, 100_000, 65_535, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
      'id %s is not an animation',
      (id) => {
        expect(animationOfId(id)).toBeNull();
      },
    );

    it.each([['259'], [null], [undefined], [{}], [[259]], [true]])('the non-number %j is not an animation', (id) => {
      expect(animationOfId(id)).toBeNull();
    });

    it('the index is 1-based: id 0 is "none", not the first record', () => {
      expect(animationOfId(0)).toBeNull();
      expect(animationOfId(1)).toEqual({ library: 'airport', name: 'thrw_barl_thrw' });
    });
  });

  describe('positive cases', () => {
    it.each([
      [1, 'airport', 'thrw_barl_thrw'],
      [5, 'bar', 'barcustom_get'],
      [8, 'bar', 'barman_idle'],
      [15, 'bar', 'dnk_stndf_loop'],
      [16, 'bar', 'dnk_stndm_loop'],
      [259, 'carry', 'crry_prtial'],
      [260, 'carry', 'liftup'],
      [263, 'carry', 'putdwn'],
      [265, 'carry', 'putdwn105'],
      [403, 'dancing', 'bd_clap'],
      [405, 'dancing', 'dance_loop'],
      [406, 'dancing', 'dan_down_a'],
      [410, 'dancing', 'dan_up_a'],
      [411, 'dancing', 'dnce_m_a'],
      [414, 'dancing', 'dnce_m_d'],
      [415, 'dancing', 'dnce_m_e'],
      [1130, 'ped', 'fall_fall'],
      [1169, 'ped', 'handsup'],
      [1189, 'ped', 'idle_stance'],
      [1195, 'ped', 'jump_glide'],
      [1196, 'ped', 'jump_land'],
      [1197, 'ped', 'jump_launch'],
      [1812, 'samp', 'fishingidle'],
    ])('documented / table anchor %i is %s:%s', (id, library, name) => {
      expect(animationOfId(id)).toEqual({ library, name });
    });

    it('covers ids 1..1812 without a gap, all lower-case LIB:CLIP names', () => {
      expect(animationIndexSize()).toBe(1812);
      for (let id = 1; id <= 1812; id += 1) {
        const animation = animationOfId(id);
        expect(animation).not.toBeNull();
        expect(`${animation!.library}:${animation!.name}`).toMatch(/^[a-z0-9_]+:[a-z0-9_]+$/);
      }
    });

    it('records where the table comes from (source hash, 1-based rule)', () => {
      expect(ANIMATION_INDEX_SOURCE).toEqual({
        base: 1,
        file: 'samp-r1-animation-index-table.tsv',
        records: 1812,
        sha256: '92df57687c87657ac6d8ab0cf520359c99874e4c650bc481d9e54600c40fe997',
      });
      expect(ANIMATION_INDEX_NAMES).toHaveLength(ANIMATION_INDEX_SOURCE.records);
    });
  });
});

describe('idOfClip', () => {
  describe('negative cases', () => {
    it('an unknown clip is null (callers omit the wire field rather than invent an id)', () => {
      expect(idOfClip('ped', 'not_a_clip')).toBeNull();
    });

    it('a clip that belongs to another library is null', () => {
      expect(idOfClip('knife', 'fighta_1')).toBeNull();
      expect(idOfClip('ped', 'knife_1')).toBeNull();
    });

    it('an unknown library is null even for a real clip name', () => {
      expect(idOfClip('nopelib', 'knife_1')).toBeNull();
    });

    it('the keys are the lower-cased pair animationOfId returns — the raw table names are upper-case', () => {
      expect(idOfClip('PED', 'FIGHTA_1')).toBeNull();
      expect(idOfClip('ped', 'FIGHTA_1')).toBeNull();
    });
  });

  describe('positive cases', () => {
    it.each([
      [1136, 'ped', 'fighta_1'],
      [1137, 'ped', 'fighta_2'],
      [1138, 'ped', 'fighta_3'],
      [749, 'knife', 'knife_1'],
      [750, 'knife', 'knife_2'],
      [751, 'knife', 'knife_3'],
    ])('the melee clip %s:%s is the wire id %i', (id, library, clip) => {
      expect(idOfClip(library, clip)).toBe(id);
    });

    it('inverts animationOfId over the whole table', () => {
      for (let id = 1; id <= animationIndexSize(); id += 1) {
        const animation = animationOfId(id)!;
        expect(idOfClip(animation.library, animation.name)).toBe(id);
      }
    });
  });
});

describe('victim reaction ids (melee-reactions-native 2026-10-28)', () => {
  // The exact clip set `victimMeleeReaction` can select (weapons/victim-melee.ts): the hita_N front
  // flinches and the KO skid/spin staggers by direction quarter. The ids are read from the generated
  // table (animation-index-data.ts), never guessed — this is the receive-side admission set too
  // (remote-ped-rig.ts REACTION_CLIPS). KO_SHOT_FACE (1205) stays out: the death route owns it.
  const REACTION_CLIPS: readonly [number, string, string][] = [
    [1170, 'ped', 'hita_1'],
    [1171, 'ped', 'hita_2'],
    [1172, 'ped', 'hita_3'],
    [1208, 'ped', 'ko_skid_back'],
    [1209, 'ped', 'ko_skid_front'],
    [1210, 'ped', 'ko_spin_l'],
    [1211, 'ped', 'ko_spin_r'],
  ];

  describe('negative cases', () => {
    it('there is no hita_4 and no KO skid/spin clip outside the four quarters', () => {
      expect(idOfClip('ped', 'hita_4')).toBeNull();
      expect(idOfClip('ped', 'ko_skid_left')).toBeNull();
      expect(idOfClip('ped', 'ko_spin_front')).toBeNull();
    });

    it('the neighbouring PED ids inside the 1170-1211 window belong to non-reaction clips', () => {
      expect(idOfClip('ped', 'hit_back')).toBe(1173);
      expect(idOfClip('ped', 'hit_r')).toBe(1178);
      expect(idOfClip('ped', 'idle_stance')).toBe(1189);
      expect(idOfClip('ped', 'ko_shot_face')).toBe(1205);
      expect(idOfClip('ped', 'ko_shot_front')).toBe(1206);
    });
  });

  describe('positive cases', () => {
    it.each(REACTION_CLIPS)('the reaction clip %s:%s is the wire id %i', (id, library, clip) => {
      expect(idOfClip(library, clip)).toBe(id);
    });

    it('every reaction id inverts back to its clip', () => {
      for (const [id, library, clip] of REACTION_CLIPS) {
        expect(animationOfId(id)).toEqual({ library, name: clip });
      }
    });
  });
});

describe('animation index against the library policy', () => {
  describe('negative cases', () => {
    it('reports the table libraries the policy does not know: only samp (SAMP:FISHINGIDLE, no samp.ifp exists)', () => {
      const unknown = [...tableLibraries()].filter((lib) => lib !== 'ped' && !POLICY_STEMS.has(lib));

      expect(unknown).toEqual(['samp']);
      expect(classifyAnimationLibrary('samp').kind).toBe('not-allowlisted');
    });

    it('never lets a denied library through a default policy, whatever id names it', () => {
      for (let id = 1; id <= animationIndexSize(); id += 1) {
        const animation = animationOfId(id)!;
        if ((ANIMATION_LIBRARY_POLICY.denied as readonly string[]).includes(animation.library)) {
          expect(classifyAnimationLibrary(animation.library, ['fighting', 'mission', 'vehicles', 'weapons']).kind).toBe(
            'denied',
          );
        }
      }
    });
  });

  describe('positive cases', () => {
    it('every other table library is PED, starter, opt-in or denied (132 table libraries, 130 classified + ped + samp)', () => {
      const libs = tableLibraries();
      expect(libs.size).toBe(132);
      let classified = 0;
      for (const lib of libs) {
        if (lib === 'ped' || lib === 'samp') continue;
        const verdict = classifyAnimationLibrary(lib, ['fighting', 'mission', 'vehicles', 'weapons']);
        expect(['allowed', 'denied']).toContain(verdict.kind);
        classified += 1;
      }
      expect(classified).toBe(130);
    });

    it('lists the policy libraries the table does not name (they cannot be selected by an AnimationID)', () => {
      const libs = tableLibraries();
      const absent = [...POLICY_STEMS].filter((stem) => !libs.has(stem)).sort();

      expect(absent).toEqual(ABSENT_FROM_TABLE);
    });

    it('every special-action library clip is a row of the table and its library is known to the policy', () => {
      const records = new Set(ANIMATION_INDEX_NAMES.map((record) => record.toLowerCase()));
      for (const entry of SPECIAL_ACTION_ANIMATIONS) {
        expect(records.has(`${entry.lib}:${entry.clip}`)).toBe(true);
        expect(POLICY_STEMS.has(entry.lib)).toBe(true);
      }
      expect(UNMAPPED_SPECIAL_ACTIONS.length).toBeGreaterThan(0);
    });
  });
});

/** Policy stems with no row in the SA-MP table: all three are denied adult libraries (measured, then pinned). */
const ABSENT_FROM_TABLE: string[] = ['blowjobz', 'sex', 'snm'];
