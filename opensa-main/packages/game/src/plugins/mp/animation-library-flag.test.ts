import { describe, expect, it } from 'vitest';

import { ANIMATION_LIBRARIES_ENABLED } from './animation-library-flag';

describe('ANIMATION_LIBRARIES_ENABLED', () => {
  describe('negative cases', () => {
    it('is a plain boolean constant', () => {
      expect(typeof ANIMATION_LIBRARIES_ENABLED).toBe('boolean');
    });
  });

  describe('positive cases', () => {
    it('is on (slice 3.1: the flag flip; the browser gate of animation-library-wiring-2026-10-23 (historical report, removed) follows)', () => {
      expect(ANIMATION_LIBRARIES_ENABLED).toBe(true);
    });
  });
});
