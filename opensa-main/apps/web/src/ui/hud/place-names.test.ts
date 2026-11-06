import { describe, expect, it } from 'vitest';

import {
  createPlaceNames,
  MAX_STEP_MS,
  type PlaceNameAlphas,
  type PlaceNames,
  placeNamesActive,
  type PlaceNamesInput,
  stepPlaceNames,
} from './place-names';

const STEP = 10;
const base: PlaceNamesInput = { aircraft: false, dtMs: STEP, messageUp: false, vehicle: null, zone: '' };

/** Steps `ms` of 10 ms frames with a fixed input; returns the alphas of the last frame. */
function run(names: PlaceNames, ms: number, input: Partial<PlaceNamesInput> = {}): PlaceNameAlphas {
  let alphas: PlaceNameAlphas = { vehicle: 0, zone: 0 };
  for (let elapsed = 0; elapsed < ms; elapsed += STEP) {
    alphas = stepPlaceNames(names, { ...base, ...input });
  }

  return alphas;
}

describe('stepPlaceNames', () => {
  describe('negative cases', () => {
    it('draws nothing and never starts without a zone or a vehicle', () => {
      const names = createPlaceNames();
      expect(run(names, 5000)).toEqual({ vehicle: 0, zone: 0 });
      expect(names.zone.state).toBe('hidden');
      expect(names.vehicle.state).toBe('hidden');
    });

    it('does not draw or advance the area name in a plane or helicopter, and starts it once out', () => {
      const names = createPlaceNames();
      expect(run(names, 2000, { aircraft: true, zone: 'Ganton' }).zone).toBe(0);
      expect(names.zone.state).toBe('hidden');
      expect(run(names, 500, { zone: 'Ganton' }).zone).toBeCloseTo(0.5, 1);
    });

    it('does not retrigger for the same zone after the label ended, nor after a pass through no zone', () => {
      const names = createPlaceNames();
      run(names, 4200, { zone: 'Ganton' });
      expect(names.zone.state).toBe('hidden');
      expect(run(names, 2000, { zone: 'Ganton' }).zone).toBe(0);
      run(names, 200, { zone: '' });
      expect(run(names, 2000, { zone: 'Ganton' }).zone).toBe(0);
    });

    it('ignores a zone change while the label is up and shows the new zone only after it ended', () => {
      const names = createPlaceNames();
      run(names, 2000, { zone: 'Ganton' });
      run(names, 200, { zone: 'Idlewood' });
      expect(names.zone.state).toBe('show'); // not a switch: the new zone is not even accepted yet
      expect(names.zone.name).toBe('Ganton');
      run(names, 800, { zone: 'Idlewood' });
      expect(names.zone.printed).toBe('Ganton');
      run(names, 1500, { zone: 'Idlewood' }); // the Ganton label ends (4 s), then Idlewood fades in
      expect(names.zone.printed).toBe('Idlewood');
      expect(names.zone.state).not.toBe('hidden');
    });

    it('draws no area name while a bottom-right or white middle message is up, and never shows it afterwards', () => {
      const names = createPlaceNames();
      expect(run(names, 3000, { messageUp: true, zone: 'Ganton' }).zone).toBe(0);
      expect(run(names, 3000, { zone: 'Ganton' }).zone).toBe(0);
      expect(names.zone.state).toBe('hidden');
    });

    it('treats NaN, negative and infinite steps as no time and caps a long gap', () => {
      const names = createPlaceNames();
      for (const dtMs of [Number.NaN, -50, Number.NEGATIVE_INFINITY]) {
        stepPlaceNames(names, { ...base, dtMs, zone: 'Ganton' });
      }
      expect(names.zone.fadeMs).toBe(0);
      stepPlaceNames(names, { ...base, dtMs: 60_000, zone: 'Ganton' });
      expect(names.zone.fadeMs).toBe(MAX_STEP_MS);
    });

    it('resets the vehicle label when the player leaves the vehicle, so re-entering shows it again', () => {
      const names = createPlaceNames();
      run(names, 4500, { vehicle: 'Infernus' });
      expect(names.vehicle.state).toBe('hidden');
      expect(run(names, 500, { vehicle: 'Infernus' }).vehicle).toBe(0);
      run(names, 20, { vehicle: null });
      expect(names.vehicle.last).toBeNull();
      expect(run(names, 500, { vehicle: 'Infernus' }).vehicle).toBeCloseTo(0.5, 1);
    });
  });

  describe('positive cases', () => {
    it('fades the area name in over 1 s, holds until 3 s, fades out over 1 s (Hud.cpp:460-518)', () => {
      const names = createPlaceNames();
      const alphas: number[] = [];
      for (let ms = 0; ms < 4300; ms += STEP) {
        alphas.push(stepPlaceNames(names, { ...base, zone: 'Ganton' }).zone);
      }
      const at = (seconds: number): number => alphas[Math.round((seconds * 1000) / STEP) - 1];
      expect(at(0.5)).toBeCloseTo(0.5, 1);
      expect(at(1.2)).toBe(1);
      expect(at(2.9)).toBe(1);
      expect(at(3.5)).toBeCloseTo(0.5, 1);
      expect(at(4.2)).toBe(0);
      expect(names.zone.printed).toBe('Ganton');
    });

    it('fades the vehicle name the same way (Hud.cpp:1286-1325)', () => {
      const names = createPlaceNames();
      expect(run(names, 500, { vehicle: 'Infernus' }).vehicle).toBeCloseTo(0.5, 1);
      expect(run(names, 1000, { vehicle: 'Infernus' }).vehicle).toBe(1);
      expect(run(names, 1000, { vehicle: 'Infernus' }).vehicle).toBe(1);
      expect(run(names, 1000, { vehicle: 'Infernus' }).vehicle).toBeCloseTo(0.5, 1);
      expect(run(names, 700, { vehicle: 'Infernus' }).vehicle).toBe(0);
      expect(names.vehicle.state).toBe('hidden');
    });

    it('fades the area name out when the vehicle name starts, and the vehicle name out when the area name starts', () => {
      const names = createPlaceNames();
      run(names, 1500, { zone: 'Ganton' });
      expect(names.zone.state).toBe('show');
      run(names, 20, { vehicle: 'Infernus', zone: 'Ganton' });
      expect(names.zone.state).toBe('fade-out');
      expect(names.vehicle.state).toBe('fade-in');

      const other = createPlaceNames();
      run(other, 1500, { vehicle: 'Infernus' });
      run(other, 20, { vehicle: 'Infernus', zone: 'Ganton' });
      expect(other.vehicle.state).toBe('fade-out');
      expect(other.zone.state).toBe('fade-in');
    });

    it('switches a vehicle name: the old one fades out first, then the new one fades in', () => {
      const names = createPlaceNames();
      run(names, 1500, { vehicle: 'Infernus' });
      run(names, 10, { vehicle: 'Banshee' });
      expect(names.vehicle.state).toBe('switch');
      expect(names.vehicle.printed).toBe('Infernus');
      run(names, 1100, { vehicle: 'Banshee' });
      expect(names.vehicle.printed).toBe('Banshee');
      expect(names.vehicle.state).toBe('fade-in');
    });
  });
});

describe('placeNamesActive', () => {
  describe('negative cases', () => {
    it('is idle with nothing to show, with a finished label and with a zone waiting inside an aircraft', () => {
      const names = createPlaceNames();
      expect(placeNamesActive(names, { aircraft: false, vehicle: null, zone: '' })).toBe(false);
      expect(placeNamesActive(names, { aircraft: true, vehicle: null, zone: 'Ganton' })).toBe(false);
      run(names, 4500, { zone: 'Ganton' });
      expect(placeNamesActive(names, { aircraft: false, vehicle: null, zone: 'Ganton' })).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('is active while a label is up and while a new name is waiting to start', () => {
      const names = createPlaceNames();
      expect(placeNamesActive(names, { aircraft: false, vehicle: null, zone: 'Ganton' })).toBe(true);
      expect(placeNamesActive(names, { aircraft: false, vehicle: 'Infernus', zone: '' })).toBe(true);
      run(names, 500, { zone: 'Ganton' });
      expect(placeNamesActive(names, { aircraft: false, vehicle: null, zone: 'Ganton' })).toBe(true);
    });
  });
});
