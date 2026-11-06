// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import type { ControlsConfig } from '../interfaces/config.interface';
import type { DriverInput, DriverInputContext } from './driver-input-policy';

import { AvailabilityInput } from '../input/availability-input';
import { Keyboard } from '../input/keyboard/keyboard';
import { KeyboardSource } from '../input/keyboard/keyboard-source';
import { driverControls, footControls } from '../plugins/mp/local-player-sync';
import { DriverInputPolicy } from './driver-input-policy';

const CONTROLS: ControlsConfig = { back: 'KeyS', forward: 'KeyW', jump: 'Space', left: 'KeyA', right: 'KeyD' };
const DRIVER: DriverInputContext = { canDrive: true, canLean: true, driver: true, enabled: true, seated: true };
const cleanup: (() => void)[] = [];

function chat(): HTMLInputElement {
  const node = document.createElement('input');
  node.addEventListener('keydown', (event) => event.stopPropagation());
  node.addEventListener('keyup', (event) => event.stopPropagation());
  document.body.append(node);
  node.focus();

  return node;
}

function fixture(controls: ControlsConfig = CONTROLS): {
  available(value: boolean): void;
  key(code: string, down?: boolean, repeat?: boolean, target?: EventTarget): void;
  raw: KeyboardSource;
  read(patch?: Partial<DriverInputContext>): DriverInput;
} {
  const keyboard = new Keyboard();
  keyboard.start();
  const raw = new KeyboardSource(keyboard, controls);
  const input = new AvailabilityInput(raw);
  const policy = new DriverInputPolicy();
  cleanup.push(() => keyboard.stop());

  return {
    available(value): void {
      input.setAvailable(value); // Game latches semantic state before raw device cleanup.
      raw.setAvailable(value);
    },
    key(code, down = true, repeat = false, target = window): void {
      target.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { bubbles: true, code, repeat }));
      if (!down) input.observeReleases();
    },
    raw,
    read: (patch = {}): DriverInput => policy.read(input, { ...DRIVER, ...patch }),
  };
}

afterEach(() => {
  for (const stop of cleanup.splice(0)) stop();
  document.body.replaceChildren();
});

describe('native driver horn intent through actual keyboard lifecycle', () => {
  describe('negative cases', () => {
    it('does not turn on-foot crouch, firearm actions or jump into horn and never emits H as foot key2', () => {
      const f = fixture();
      for (const code of ['KeyC', 'ControlLeft', 'Space']) {
        f.key(code);
        expect(f.read().horn).toBe(false);
        f.key(code, false);
      }
      f.key('KeyH');
      expect(footControls(f.raw, true).keys).toBe(0);
      expect(f.read({ canDrive: false, driver: false, seated: false }).horn).toBe(false);
    });

    it.each([{ driver: false }, { seated: false }, { canDrive: false, driver: false }])(
      'blocks held horn across ineligible rider phase %o until physical release',
      (patch) => {
        const f = fixture();
        f.key('KeyH');
        expect(driverControls(f.read(patch)).keys).toBe(0);
        expect(f.read().horn).toBe(false);
        f.key('KeyH', false);
        f.read();
        f.key('KeyH');
        expect(driverControls(f.read()).keys).toBe(2);
      },
    );

    it('suppresses frozen input and repeats after permission resumes until the held horn is released', () => {
      const f = fixture();
      f.key('KeyH');
      expect(f.read({ enabled: false }).horn).toBe(false);
      f.key('KeyH', true, true);
      expect(f.read().horn).toBe(false);
      f.key('KeyH', false);
      expect(f.read().horn).toBe(false);
      f.key('KeyH');
      expect(f.read().horn).toBe(true);
    });

    it('suppresses old and hidden-time horn keys after availability resumes, without a hidden renderer tick', () => {
      const f = fixture();
      f.key('KeyH');
      f.available(false);
      f.key('CapsLock');
      f.available(true);
      f.key('KeyH', true, true);
      f.key('CapsLock', true, true);
      expect(driverControls(f.read()).keys).toBe(0);
      f.key('KeyH', false);
      f.key('CapsLock', false);
      f.read();
      f.key('KeyH');
      expect(driverControls(f.read()).keys).toBe(2);
    });

    it('does not start horn while chat consumes typing, and captured keyup releases a prior game horn', () => {
      const f = fixture();
      const node = chat();
      f.key('KeyH', true, false, node);
      expect(f.read().horn).toBe(false);
      f.key('KeyH', false, false, node);
      node.blur();
      f.key('KeyH');
      expect(f.read().horn).toBe(true);
      node.focus();
      f.key('KeyH', false, false, node);
      expect(driverControls(f.read()).keys).toBe(0);
    });

    it('respects an explicit remap instead of activating native fallbacks as extra hidden bindings', () => {
      const f = fixture({ ...CONTROLS, horn: 'KeyJ' });
      f.key('KeyH');
      f.key('CapsLock');
      expect(f.read().horn).toBe(false);
      f.key('KeyJ');
      expect(f.read().horn).toBe(true);
    });
  });

  describe('positive cases', () => {
    it.each(['CapsLock', 'KeyH'])('holds and releases native keyboard horn binding %s as independent key2', (code) => {
      const f = fixture();
      f.key(code);
      expect(driverControls(f.read())).toEqual({ keys: 2, leftRight: 0, upDown: 0 });
      f.key(code, false);
      expect(driverControls(f.read())).toEqual({ keys: 0, leftRight: 0, upDown: 0 });
    });

    it('preserves W8, S32, Space128, signed steering and bike lean while horn is held', () => {
      const f = fixture();
      for (const code of ['KeyH', 'KeyW', 'KeyA', 'Space', 'ArrowUp']) f.key(code);
      expect(driverControls(f.read())).toEqual({ keys: 138, leftRight: 0xff80, upDown: 0xff80 });
      f.key('KeyW', false);
      f.key('KeyS');
      expect(driverControls(f.read())).toEqual({ keys: 162, leftRight: 0xff80, upDown: 0xff80 });
    });

    it('keeps horn independent from propulsion/health eligibility and re-arms it without releasing other controls', () => {
      const f = fixture();
      f.key('KeyH');
      f.key('KeyW');
      expect(driverControls(f.read({ canDrive: false }))).toEqual({ keys: 2, leftRight: 0, upDown: 0 });
      f.read({ enabled: false });
      f.key('KeyH', false);
      f.read();
      f.key('KeyH');
      expect(driverControls(f.read())).toEqual({ keys: 2, leftRight: 0, upDown: 0 });
    });

    it('tears down real keyboard listeners so horn cannot remain active or be restarted after disposal', () => {
      const f = fixture();
      f.key('KeyH');
      expect(f.read().horn).toBe(true);
      for (const stop of cleanup.splice(0)) stop();
      expect(f.read().horn).toBe(false);
      f.key('KeyH');
      expect(f.read().horn).toBe(false);
    });
  });
});
