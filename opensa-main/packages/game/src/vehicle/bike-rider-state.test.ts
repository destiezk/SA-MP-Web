import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { bicycleRidingPose, bikeRiderReleaseVelocity, evaluateBikeFallOff } from './bike-rider-state';

const state = {
  grounded: true,
  previousVelocity: [0, 12, 0] as const,
  rotation: [0, 0, 0, 1] as const,
  severeTiltSeconds: 0,
  step: 1 / 60,
  velocity: [0, 11.8, 0] as const,
};

describe('bike rider fall-off', () => {
  describe('negative cases', () => {
    it('does not confuse normal braking, a new seat, a render stall or airborne speed change with collision', () => {
      expect(evaluateBikeFallOff(state).reason).toBeNull();
      expect(evaluateBikeFallOff({ ...state, previousVelocity: null, velocity: [0, 0, 0] }).reason).toBeNull();
      expect(evaluateBikeFallOff({ ...state, step: 0.3, velocity: [0, 0, 0] }).reason).toBeNull();
      expect(evaluateBikeFallOff({ ...state, grounded: false, velocity: [0, 0, 0] }).reason).toBeNull();
    });

    it('does not eject during a supported native lean or single transient steep pose', () => {
      const rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), (55 * Math.PI) / 180).toArray();
      expect(evaluateBikeFallOff({ ...state, rotation, severeTiltSeconds: 1 }).reason).toBeNull();
      expect(evaluateBikeFallOff({ ...state, rotation: [1, 0, 0, 0] }).reason).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('recognizes a high-speed grounded impact and sustained near-inverted pose', () => {
      expect(evaluateBikeFallOff({ ...state, velocity: [0, 2, 0] }).reason).toBe('impact');
      expect(evaluateBikeFallOff({ ...state, rotation: [1, 0, 0, 0], severeTiltSeconds: 0.24 }).reason).toBe('tilt');
    });

    it('inherits the physical seat point momentum including chassis angular velocity', () => {
      expect(bikeRiderReleaseVelocity([0, 12, 0], [1, 0, 0], [0, -0.4, 0.5])).toEqual([0, 11.5, -0.4]);
    });
  });
});

describe('native bicycle pedalling', () => {
  describe('negative cases', () => {
    it('coasts and brakes in the source ride pose without pedalling', () => {
      expect(bicycleRidingPose('mtb_ride', 10, 0, false, false)).toEqual({ clip: 'mtb_ride', speed: 1 });
      expect(bicycleRidingPose('choppa_ride', 10, 1, true, true)).toEqual({ clip: 'choppa_ride', speed: 1 });
    });
  });

  describe('positive cases', () => {
    it('selects source pedal/sprint clips and bounds cadence by actual motion', () => {
      expect(bicycleRidingPose('mtb_ride', 4, 1, false, false)).toEqual({ clip: 'mtb_pedal', speed: 1 });
      expect(bicycleRidingPose('choppa_ride', 14, 1, false, true)).toEqual({ clip: 'choppa_sprint', speed: 2 });
      expect(bicycleRidingPose('bmx_ride', 0, 1, false, false).speed).toBe(0.6);
    });
  });
});
