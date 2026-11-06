// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import type { Action, InputState, LookDelta, MoveVector } from './input-state';

import { AvailabilityInput } from './availability-input';
import { CombinedInput } from './combine-input';
import { Keyboard } from './keyboard/keyboard';
import { KeyboardSource } from './keyboard/keyboard-source';

class Source implements InputState {
  readonly actions = new Set<Action>();
  look: LookDelta = { x: 0, y: 0 };
  movement: MoveVector = { x: 0, y: 0 };
  zoom = 0;

  consumeLook(): LookDelta {
    const delta = this.look;
    this.look = { x: 0, y: 0 };

    return delta;
  }

  consumeZoom(): number {
    const delta = this.zoom;
    this.zoom = 0;

    return delta;
  }

  isActive(action: Action): boolean {
    return this.actions.has(action);
  }
  move(): MoveVector {
    return this.movement;
  }
}

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const stop of cleanup.splice(0)) stop();
  document.body.replaceChildren();
});

describe('input availability and semantic held release', () => {
  describe('negative cases', () => {
    it('neutralizes throttle, steering, fire, aim and jump through unavailable/resume without renderer polling', () => {
      const source = new Source();
      const input = new AvailabilityInput(source);
      source.movement = { x: -1, y: 1 };
      for (const action of ['aim', 'fire', 'jump'] as const) source.actions.add(action);
      expect(input.move()).toEqual({ x: -1, y: 1 });
      expect(input.setAvailable(false)).toBe(true);
      expect(input.move()).toEqual({ x: 0, y: 0 });
      for (const action of source.actions) expect(input.isActive(action)).toBe(false);
      input.setAvailable(true);
      expect(input.move()).toEqual({ x: 0, y: 0 });
      for (const action of source.actions) expect(input.isActive(action)).toBe(false);
      expect(source.movement).toEqual({ x: -1, y: 1 });
      expect(source.actions.has('fire')).toBe(true); // filtering never mutates a raw source
    });

    it('also latches controls first pressed while unavailable even if no consumer read them', () => {
      const source = new Source();
      const input = new AvailabilityInput(source);
      input.setAvailable(false);
      source.actions.add('fire');
      source.actions.add('enterExit');
      source.actions.add('reload');
      source.movement = { x: 1, y: -1 };
      input.setAvailable(true);
      expect(input.move()).toEqual({ x: 0, y: 0 });
      for (const action of source.actions) expect(input.isActive(action)).toBe(false);
    });

    it('drains accumulated look and zoom at both lifecycle boundaries without a resume catch-up', () => {
      const source = new Source();
      const input = new AvailabilityInput(source);
      source.look = { x: 100, y: -80 };
      source.zoom = 4;
      input.setAvailable(false);
      expect(source.look).toEqual({ x: 0, y: 0 });
      expect(source.zoom).toBe(0);
      source.look = { x: 200, y: 60 };
      source.zoom = -8;
      expect(input.consumeLook()).toEqual({ x: 0, y: 0 });
      expect(input.consumeZoom()).toBe(0);
      source.look = { x: 400, y: -20 };
      source.zoom = 6;
      input.setAvailable(true);
      expect(input.consumeLook()).toEqual({ x: 0, y: 0 });
      expect(input.consumeZoom()).toBe(0);
    });

    it('keeps the existing DOM keyboard held across blur/repeat harmless until capture keyup and a new press', () => {
      const keyboard = new Keyboard();
      keyboard.start();
      cleanup.push(() => keyboard.stop());
      const source = new KeyboardSource(keyboard, {
        back: 'KeyS',
        forward: 'KeyW',
        jump: 'Space',
        left: 'KeyA',
        right: 'KeyD',
      });
      const input = new AvailabilityInput(source);
      const blur = (): void => {
        input.setAvailable(false);
      };
      const focus = (): void => {
        input.setAvailable(true);
      };
      window.addEventListener('blur', blur);
      window.addEventListener('focus', focus);
      cleanup.push(() => {
        window.removeEventListener('blur', blur);
        window.removeEventListener('focus', focus);
      });
      for (const code of ['KeyW', 'Space', 'ControlLeft']) window.dispatchEvent(new KeyboardEvent('keydown', { code }));
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      for (const code of ['KeyW', 'Space', 'ControlLeft'])
        window.dispatchEvent(new KeyboardEvent('keydown', { code, repeat: true }));
      expect(keyboard.isDown('KeyW')).toBe(true);
      expect(input.move()).toEqual({ x: 0, y: 0 });
      expect(input.isActive('jump')).toBe(false);
      expect(input.isActive('fire')).toBe(false);
      for (const code of ['KeyW', 'Space', 'ControlLeft']) window.dispatchEvent(new KeyboardEvent('keyup', { code }));
      expect(input.move()).toEqual({ x: 0, y: 0 });
      expect(input.isActive('jump')).toBe(false);
      expect(input.isActive('fire')).toBe(false);
      for (const code of ['KeyW', 'Space', 'ControlLeft']) window.dispatchEvent(new KeyboardEvent('keydown', { code }));
      expect(input.move().y).toBe(1);
      expect(input.isActive('jump')).toBe(true);
      expect(input.isActive('fire')).toBe(true);
    });
  });

  describe('positive cases', () => {
    it('observes an actual key release/repress between renderer frames without consuming look or zoom', () => {
      const keyboard = new Keyboard();
      keyboard.start();
      cleanup.push(() => keyboard.stop());
      const pointer = new Source();
      const input = new AvailabilityInput(
        new CombinedInput([
          new KeyboardSource(keyboard, { back: 'KeyS', forward: 'KeyW', jump: 'Space', left: 'KeyA', right: 'KeyD' }),
          pointer,
        ]),
      );
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
      input.setAvailable(false);
      input.setAvailable(true);
      expect(input.move().y).toBe(0);
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
      pointer.look = { x: 9, y: 3 };
      pointer.zoom = 2;
      input.observeReleases(); // host callback after the source processed keyup; no renderer tick
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
      expect(input.move().y).toBe(1);
      expect(input.consumeLook()).toEqual({ x: 9, y: 3 });
      expect(input.consumeZoom()).toBe(2);
    });

    it('re-arms each released action and axis without enabling the other still-held controls', () => {
      const source = new Source();
      const input = new AvailabilityInput(source);
      source.movement = { x: -1, y: 1 };
      source.actions.add('fire');
      source.actions.add('jump');
      input.setAvailable(false);
      input.setAvailable(true);
      source.actions.delete('jump');
      expect(input.isActive('jump')).toBe(false);
      source.actions.add('jump');
      expect(input.isActive('jump')).toBe(true);
      expect(input.isActive('fire')).toBe(false);
      source.movement = { x: 0, y: 1 };
      expect(input.move()).toEqual({ x: 0, y: 0 });
      source.movement = { x: 0.5, y: 1 };
      expect(input.move()).toEqual({ x: 0.5, y: 0 });
      source.movement = { x: 0.5, y: 0 };
      input.move();
      source.movement = { x: 0.5, y: 0.75 };
      expect(input.move()).toEqual({ x: 0.5, y: 0.75 });
    });

    it('allows a genuinely changed axis direction and fresh pointer deltas after resume', () => {
      const source = new Source();
      const input = new AvailabilityInput(source);
      source.movement = { x: -1, y: 1 };
      input.setAvailable(false);
      input.setAvailable(true);
      source.movement = { x: 1, y: -1 };
      expect(input.move()).toEqual({ x: 1, y: -1 });
      source.look = { x: 6, y: -2 };
      source.zoom = 1;
      expect(input.consumeLook()).toEqual({ x: 6, y: -2 });
      expect(input.consumeZoom()).toBe(1);
    });

    it('preserves ordinary combined-source input and idempotent availability transitions', () => {
      const a = new Source();
      const b = new Source();
      a.movement = { x: 0.4, y: 0.6 };
      b.movement = { x: 0.2, y: 0.2 };
      b.actions.add('fire');
      const input = new AvailabilityInput(new CombinedInput([a, b]));
      expect(input.isAvailable()).toBe(true);
      expect(input.isActive('fire')).toBe(true);
      expect(input.move().x).toBeCloseTo(0.6);
      expect(input.move().y).toBeCloseTo(0.8);
      expect(input.setAvailable(true)).toBe(false);
      expect(input.setAvailable(false)).toBe(true);
      expect(input.setAvailable(false)).toBe(false);
      expect(input.isAvailable()).toBe(false);
    });

    it('does not classify focused chat or its key release as window unavailability', () => {
      const keyboard = new Keyboard();
      keyboard.start();
      cleanup.push(() => keyboard.stop());
      const input = new AvailabilityInput(
        new KeyboardSource(keyboard, { back: 'KeyS', forward: 'KeyW', jump: 'Space', left: 'KeyA', right: 'KeyD' }),
      );
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
      const chat = document.createElement('input');
      document.body.append(chat);
      chat.addEventListener('keydown', (event) => event.stopPropagation());
      chat.addEventListener('keyup', (event) => event.stopPropagation());
      chat.focus();
      expect(input.isAvailable()).toBe(true);
      expect(input.move().y).toBe(1);
      chat.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, code: 'KeyW' }));
      expect(input.move().y).toBe(0);
      expect(input.isAvailable()).toBe(true);
      chat.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, code: 'KeyA' }));
      expect(input.move().x).toBe(0);
    });
  });
});
