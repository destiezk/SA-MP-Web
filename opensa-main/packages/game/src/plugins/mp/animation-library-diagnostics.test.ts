import { AnimationClip, QuaternionKeyframeTrack } from 'three';
import { describe, expect, it } from 'vitest';

import { animationLibrariesSnapshot } from './animation-library-diagnostics';
import { createAnimationLibraryStore } from './animation-library-store';

const clip = (name: string): AnimationClip =>
  new AnimationClip(name, 1, [new QuaternionKeyframeTrack('Pelvis.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])]);

describe('animationLibrariesSnapshot', () => {
  describe('negative cases', () => {
    it('reports a disabled flag as nothing at all (no store, no rows, pending ignored)', () => {
      expect(animationLibrariesSnapshot(undefined, [{ lib: 'CARRY', name: 'liftup' }])).toEqual({
        enabled: false,
        libraries: [],
        pending: [],
        poseAnimations: {
          animationId: { ignored: 0, none: 0, pending: 0, playing: 0, unsupported: 0 },
          rigsWithAnimationId: 0,
          special: { ignored: 0, none: 0, pending: 0, playing: 0, unsupported: 0 },
        },
        totalClips: 0,
        totalKeyframeBytes: 0,
      });
    });

    it('marks denied and off-list libraries blocked and counts no clips for them', () => {
      const store = createAnimationLibraryStore({
        hasLibrary: () => true,
        loadAnimations: () => Promise.resolve(new Map([['x', clip('x')]])),
      });
      const rows = new Map(animationLibrariesSnapshot(store).libraries.map((row) => [row.lib, row]));

      expect(rows.get('sex')).toEqual({ clips: 0, keyframeBytes: 0, lib: 'sex', status: 'blocked' });
      expect(rows.get('fat')?.status).toBe('blocked');
      expect(rows.get('dancing')?.status).toBe('idle');
      expect(rows.size).toBe(133);
    });

    it('cuts server strings in pending rows to 48 characters', () => {
      const store = createAnimationLibraryStore({
        hasLibrary: () => true,
        loadAnimations: () => Promise.resolve(new Map()),
      });
      const [row] = animationLibrariesSnapshot(store, [{ lib: 'L'.repeat(200), name: 'n'.repeat(200) }]).pending;

      expect(row).toEqual({ lib: 'L'.repeat(48), name: 'n'.repeat(48) });
    });

    it('drops null pending entries', () => {
      const store = createAnimationLibraryStore({
        hasLibrary: () => true,
        loadAnimations: () => Promise.resolve(new Map()),
      });

      expect(animationLibrariesSnapshot(store, [null, { lib: 'CARRY', name: 'liftup' }, null]).pending).toEqual([
        { lib: 'CARRY', name: 'liftup' },
      ]);
    });
  });

  describe('positive cases', () => {
    it('counts clips and keyframe bytes per loaded library', async () => {
      const store = createAnimationLibraryStore({
        hasLibrary: (ifp) => ifp === 'carry.ifp' || ifp === 'wop.ifp',
        loadAnimations: (ifp) =>
          Promise.resolve(
            new Map(
              ifp === 'carry.ifp'
                ? [
                    ['liftup', clip('liftup')],
                    ['putdwn', clip('putdwn')],
                  ]
                : [['dance_loop', clip('dance_loop')]],
            ),
          ),
      });
      await store.request('CARRY');
      await store.request('wop');

      const snapshot = animationLibrariesSnapshot(store);
      const rows = new Map(snapshot.libraries.map((row) => [row.lib, row]));

      expect(snapshot.enabled).toBe(true);
      expect(rows.get('carry')).toEqual({
        clips: 2,
        keyframeBytes: 2 * (2 * 4 + 8 * 4),
        lib: 'carry',
        status: 'ready',
      });
      expect(rows.get('wop')).toMatchObject({ clips: 1, status: 'ready' });
      expect(rows.get('dancing')?.status).toBe('unavailable');
      expect(snapshot.totalClips).toBe(3);
      expect(snapshot.totalKeyframeBytes).toBe(3 * (2 * 4 + 8 * 4));
    });
  });
});
