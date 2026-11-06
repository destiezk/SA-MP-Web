import { describe, expect, it } from 'vitest';

import { vehicleTwinLifecycle, type VehicleTwinLifecycle } from './vehicle-twin-lifecycle';

const rolling: VehicleTwinLifecycle = {
  claimed: true,
  inCurrentInterior: true,
  modelId: 461,
  online: true,
  streamedModelId: 461,
};

describe('vehicle twin stream lifecycle', () => {
  describe('negative cases', () => {
    it('releases a fallen rider rolling twin immediately when its server id is destroyed', () => {
      expect(vehicleTwinLifecycle({ ...rolling, claimed: false, streamedModelId: undefined })).toBe('release');
    });
    it('cannot publish an old PCJ600 pose into a Dinghy reusing its numeric id', () => {
      expect(vehicleTwinLifecycle({ ...rolling, streamedModelId: 473 })).toBe('release');
    });
    it('releases a same-model replacement whose old world claim was removed', () => {
      expect(vehicleTwinLifecycle({ ...rolling, claimed: false })).toBe('release');
    });
    it('ends unoccupied ownership when the session closes', () => {
      expect(vehicleTwinLifecycle({ ...rolling, online: false })).toBe('release');
    });
    it('retires a passenger ride immediately when its vehicle leaves the current interior', () => {
      expect(vehicleTwinLifecycle({ ...rolling, inCurrentInterior: false })).toBe('release');
    });
    it('retires a destroyed occupied twin without requiring a clear natural exit doorway', () => {
      expect(vehicleTwinLifecycle({ ...rolling, claimed: false, streamedModelId: undefined })).toBe('release');
    });
    it('rejects an identical-model reincarnation even if an old claim has not yet been diffed', () => {
      expect(vehicleTwinLifecycle({ ...rolling, streamedGeneration: 2, streamGeneration: 1 })).toBe('release');
    });
  });

  describe('positive cases', () => {
    it('retains legitimate moving unoccupied sync while the original server vehicle exists', () => {
      expect(vehicleTwinLifecycle(rolling)).toBe('keep');
    });
    it('retains normal driver and passenger seating with the matching claimed model', () => {
      expect(vehicleTwinLifecycle({ ...rolling, streamedGeneration: 2, streamGeneration: 2 })).toBe('keep');
    });
  });
});
