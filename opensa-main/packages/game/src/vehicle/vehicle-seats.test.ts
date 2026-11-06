import { describe, expect, it } from 'vitest';

import { isTandemSeatKind, resolveSeatLocal } from './vehicle-seats';

describe('resolveSeatLocal', () => {
  describe('negative cases', () => {
    it('resolves any index at or below the driver to the driver anchor untouched', () => {
      const driver: readonly [number, number, number] = [-0.45, 0.2, -0.1];

      expect(resolveSeatLocal(0, driver)).toBe(driver);
      expect(resolveSeatLocal(-1, driver)).toBe(driver);
    });

    it('never collapses a centred dummy onto the driver (bikes)', () => {
      const centred: readonly [number, number, number] = [0, 0.1, -0.2];
      const passenger = resolveSeatLocal(1, centred);

      expect(passenger[0]).toBeGreaterThanOrEqual(0.3);
      expect(passenger[1]).toBe(0.1);
      expect(passenger[2]).toBe(-0.2);
    });
  });

  describe('positive cases', () => {
    it('mirrors the front passenger (seat 1) to the +X side', () => {
      const driver: readonly [number, number, number] = [-0.5, 0.3, -0.1];

      expect(resolveSeatLocal(1, driver)).toEqual([0.5, 0.3, -0.1]);
    });

    it('uses the rear dummy for the first rear row when the model has one', () => {
      const driver: readonly [number, number, number] = [-0.5, 0.3, -0.1];
      const rear: readonly [number, number, number] = [-0.5, -0.9, -0.05];

      expect(resolveSeatLocal(2, driver, rear)).toEqual([-0.5, -0.9, -0.05]);
      expect(resolveSeatLocal(3, driver, rear)).toEqual([0.5, -0.9, -0.05]);
    });

    it('falls back to the front row shifted back without a rear dummy', () => {
      const driver: readonly [number, number, number] = [-0.5, 0.3, -0.1];
      const rearLeft = resolveSeatLocal(2, driver);

      expect(rearLeft[0]).toBe(-0.5);
      expect(rearLeft[1]).toBeCloseTo(0.3 - 1.2);
      expect(rearLeft[2]).toBe(-0.1);
      expect(resolveSeatLocal(3, driver)[0]).toBe(0.5);
    });

    it('extends further rows (buses/coaches) behind the rear anchor', () => {
      const driver: readonly [number, number, number] = [-0.5, 0.3, -0.1];
      const rear: readonly [number, number, number] = [-0.5, -0.9, -0.05];

      expect(resolveSeatLocal(4, driver, rear)[1]).toBeCloseTo(-0.9 - 0.9);
      expect(resolveSeatLocal(5, driver, rear)[1]).toBeCloseTo(-0.9 - 0.9);
      expect(resolveSeatLocal(6, driver, rear)[1]).toBeCloseTo(-0.9 - 1.8);
      expect(resolveSeatLocal(6, driver, rear)[0]).toBe(-0.5); // even seats stay on the driver side
      expect(resolveSeatLocal(5, driver, rear)[0]).toBe(0.5);
      expect(resolveSeatLocal(4, driver)[1]).toBeCloseTo(0.3 - 1.2 - 0.9); // fallback anchor keeps extending
    });
  });
});

describe('tandem seats (quad)', () => {
  const driver: readonly [number, number, number] = [0, -0.353, 0.393];
  const rear: readonly [number, number, number] = [0, -0.667, 0.391];

  describe('negative cases', () => {
    it('keeps the driver anchor and the non-tandem mirrored layout untouched', () => {
      expect(resolveSeatLocal(0, driver, rear, true)).toBe(driver);
      expect(resolveSeatLocal(1, driver, rear, false)[0]).toBeGreaterThanOrEqual(0.3);
      expect(resolveSeatLocal(1, driver, rear)).toEqual(resolveSeatLocal(1, driver, rear, false));
    });

    it('offers tandem seating only to quads, not to bikes, cars or unknown kinds', () => {
      for (const kind of ['car', 'bike', 'bicycle', 'boat', 'heli', 'unsupported', 'Quad', '', undefined])
        expect(isTandemSeatKind(kind)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('seats the single passenger on the rear dummy, behind the rider and not beside', () => {
      expect(resolveSeatLocal(1, driver, rear, true)).toEqual([0, -0.667, 0.391]);
    });

    it('never offers a second passenger seat: higher ids collapse onto the first', () => {
      for (const seat of [2, 3, 4, 7]) expect(resolveSeatLocal(seat, driver, rear, true)).toEqual(rear);
    });

    it('falls back to the front anchor shifted back without a rear dummy', () => {
      expect(resolveSeatLocal(1, driver, null, true)).toEqual([0, -0.353 - 1.2, 0.393]);
    });

    it('recognises the quad kind and the quad model name', () => {
      expect(isTandemSeatKind('quad')).toBe(true);
    });
  });
});
