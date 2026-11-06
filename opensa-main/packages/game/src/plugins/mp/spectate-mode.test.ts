import type { TrackedSpectate } from '@samp-web/client/samp-session.js';

import { describe, expect, it } from 'vitest';

import {
  classifySpectateMode,
  SPECTATE_MODE_FIXED,
  SPECTATE_MODE_NORMAL,
  SPECTATE_MODE_SIDE,
  spectateCameraPlan,
} from './spectate-mode';

const player = (mode: number): TrackedSpectate => ({ enabled: true, target: { kind: 'player', mode, playerId: 4 } });
const vehicle = (mode: number): TrackedSpectate => ({ enabled: true, target: { kind: 'vehicle', mode, vehicleId: 9 } });

describe('classifySpectateMode', () => {
  describe('negative cases', () => {
    it('treats 0, out-of-range, fractional, non-finite and non-number values as unknown', () => {
      for (const raw of [0, 4, 255, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '1', null, undefined]) {
        expect(classifySpectateMode(raw)).toBe('unknown');
      }
    });
  });

  describe('positive cases', () => {
    it('maps the open.mp constants 1/2/3', () => {
      expect([SPECTATE_MODE_NORMAL, SPECTATE_MODE_FIXED, SPECTATE_MODE_SIDE]).toEqual([1, 2, 3]);
      expect(classifySpectateMode(1)).toBe('normal');
      expect(classifySpectateMode(2)).toBe('fixed');
      expect(classifySpectateMode(3)).toBe('side');
    });
  });
});

describe('spectateCameraPlan', () => {
  describe('negative cases', () => {
    it('has no plan while not spectating, even with a stale target', () => {
      expect(spectateCameraPlan({ enabled: false, target: null }, false)).toBeNull();
      expect(spectateCameraPlan({ enabled: false, target: { kind: 'player', mode: 1, playerId: 4 } }, true)).toBeNull();
    });

    it('follows self and honours nothing while enabled without a target yet (124 before 126)', () => {
      expect(spectateCameraPlan({ enabled: true, target: null }, false)).toEqual({
        follow: 'self',
        honoured: false,
        kind: 'unknown',
      });
    });

    it('falls back to self when the target entity is gone (left, died out of stream, invalid id)', () => {
      expect(spectateCameraPlan(player(1), false)).toEqual({ follow: 'self', honoured: false, kind: 'normal' });
      expect(spectateCameraPlan(vehicle(1), false)).toEqual({ follow: 'self', honoured: false, kind: 'normal' });
    });

    it('does not honour FIXED, SIDE or an unknown mode: they follow like NORMAL but report ignored', () => {
      expect(spectateCameraPlan(player(2), true)).toEqual({ follow: 'target', honoured: false, kind: 'fixed' });
      expect(spectateCameraPlan(vehicle(3), true)).toEqual({ follow: 'target', honoured: false, kind: 'side' });
      expect(spectateCameraPlan(player(77), true)).toEqual({ follow: 'target', honoured: false, kind: 'unknown' });
    });
  });

  describe('positive cases', () => {
    it('honours NORMAL on a live player or vehicle target', () => {
      expect(spectateCameraPlan(player(1), true)).toEqual({ follow: 'target', honoured: true, kind: 'normal' });
      expect(spectateCameraPlan(vehicle(1), true)).toEqual({ follow: 'target', honoured: true, kind: 'normal' });
    });

    it('re-plans across a mode transition on the same target', () => {
      expect(spectateCameraPlan(player(1), true)?.kind).toBe('normal');
      expect(spectateCameraPlan(player(3), true)?.kind).toBe('side');
      expect(spectateCameraPlan(player(1), true)?.honoured).toBe(true);
    });
  });
});
