import { describe, expect, it } from 'vitest';

import { canopyDeployedOf, type ParachuteSnapshot } from '../../character/parachute';
import { animationOfId } from './animation-index';
import { parachuteAnimationId } from './parachute-sync';

const base: ParachuteSnapshot = {
  clip: 'fall_skydive', deployed: false, facing: 0, landing: null,
  openProgress: 0, phase: 'freefall', pitch: 0, sequence: 0,
};

describe('outgoing parachute animation', () => {
  it('maps freefall lateral clips to freefall IDs, never deployed IDs', () => {
    for (const [clip, name] of [['para_steerl', 'fall_skydive_l'], ['para_steerr', 'fall_skydive_r'], ['fall_skydive', 'fall_skydive'], ['fall_skydive_accel', 'fall_skydive_accel']]) {
      const id = parachuteAnimationId({ ...base, clip });
      expect(animationOfId(id)).toEqual({ library: 'parachute', name });
      expect(canopyDeployedOf(id!)).toBe(false);
    }
  });

  it('maps deploy and ride clips to their native table IDs', () => {
    for (const clip of ['para_open', 'para_float', 'para_decel', 'para_steerl', 'para_steerr']) {
      const id = parachuteAnimationId({ ...base, clip, deployed: true, phase: clip === 'para_open' ? 'deploy' : 'canopy' });
      expect(animationOfId(id)).toEqual({ library: 'parachute', name: clip });
      expect(canopyDeployedOf(id!)).toBe(true);
    }
  });

  it('omits inactive, landing and inconsistent or unknown phase clips', () => {
    expect(parachuteAnimationId(null)).toBeNull();
    expect(parachuteAnimationId({ ...base, phase: 'land', clip: 'fall_front' })).toBeNull();
    expect(parachuteAnimationId({ ...base, clip: 'para_open' })).toBeNull();
    expect(parachuteAnimationId({ ...base, phase: 'canopy', clip: 'fall_skydive' })).toBeNull();
  });
});
