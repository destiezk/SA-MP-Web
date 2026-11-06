import { describe, expect, it } from 'vitest';

import { vehicleKind } from './vehicle-kind';
import { vehicleRiderPose } from './vehicle-rider-pose';

describe('vehicle rider classification and native animation groups', () => {
  describe('negative cases', () => {
    it.each(['trailer', 'monster', 'fakebike', ''])('keeps %s outside supported simulation kinds', (type) => {
      expect(vehicleKind(type)).toBe('unsupported');
    });

    it.each(['../bmx', 'bmx.ifp', 'bikesjunk', 'junkbmx', '', 'hydra'])(
      'rejects unrecognized bank %s and uses the appropriate native default',
      (group) => {
        expect(vehicleRiderPose('bike', group).bank).toBe('bikes.ifp');
        expect(vehicleRiderPose('bicycle', group).bank).toBe('bmx.ifp');
      },
    );

    it.each(['bikes', '../quad', 'quad.ifp', '', undefined])(
      'never takes the quad bank from an arbitrary group string (%s)',
      (group) => {
        expect(vehicleRiderPose('quad', group).bank).toBe('quad.ifp');
      },
    );

    it('does not use a quad animation bank for cars or bikes', () => {
      expect(vehicleRiderPose('car', 'quad')).toEqual({ ride: 'car_sit' });
      expect(vehicleRiderPose('bike', 'quad').bank).toBe('bikes.ifp');
    });

    it('does not use a bike animation bank for cars, boats or unsupported models', () => {
      expect(vehicleRiderPose('car', 'bikes')).toEqual({ ride: 'car_sit' });
      expect(vehicleRiderPose('boat', 'bikes')).toEqual({ ride: 'drive_boat' });
      expect(vehicleRiderPose('unsupported', 'bikes')).toEqual({ ride: 'car_sit' });
    });
  });

  describe('positive cases', () => {
    it.each([
      ['car', 'car'],
      ['BIKE', 'bike'],
      ['bmx', 'bicycle'],
      ['boat', 'boat'],
      ['PLANE', 'plane'],
      ['TRAIN', 'train'],
    ] as const)('classifies the native vehicles.ide type %s as %s', (type, kind) => {
      expect(vehicleKind(type)).toBe(kind);
    });

    it.each(['bikes', 'biked', 'bikeh', 'bikev', 'bmx', 'choppa', 'mtb'])(
      'keeps real %s IFP bank and original ride/entry/exit clip keys',
      (group) => {
        expect(
          vehicleRiderPose(group === 'bmx' || group === 'choppa' || group === 'mtb' ? 'bicycle' : 'bike', group),
        ).toEqual({
          bank: `${group}.ifp`,
          enter: `${group}_jumponl`,
          exit: `${group}_getofflhs`,
          ride: `${group}_ride`,
        });
      },
    );

    it('uses the native quad.ifp ride, geton and getoff clips (native names QUAD_ride / QUAD_geton_LHS / QUAD_getoff_LHS)', () => {
      expect(vehicleRiderPose('quad', 'quad')).toEqual({
        bank: 'quad.ifp',
        enter: 'quad_geton_lhs',
        exit: 'quad_getoff_lhs',
        passenger: 'quad_passenger',
        ride: 'quad_ride',
      });
    });

    it('seats a helicopter pilot with the generic car pose (the heli ide group is null)', () => {
      expect(vehicleRiderPose('heli')).toEqual({ ride: 'car_sit' });
    });

    it('uses the existing ped bank for boats', () => {
      expect(vehicleRiderPose('boat')).toEqual({ ride: 'drive_boat' });
    });
  });
});
