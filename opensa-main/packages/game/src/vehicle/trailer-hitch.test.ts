import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import {
  FARMTR1,
  findHitch,
  HITCH_LIMIT_XY,
  HITCH_LIMIT_Z,
  HITCH_SCAN_RADIUS,
  type HitchCandidate,
  HitchTracker,
  REARM_DISTANCE,
  type TowPose,
  towBarLocal,
} from './trailer-hitch';

const LINERUNNER = 403;
const ARTICT1 = 435;
const SENTINEL = 405;
/** Aligned centre distance behind the cab: bar y -2.882 minus hookup y 6.139 (cab and trailer share a heading). */
const ALIGNED_GAP = 2.882 + 6.139;
/** The tow bar and the hookup differ in z by 0.185 - 0.096 at equal origins. */
const GROUND_Z = 10;

const identity = (): Quaternion => new Quaternion();
const yaw = (rad: number): Quaternion => new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), rad);

const cabPose = (model = LINERUNNER, rotation = identity(), x = 0, y = 0, z = GROUND_Z): TowPose => ({
  model,
  position: new Vector3(x, y, z),
  rotation,
});

/** A trailer behind a north-facing cab: origin `gap` metres south of the cab, `dx` sideways, `dz` higher. */
const trailerBehind = (gap: number, dx = 0, dz = 0, id = 7, model = ARTICT1): HitchCandidate => ({
  id,
  model,
  position: new Vector3(dx, -gap, GROUND_Z + dz),
  rotation: identity(),
});

describe('findHitch', () => {
  describe('negative cases', () => {
    it('does not hitch with a plain car (no tow bar)', () => {
      expect(findHitch(cabPose(SENTINEL), [trailerBehind(ALIGNED_GAP)])).toBeNull();
    });

    it('does not hitch FARMTR1 even when aligned', () => {
      expect(findHitch(cabPose(LINERUNNER), [trailerBehind(ALIGNED_GAP, 0, 0, 7, FARMTR1)])).toBeNull();
    });

    it('does not hitch a model without a hitch dummy', () => {
      expect(findHitch(cabPose(LINERUNNER), [trailerBehind(ALIGNED_GAP, 0, 0, 7, 560)])).toBeNull();
    });

    it('does not hitch a utility to an articulated trailer or a baggage tug to one', () => {
      expect(findHitch(cabPose(552), [trailerBehind(3.2 + 2.085)])).toBeNull();
      expect(findHitch(cabPose(485), [trailerBehind(1.7 + 6.139)])).toBeNull();
    });

    it('rejects a planar gap just beyond 0.4 m, along and across the cab', () => {
      expect(findHitch(cabPose(), [trailerBehind(ALIGNED_GAP + 0.41)])).toBeNull();
      expect(findHitch(cabPose(), [trailerBehind(ALIGNED_GAP, 0.41)])).toBeNull();
      expect(HITCH_LIMIT_XY).toBe(0.4);
    });

    it('rejects a vertical gap of exactly the limit', () => {
      // hitch.z - bar.z at equal origins is (-0.096) - (-0.185) = 0.089
      expect(findHitch(cabPose(), [trailerBehind(ALIGNED_GAP, 0, HITCH_LIMIT_Z - 0.089)])).toBeNull();
      expect(findHitch(cabPose(), [trailerBehind(ALIGNED_GAP, 0, 1.0)])).toBeNull();
      expect(HITCH_LIMIT_Z).toBe(1.0);
      expect(findHitch(cabPose(), [trailerBehind(ALIGNED_GAP, 0, -HITCH_LIMIT_Z - 0.089)])).toBeNull();
    });

    it('rejects a far trailer (the 10 m scan radius is subsumed by the 0.4 m bar match for every tow-bar model)', () => {
      expect(HITCH_SCAN_RADIUS).toBe(10);
      expect(findHitch(cabPose(), [trailerBehind(ALIGNED_GAP + HITCH_SCAN_RADIUS + 1)])).toBeNull();
    });

    it('rejects a trailer facing the wrong way (hitch at the far end)', () => {
      const flipped: HitchCandidate = { ...trailerBehind(ALIGNED_GAP), rotation: yaw(Math.PI) };
      expect(findHitch(cabPose(), [flipped])).toBeNull();
    });

    it('returns null for an empty candidate list', () => {
      expect(findHitch(cabPose(), [])).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('hitches an aligned Linerunner and artict1', () => {
      const link = findHitch(cabPose(), [trailerBehind(ALIGNED_GAP)]);
      expect(link?.trailerId).toBe(7);
      expect(link?.distanceXY).toBeCloseTo(0, 6);
    });

    it('hitches just inside the planar and vertical limits', () => {
      expect(findHitch(cabPose(), [trailerBehind(ALIGNED_GAP + 0.39)])).not.toBeNull();
      expect(findHitch(cabPose(), [trailerBehind(ALIGNED_GAP, 0.39)])).not.toBeNull();
      expect(findHitch(cabPose(), [trailerBehind(ALIGNED_GAP, 0, HITCH_LIMIT_Z - 0.089 - 0.02)])).not.toBeNull();
    });

    it('works for the tanker, road train, utility and baggage cabs with their own trailers', () => {
      expect(findHitch(cabPose(514), [trailerBehind(3.549 + 6.818, 0, 0.1, 3, 584)])).not.toBeNull();
      expect(findHitch(cabPose(515), [trailerBehind(3.327 + 6.139, 0, 0, 3, 450)])).not.toBeNull();
      expect(findHitch(cabPose(552), [trailerBehind(3.218 + 2.085, 0, 0, 3, 611)])).not.toBeNull();
      expect(findHitch(cabPose(485), [trailerBehind(1.704 + 2.247, 0, 0, 3, 606)])).not.toBeNull();
    });

    it('follows the cab heading (poses rotated 90 degrees)', () => {
      const rotation = yaw(Math.PI / 2); // cab now faces -X; "behind" is +X
      const cab = cabPose(LINERUNNER, rotation, 100, 50);
      const trailer: HitchCandidate = {
        id: 9,
        model: ARTICT1,
        position: new Vector3(100 + ALIGNED_GAP, 50, GROUND_Z),
        rotation,
      };
      expect(findHitch(cab, [trailer])?.trailerId).toBe(9);
    });

    it('picks the nearest of two matching trailers', () => {
      const link = findHitch(cabPose(), [trailerBehind(ALIGNED_GAP, 0.05, 0, 2), trailerBehind(ALIGNED_GAP, 0.3, 0, 1)]);
      expect(link?.trailerId).toBe(2);
    });

    it('snaps the seeded rigid offset so the hitch lands exactly on the tow bar', () => {
      const cab = cabPose(LINERUNNER, yaw(0.7), 20, -30);
      const trailerRotation = yaw(0.7 + 0.1);
      // build a trailer whose hitch is 0.2 m off the bar in the cab's lateral axis
      const offsetHitch = new Vector3(0.2, 0, 0).applyQuaternion(cab.rotation);
      const bar = new Vector3(0, -2.882, -0.185).applyQuaternion(cab.rotation).add(cab.position).add(offsetHitch);
      const hookup = new Vector3(0, 6.139, -0.096).applyQuaternion(trailerRotation);
      const trailer: HitchCandidate = { id: 4, model: ARTICT1, position: bar.clone().sub(hookup), rotation: trailerRotation };
      const link = findHitch(cab, [trailer]);
      expect(link).not.toBeNull();
      const seeded = new Vector3(...link!.offsetPosition).applyQuaternion(cab.rotation).add(cab.position);
      const seededRotation = cab.rotation.clone().multiply(link!.offsetRotation);
      const seededHitch = new Vector3(0, 6.139, -0.096).applyQuaternion(seededRotation).add(seeded);
      expect(seededHitch.distanceTo(new Vector3(0, -2.882, -0.185).applyQuaternion(cab.rotation).add(cab.position))).toBeCloseTo(0, 6);
      expect(seededRotation.angleTo(trailerRotation)).toBeCloseTo(0, 6);
    });
  });
});

describe('towBarLocal', () => {
  describe('negative cases', () => {
    it('has no bar for an ordinary car, a tractor or an unknown model', () => {
      expect(towBarLocal(SENTINEL, ARTICT1)).toBeNull();
      expect(towBarLocal(531, 610)).toBeNull();
      expect(towBarLocal(0, 0)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('gives the Linerunner misc_a frame', () => {
      expect(towBarLocal(LINERUNNER, ARTICT1)).toEqual([0, -2.882, -0.185]);
    });
  });
});

describe('HitchTracker', () => {
  const aligned = (): { cab: TowPose; trailers: HitchCandidate[] } => ({
    cab: cabPose(),
    trailers: [trailerBehind(ALIGNED_GAP)],
  });

  describe('negative cases', () => {
    it('does not scan for a cab without a tow bar', () => {
      const { trailers } = aligned();
      expect(new HitchTracker().scan(cabPose(SENTINEL), trailers)).toBeNull();
    });

    it('ignores a trailer the server already towed', () => {
      const tracker = new HitchTracker();
      tracker.attach(1, 7);
      const { cab, trailers } = aligned();
      expect(tracker.scan(cab, trailers)).toBeNull();
    });

    it('ignores a just-unhitched trailer until the cab backs away', () => {
      const tracker = new HitchTracker();
      tracker.unhitch(7);
      const { cab, trailers } = aligned();
      expect(tracker.scan(cab, trailers)).toBeNull();
      const near = cabPose(LINERUNNER, identity(), 0, 1.8);
      expect(tracker.scan(near, trailers)).toBeNull();
      const slightlyOff = cabPose(LINERUNNER, identity(), 0, 0.3); // inside 0.4 m of the hitch but under REARM_DISTANCE
      expect(tracker.scan(slightlyOff, trailers)).toBeNull();
    });

    it('does not rehitch after the trailer is marked towed again', () => {
      const tracker = new HitchTracker();
      const { cab, trailers } = aligned();
      expect(tracker.scan(cab, trailers)?.trailerId).toBe(7);
      tracker.attach(1, 7);
      expect(tracker.scan(cab, trailers)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('hitches a loose aligned trailer', () => {
      const { cab, trailers } = aligned();
      expect(new HitchTracker().scan(cab, trailers)?.trailerId).toBe(7);
    });

    it('re-arms the unhitched trailer after the cab drives REARM_DISTANCE away and back', () => {
      const tracker = new HitchTracker();
      tracker.unhitch(7);
      const { cab, trailers } = aligned();
      const away = cabPose(LINERUNNER, identity(), 0, 2.5);
      expect(REARM_DISTANCE).toBe(2);
      expect(tracker.scan(away, trailers)).toBeNull();
      expect(tracker.scan(cab, trailers)?.trailerId).toBe(7);
    });

    it('treats a trailer whose cab detached (RPC 149) as scannable again, and only that cab\'s trailers', () => {
      const tracker = new HitchTracker();
      tracker.attach(1, 7);
      tracker.attach(2, 8);
      tracker.detach(1);
      expect(tracker.isTowed(8)).toBe(true);
      const { cab, trailers } = aligned();
      expect(tracker.scan(cab, trailers)?.trailerId).toBe(7);
    });

    it('reset forgets towed and blocked trailers', () => {
      const tracker = new HitchTracker();
      tracker.attach(1, 7);
      tracker.unhitch(8);
      tracker.reset();
      expect(tracker.isTowed(7)).toBe(false);
      const { cab, trailers } = aligned();
      expect(tracker.scan(cab, trailers)?.trailerId).toBe(7);
    });
  });
});
