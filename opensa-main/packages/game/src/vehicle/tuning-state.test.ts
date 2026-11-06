import { describe, expect, it } from 'vitest';

import { VehicleTuningState } from './tuning-state';

describe('VehicleTuningState', () => {
  describe('negative cases', () => {
    it('rejects an id that is not a component and stores nothing', () => {
      const state = new VehicleTuningState('sultan');

      expect(state.add(999)).toEqual({ ok: false, reason: 'unknown-component' });
      expect(state.add(Number.NaN)).toEqual({ ok: false, reason: 'unknown-component' });
      expect(state.add(1194)).toEqual({ ok: false, reason: 'unknown-component' });
      expect(state.componentIds()).toEqual([]);
      expect(state.revision).toBe(0);
    });

    it('rejects a component carmods.dat does not allow on the model', () => {
      const state = new VehicleTuningState('sultan');

      expect(state.add(1034)).toEqual({ ok: false, reason: 'not-valid-for-model' });
      expect(state.componentIds()).toEqual([]);
    });

    it('rejects everything for a model without a carmods row', () => {
      expect(new VehicleTuningState('bus').add(1008)).toEqual({ ok: false, reason: 'not-valid-for-model' });
    });

    it('removing a component that is not installed changes nothing', () => {
      const state = new VehicleTuningState('sultan');
      state.add(1008);
      const revision = state.revision;

      expect(state.remove(1000)).toEqual([]);
      expect(state.remove(5)).toEqual([]);
      expect(state.componentIds()).toEqual([1008]);
      expect(state.revision).toBe(revision);
    });

    it.each([0, 5, 255, 256, -1, 1.5, Number.NaN])('treats stream paintjob %s as no paintjob', (value) => {
      const state = new VehicleTuningState('sultan');
      state.setPaintjob(value);

      expect(state.snapshot().paintjob).toBeNull();
    });

    it('drops invalid entries when seeding from a pool row', () => {
      const state = new VehicleTuningState('bravura');
      state.seed([0, 1034, 1008, 5, 1001], [4242], 0);

      expect(state.componentIds()).toEqual([1008, 1001]);
    });
  });

  describe('positive cases', () => {
    it('installs a component and reports it', () => {
      const state = new VehicleTuningState('sultan');

      expect(state.add(1008)).toEqual({ added: [1008], ok: true, replaced: [] });
      expect(state.componentIds()).toEqual([1008]);
      expect(state.has(1008)).toBe(true);
    });

    it('replacing a spoiler evicts the old one and keeps the others', () => {
      const state = new VehicleTuningState('bravura');
      state.add(1008);
      state.add(1001);

      const result = state.add(1003);

      expect(result).toEqual({ added: [1003], ok: true, replaced: [1001] });
      expect(state.componentIds()).toEqual([1008, 1003]);
    });

    it('installs the linked side-skirt pair together and replaces it as a unit', () => {
      const state = new VehicleTuningState('sultan');

      expect(state.add(1026)).toEqual({ added: [1026, 1027], ok: true, replaced: [] });
      const next = state.add(1031);

      expect(state.componentIds()).toEqual([1031, 1030]);
      expect(next).toMatchObject({ ok: true, replaced: [1026, 1027] });
    });

    it('removing one half of a linked pair removes both', () => {
      const state = new VehicleTuningState('sultan');
      state.add(1026);

      expect(state.remove(1027).sort()).toEqual([1026, 1027]);
      expect(state.componentIds()).toEqual([]);
    });

    it('re-adding the same component keeps one copy and moves it last', () => {
      const state = new VehicleTuningState('bravura');
      state.add(1001);
      state.add(1008);
      state.add(1001);

      expect(state.componentIds()).toEqual([1008, 1001]);
    });

    it('keeps wheels and stereo as state only (installed, not drawn)', () => {
      const state = new VehicleTuningState('sultan');
      state.add(1073);
      state.add(1086);

      expect(state.componentIds()).toEqual([1073, 1086]);
    });

    it('can skip model validation when asked', () => {
      const state = new VehicleTuningState('bus', false);

      expect(state.add(1008)).toMatchObject({ ok: true });
    });

    it('seeds the wire mods first, then the live adds, and the stream-in paintjob (n -> index n-1)', () => {
      const state = new VehicleTuningState('bravura');
      state.seed([1001, 0, 1008], [1003], 3);

      expect(state.snapshot()).toEqual({ components: [1008, 1003], paintjob: 2 });
    });

    it('bumps the revision on every effective change only', () => {
      const state = new VehicleTuningState('sultan');
      const start = state.revision;
      state.add(1008);
      const afterAdd = state.revision;
      state.setPaintjob(0);

      expect(afterAdd).toBeGreaterThan(start);
      expect(state.revision).toBe(afterAdd);
      state.setPaintjob(2);
      expect(state.revision).toBeGreaterThan(afterAdd);
      expect(state.snapshot().paintjob).toBe(1);
    });

    it('keeps stream value 4 (script paintjob 3 = remove) as index 3, which has no remap TXD to draw', () => {
      const state = new VehicleTuningState('sultan');
      state.setPaintjob(4);

      expect(state.snapshot().paintjob).toBe(3);
    });

    it('clearing the paintjob with 0 returns to stock', () => {
      const state = new VehicleTuningState('sultan');
      state.setPaintjob(1);
      state.setPaintjob(0);

      expect(state.snapshot().paintjob).toBeNull();
    });
  });
});
