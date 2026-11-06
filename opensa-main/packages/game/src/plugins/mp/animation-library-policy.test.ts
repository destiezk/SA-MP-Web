import { describe, expect, it } from 'vitest';

import {
  ANIMATION_LIBRARY_POLICY,
  type AnimationLibraryTier,
  classifyAnimationLibrary,
} from './animation-library-policy';

const ALL_TIERS = Object.keys(ANIMATION_LIBRARY_POLICY.optIn) as AnimationLibraryTier[];
const OPT_IN_STEMS = ALL_TIERS.flatMap((tier) => [...ANIMATION_LIBRARY_POLICY.optIn[tier]]);

describe('classifyAnimationLibrary', () => {
  describe('negative cases', () => {
    it.each(ANIMATION_LIBRARY_POLICY.denied)('denies %s in lower, upper and mixed case', (stem) => {
      const mixed = stem.replace(/^./, (c) => c.toUpperCase());
      for (const name of [stem, stem.toUpperCase(), mixed]) {
        expect(classifyAnimationLibrary(name)).toEqual({ kind: 'denied', stem });
      }
    });

    it('denies a denied library even when every opt-in tier is enabled', () => {
      for (const stem of ANIMATION_LIBRARY_POLICY.denied) {
        expect(classifyAnimationLibrary(stem, ALL_TIERS).kind).toBe('denied');
      }
    });

    it('never treats PED as a library, in any case', () => {
      for (const name of ['PED', 'ped', 'Ped']) {
        expect(classifyAnimationLibrary(name, ALL_TIERS)).toEqual({ kind: 'ped' });
      }
    });

    it.each([
      ['empty string', ''],
      ['25 characters', 'a'.repeat(25)],
      ['parent path', '../x'],
      ['path separator', 'anim/dancing'],
      ['backslash', 'anim\\dancing'],
      ['file extension', 'dancing.ifp'],
      ['colon', 'dancing:x'],
      ['space', 'dan cing'],
      ['trailing newline', 'dancing\n'],
      ['non-ASCII letter', 'dancìng'],
      ['non-ASCII digit', 'dancing٣'],
      ['NUL byte', 'dancing\0'],
      ['leading NUL byte', '\0dancing'],
    ])('rejects %s before any lookup', (_label, name) => {
      expect(classifyAnimationLibrary(name, ALL_TIERS)).toEqual({ kind: 'invalid' });
    });

    it.each([
      ['null', null],
      ['undefined', undefined],
      ['number', 5],
      ['object', {}],
      ['array', ['dancing']],
      ['String object', new String('dancing')],
    ])('rejects a non-string (%s)', (_label, value) => {
      expect(classifyAnimationLibrary(value)).toEqual({ kind: 'invalid' });
    });

    it('does not allow an unknown name, a prototype key or a name that only contains a listed stem', () => {
      for (const name of ['nosuchlib', 'dancing2', 'xdancing', 'constructor', '__proto__', 'toString']) {
        expect(classifyAnimationLibrary(name, ALL_TIERS).kind).toBe('not-allowlisted');
      }
    });

    it('keeps every opt-in library off by default', () => {
      for (const stem of OPT_IN_STEMS) {
        expect(classifyAnimationLibrary(stem)).toEqual({ kind: 'not-allowlisted', stem });
      }
    });

    it('only honours the opt-in tier that was enabled', () => {
      expect(classifyAnimationLibrary('fat', ['weapons'])).toEqual({ kind: 'not-allowlisted', stem: 'fat' });
      expect(classifyAnimationLibrary('colt45', ['fighting'])).toEqual({ kind: 'not-allowlisted', stem: 'colt45' });
    });
  });

  describe('positive cases', () => {
    it('allows every starter library, case-insensitively', () => {
      for (const stem of ANIMATION_LIBRARY_POLICY.starter) {
        expect(classifyAnimationLibrary(stem)).toEqual({ kind: 'allowed', stem, tier: 'starter' });
        expect(classifyAnimationLibrary(stem.toUpperCase())).toEqual({ kind: 'allowed', stem, tier: 'starter' });
      }
    });

    it('accepts a 24 character name and a name with digits and underscores', () => {
      expect(classifyAnimationLibrary('a'.repeat(24))).toEqual({ kind: 'not-allowlisted', stem: 'a'.repeat(24) });
      expect(classifyAnimationLibrary('Cop_Ambient')).toEqual({
        kind: 'allowed',
        stem: 'cop_ambient',
        tier: 'starter',
      });
      expect(classifyAnimationLibrary('LAPDAN1')).toEqual({ kind: 'denied', stem: 'lapdan1' });
    });

    it('allows an opt-in library once its tier is enabled', () => {
      expect(classifyAnimationLibrary('FAT', ['fighting'])).toEqual({ kind: 'allowed', stem: 'fat', tier: 'fighting' });
      expect(classifyAnimationLibrary('colt45', ['weapons'])).toEqual({
        kind: 'allowed',
        stem: 'colt45',
        tier: 'weapons',
      });
    });
  });
});

describe('ANIMATION_LIBRARY_POLICY data', () => {
  describe('negative cases', () => {
    it('has no stem that is both allowed and denied', () => {
      const denied = new Set<string>(ANIMATION_LIBRARY_POLICY.denied);
      const allowed = [...ANIMATION_LIBRARY_POLICY.starter, ...OPT_IN_STEMS];
      expect(allowed.filter((stem) => denied.has(stem))).toEqual([]);
    });

    it('lists no stem twice across starter and opt-in tiers', () => {
      const all = [...ANIMATION_LIBRARY_POLICY.starter, ...OPT_IN_STEMS];
      expect(all.filter((stem, index) => all.indexOf(stem) !== index)).toEqual([]);
    });

    it('lists PED nowhere', () => {
      const all = [...ANIMATION_LIBRARY_POLICY.starter, ...OPT_IN_STEMS, ...ANIMATION_LIBRARY_POLICY.denied];
      expect(all).not.toContain('ped');
    });

    it('lists only lower-case charset-valid stems', () => {
      const all = [...ANIMATION_LIBRARY_POLICY.starter, ...OPT_IN_STEMS, ...ANIMATION_LIBRARY_POLICY.denied];
      for (const stem of all) {
        expect(stem).toMatch(/^[a-z0-9_]{1,24}$/);
      }
    });
  });

  describe('positive cases', () => {
    it('matches the design: 36 starter libraries and 9 denied', () => {
      expect(ANIMATION_LIBRARY_POLICY.starter).toHaveLength(36);
      expect(new Set(ANIMATION_LIBRARY_POLICY.starter).size).toBe(36);
      expect([...ANIMATION_LIBRARY_POLICY.denied]).toEqual([
        'sex',
        'blowjobz',
        'dildo',
        'lapdan1',
        'lapdan2',
        'lapdan3',
        'strip',
        'snm',
        'paulnmac',
      ]);
    });

    it('has the four opt-in tiers and an empty reserved clip filter', () => {
      expect(ALL_TIERS.sort()).toEqual(['fighting', 'mission', 'vehicles', 'weapons']);
      expect(ANIMATION_LIBRARY_POLICY.deniedClips).toEqual({});
    });
  });
});
