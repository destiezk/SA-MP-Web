import type { AnimationData } from '@samp-web/netcode/index.js';

import { describe, expect, it, vi } from 'vitest';

import { LocalScriptedAnimation } from './local-scripted-animation.js';
import { resetReportedAnimations } from './remote-ped-rig.js';

function anim(overrides: Partial<AnimationData> = {}): AnimationData {
  return {
    delta: 4.1,
    freeze: false,
    lib: 'PED',
    lockX: false,
    lockY: false,
    loop: true,
    name: 'handsup',
    time: 0,
    ...overrides,
  };
}

/** A clip library with a 2s `handsup`, a 1.5s `wave` and nothing else. */
function library(): { duration: (name: string) => number } {
  return {
    duration: (name: string): number => (name === 'handsup' ? 2 : name === 'wave' ? 1.5 : 0),
  };
}

describe('LocalScriptedAnimation', () => {
  describe('negative cases', () => {
    it('rejects a non-PED library without retaining a script (reported once)', () => {
      resetReportedAnimations();
      const warn = vi.fn();
      const owner = new LocalScriptedAnimation({ library: library(), warn });

      expect(owner.apply(anim({ lib: 'DANCING', name: 'dAN_Down_A' }), 1000)).toBe(false);
      expect(owner.presentation(1001)).toBeNull();
      expect(owner.holdsLocomotion(1001)).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('library "DANCING" is not available'));

      owner.apply(anim({ lib: 'DANCING', name: 'dAN_Down_A' }), 1100);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('rejects an unknown PED clip without retaining a script (reported once)', () => {
      resetReportedAnimations();
      const warn = vi.fn();
      const owner = new LocalScriptedAnimation({ library: library(), warn });

      expect(owner.apply(anim({ name: 'no_such_clip' }), 1000)).toBe(false);
      expect(owner.presentation(1001)).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('unknown ped.ifp clip "no_such_clip"'));
    });

    it('holds nothing before the first apply', () => {
      resetReportedAnimations();
      const owner = new LocalScriptedAnimation({ library: library() });

      expect(owner.presentation(0)).toBeNull();
      expect(owner.holdsLocomotion(0)).toBe(false);
      expect(owner.snapshot(0).clip).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('presents a looping untimed script forever and suspends locomotion', () => {
      resetReportedAnimations();
      const owner = new LocalScriptedAnimation({ library: library() });

      expect(owner.apply(anim(), 1000)).toBe(true);
      expect(owner.presentation(1001)).toEqual({ clip: 'handsup', fade: 1 / 4.1, held: false, loop: true });
      // Far past the clip's 2s natural length: a loop never ends by itself.
      expect(owner.presentation(1_000_000)).toEqual({ clip: 'handsup', fade: 1 / 4.1, held: false, loop: true });
      expect(owner.holdsLocomotion(1_000_000)).toBe(true);
    });

    it('clamps the blend delta into the crossfade like the remote rigs', () => {
      resetReportedAnimations();
      const owner = new LocalScriptedAnimation({ library: library() });

      owner.apply(anim({ delta: 0.001 }), 0); // 1/delta = 1000s → clamped to 1s
      expect(owner.presentation(1)?.fade).toBe(1);
      owner.apply(anim({ delta: 1000 }), 0); // 1/delta = 0.001s → clamped to 0.05s
      expect(owner.presentation(1)?.fade).toBe(0.05);
    });

    it('self-clears an unfrozen one-shot after its natural length and frees locomotion', () => {
      resetReportedAnimations();
      const owner = new LocalScriptedAnimation({ library: library() });

      owner.apply(anim({ loop: false, name: 'wave' }), 1000); // 1.5s clip
      expect(owner.holdsLocomotion(2499)).toBe(true);
      expect(owner.presentation(2500)).toBeNull();
      expect(owner.holdsLocomotion(2501)).toBe(false);
      expect(owner.snapshot(2501).clip).toBeNull();
    });

    it('freeze-holds the last frame past the end instead of ending', () => {
      resetReportedAnimations();
      const owner = new LocalScriptedAnimation({ library: library() });

      owner.apply(anim({ freeze: true, loop: false, name: 'wave' }), 1000);
      expect(owner.presentation(2499)).toEqual({ clip: 'wave', fade: 1 / 4.1, held: false, loop: false });
      expect(owner.presentation(2500)).toEqual({ clip: 'wave', fade: 1 / 4.1, held: true, loop: false });
      expect(owner.holdsLocomotion(10_000)).toBe(true);
    });

    it('ends a timed script at its SA-MP timer whatever the loop flag', () => {
      resetReportedAnimations();
      const owner = new LocalScriptedAnimation({ library: library() });

      owner.apply(anim({ time: 500 }), 1000);
      expect(owner.presentation(1499)?.clip).toBe('handsup');
      expect(owner.presentation(1500)).toBeNull();
    });

    it('clear() drops a looping script immediately', () => {
      resetReportedAnimations();
      const owner = new LocalScriptedAnimation({ library: library() });

      owner.apply(anim(), 1000);
      owner.clear();
      expect(owner.presentation(1001)).toBeNull();
      expect(owner.holdsLocomotion(1001)).toBe(false);
    });

    it('a later apply replaces the running script', () => {
      resetReportedAnimations();
      const owner = new LocalScriptedAnimation({ library: library() });

      owner.apply(anim(), 1000);
      owner.apply(anim({ loop: false, name: 'wave' }), 1200);
      expect(owner.presentation(1201)?.clip).toBe('wave');
      // Timed from the second request: ends at 1200 + 1500, not 1000 + 1500.
      expect(owner.presentation(2699)?.clip).toBe('wave');
      expect(owner.presentation(2700)).toBeNull();
    });

    it('records lockX/lockY in the snapshot without changing presentation', () => {
      resetReportedAnimations();
      const owner = new LocalScriptedAnimation({ library: library() });

      owner.apply(anim({ lockX: true }), 1000);
      const snapshot = owner.snapshot(1001);
      expect(snapshot).toMatchObject({
        clip: 'handsup',
        lockX: true,
        lockY: false,
        loop: true,
        phase: 'playing',
        startedAt: 1000,
        time: 0,
      });
      expect(owner.presentation(1001)?.clip).toBe('handsup');
    });
  });
});
