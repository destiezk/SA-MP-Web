import { describe, expect, it } from 'vitest';

import { vehicleOccupantDeath, type VehicleOccupantState } from './vehicle-occupant-death';

const seated: VehicleOccupantState = {
  armour: 100,
  health: 100,
  inVehicle: true,
  leavingVehicle: false,
  sameVehicle: true,
};

describe('confirmed native automobile destruction occupant response', () => {
  describe('negative cases', () => {
    it('does not affect another vehicle or an occupant who completed ordinary exit', () => {
      expect(vehicleOccupantDeath({ ...seated, sameVehicle: false })).toBeNull();
      expect(vehicleOccupantDeath({ ...seated, inVehicle: false })).toBeNull();
      expect(
        vehicleOccupantDeath({ ...seated, inVehicle: false, leavingVehicle: true, sameVehicle: false }),
      ).toBeNull();
    });

    it('does not repeat a death or publish malformed health and armour', () => {
      for (const health of [0, -1, NaN, Infinity]) expect(vehicleOccupantDeath({ ...seated, health })).toBeNull();
      for (const armour of [-1, NaN, Infinity]) expect(vehicleOccupantDeath({ ...seated, armour })).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('kills a seated occupant directly while preserving all armour', () => {
      expect(vehicleOccupantDeath(seated)).toEqual({ armour: 100, health: 0, healthLoss: 100, weaponId: 51 });
      expect(vehicleOccupantDeath({ ...seated, armour: 0, health: 250 })).toEqual({
        armour: 0,
        health: 0,
        healthLoss: 250,
        weaponId: 51,
      });
    });

    it('includes a matching leave-car task until ordinary exit completes', () => {
      expect(vehicleOccupantDeath({ ...seated, inVehicle: false, leavingVehicle: true })).toEqual({
        armour: 100,
        health: 0,
        healthLoss: 100,
        weaponId: 51,
      });
    });

    it('does not mutate caller state and preserves authoritative values above ordinary limits', () => {
      const state = Object.freeze({ ...seated, armour: 1000, health: 500 });
      expect(vehicleOccupantDeath(state)).toEqual({ armour: 1000, health: 0, healthLoss: 500, weaponId: 51 });
      expect(state.health).toBe(500);
      expect(state.armour).toBe(1000);
    });
  });
});
