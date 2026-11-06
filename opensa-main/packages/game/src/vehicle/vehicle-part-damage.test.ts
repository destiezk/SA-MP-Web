import { describe, expect, it } from 'vitest';

import { progressDoorDamage, progressPanelDamage, vehiclePartClassOf } from './vehicle-part-damage';

/** A gate that never passes (random() >= every threshold) / always passes (0 < every threshold). */
const NEVER = (): number => 1;
const ALWAYS = (): number => 0;

describe('vehiclePartClassOf', () => {
  describe('negative cases', () => {
    it('body atomics without door/panel damage identity are other', () => {
      expect(vehiclePartClassOf('chassis')).toBe('other');
      expect(vehiclePartClassOf('exhaust')).toBe('other');
      expect(vehiclePartClassOf('')).toBe('other');
    });

    it('the `_ok`/`_dam` suffixed mesh names do not classify (the machine speaks pivot names)', () => {
      expect(vehiclePartClassOf('bonnet_ok')).toBe('other');
      expect(vehiclePartClassOf('bump_front_dam')).toBe('other');
    });
  });

  describe('positive cases', () => {
    it('classifies all six native doors (GetCarNodeIndexFromDoor 0x6C26F0)', () => {
      expect(vehiclePartClassOf('bonnet')).toBe('door');
      expect(vehiclePartClassOf('boot')).toBe('door');
      expect(vehiclePartClassOf('door_lf')).toBe('door');
      expect(vehiclePartClassOf('door_rf')).toBe('door');
      expect(vehiclePartClassOf('door_lr')).toBe('door');
      expect(vehiclePartClassOf('door_rr')).toBe('door');
    });

    it('classifies the seven native panels (GetCarNodeIndexFromPanel 0x6C26A0)', () => {
      expect(vehiclePartClassOf('bump_front')).toBe('panel');
      expect(vehiclePartClassOf('bump_rear')).toBe('panel');
      expect(vehiclePartClassOf('windscreen')).toBe('panel');
      expect(vehiclePartClassOf('wing_lf')).toBe('panel');
      expect(vehiclePartClassOf('wing_rf')).toBe('panel');
      expect(vehiclePartClassOf('wing_lr')).toBe('panel');
      expect(vehiclePartClassOf('wing_rr')).toBe('panel');
    });
  });
});

describe('progressDoorDamage (CDamageManager::ProgressDoorDamage 0x6C2320)', () => {
  describe('negative cases', () => {
    it('a missing door is terminal — further hits change nothing', () => {
      expect(progressDoorDamage('missing', ALWAYS)).toEqual({ changed: false, detached: false, state: 'missing' });
    });

    it('the 1-in-8 detach gate fails 7 of 8 times — a failing gate keeps the door on', () => {
      expect(progressDoorDamage('openedDamaged', NEVER)).toEqual({
        changed: false,
        detached: false,
        state: 'openedDamaged',
      });
    });
  });

  describe('positive cases', () => {
    it('ok and bare-opened doors deform to damaged on the first qualifying hit', () => {
      expect(progressDoorDamage('ok', NEVER)).toEqual({ changed: true, detached: false, state: 'damaged' });
      expect(progressDoorDamage('opened', NEVER)).toEqual({ changed: true, detached: false, state: 'damaged' });
    });

    it('a damaged door progresses to openedDamaged (still on the car)', () => {
      expect(progressDoorDamage('damaged', NEVER)).toEqual({ changed: true, detached: false, state: 'openedDamaged' });
    });

    it('a passing gate tears an openedDamaged door off (DAMSTATE_NOTPRESENT)', () => {
      expect(progressDoorDamage('openedDamaged', ALWAYS)).toEqual({ changed: true, detached: true, state: 'missing' });
    });

    it('the gate boundary matches the native 1-in-8 roll (0 in [0,8))', () => {
      expect(progressDoorDamage('openedDamaged', (): number => 1 / 8 - 1e-9).detached).toBe(true);
      expect(progressDoorDamage('openedDamaged', (): number => 1 / 8).detached).toBe(false);
    });
  });
});

describe('progressPanelDamage (CDamageManager::ProgressPanelDamage 0x6C23C0)', () => {
  describe('negative cases', () => {
    it('an openedDamaged panel (already detached) is terminal', () => {
      expect(progressPanelDamage('openedDamaged', false, ALWAYS)).toEqual({
        changed: false,
        detached: false,
        state: 'openedDamaged',
      });
    });

    it('a failing 1-in-8 gate keeps a damaged bumper on the car', () => {
      expect(progressPanelDamage('damaged', false, NEVER)).toEqual({
        changed: false,
        detached: false,
        state: 'damaged',
      });
    });

    it('a failing 1-in-2 gate keeps a damaged windscreen on the car', () => {
      expect(progressPanelDamage('damaged', true, (): number => 1 / 2)).toEqual({
        changed: false,
        detached: false,
        state: 'damaged',
      });
    });
  });

  describe('positive cases', () => {
    it('ok panels deform to damaged; the non-producible opened advances the same way (native +1 default)', () => {
      expect(progressPanelDamage('ok', false, NEVER)).toEqual({ changed: true, detached: false, state: 'damaged' });
      expect(progressPanelDamage('opened', false, NEVER)).toEqual({ changed: true, detached: false, state: 'damaged' });
    });

    it('a passing 1-in-8 gate detaches a damaged bumper (DAMSTATE_OPENED_DAMAGED = off for panels)', () => {
      expect(progressPanelDamage('damaged', false, ALWAYS)).toEqual({
        changed: true,
        detached: true,
        state: 'openedDamaged',
      });
    });

    it('the windscreen detaches behind its native 1-in-2 gate (GetRandomNumberInRange(0, 2))', () => {
      expect(progressPanelDamage('damaged', true, ALWAYS).detached).toBe(true);
      expect(progressPanelDamage('damaged', true, NEVER).detached).toBe(false);
      expect(progressPanelDamage('damaged', true, (): number => 1 / 2 - 1e-9).detached).toBe(true);
    });
  });
});
