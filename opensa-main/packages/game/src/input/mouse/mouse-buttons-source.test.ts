// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { MouseButtonsSource } from './mouse-buttons-source';

const sources: MouseButtonsSource[] = [];
function pointer(target: EventTarget, type: string, button: number, buttons: number, pointerType = 'mouse'): void {
  const event = new MouseEvent(type, { bubbles: true, button, buttons });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  target.dispatchEvent(event);
}
function setup(): { canvas: HTMLCanvasElement; source: MouseButtonsSource; ui: HTMLInputElement } {
  const canvas = document.createElement('canvas');
  const ui = document.createElement('input');
  document.body.append(canvas, ui);
  Object.defineProperty(document, 'pointerLockElement', { configurable: true, value: null });
  const source = new MouseButtonsSource(canvas);
  source.start();
  sources.push(source);

  return { canvas, source, ui };
}
afterEach(() => {
  for (const source of sources.splice(0)) source.stop();
  document.body.replaceChildren();
});
describe('mouse physical button masks and gesture ownership', () => {
  describe('negative cases', () => {
    it('ignores UI-origin drags, touch, and another element owning pointer lock', () => {
      const { canvas, source, ui } = setup();
      pointer(ui, 'pointerdown', 0, 1);
      pointer(canvas, 'pointermove', -1, 1);
      expect(source.isActive('fire')).toBe(false);
      pointer(canvas, 'pointerdown', 0, 1, 'touch');
      expect(source.isActive('fire')).toBe(false);
      Object.defineProperty(document, 'pointerLockElement', { configurable: true, value: ui });
      pointer(ui, 'pointerdown', 0, 1);
      expect(source.isActive('fire')).toBe(false);
    });
    it('clears every button on cancel even when button is -1, and removes listeners on stop', () => {
      const { canvas, source } = setup();
      pointer(canvas, 'pointerdown', 0, 1);
      pointer(canvas, 'pointermove', 2, 3);
      pointer(canvas, 'pointercancel', -1, 0);
      expect(source.isActive('fire')).toBe(false);
      expect(source.isActive('aim')).toBe(false);
      source.stop();
      pointer(canvas, 'pointerdown', 0, 1);
      expect(source.isActive('fire')).toBe(false);
    });
    it('does not replay suspended held buttons from motion or a different fresh button', () => {
      const { canvas, source } = setup();
      pointer(canvas, 'pointerdown', 2, 2);
      source.setAvailable(false);
      source.setAvailable(true);
      pointer(canvas, 'pointermove', -1, 2);
      expect(source.isActive('aim')).toBe(false);
      pointer(canvas, 'pointerdown', 0, 3);
      expect(source.isActive('fire')).toBe(true);
      expect(source.isActive('aim')).toBe(false);
      pointer(canvas, 'pointermove', 2, 1); // old RMB released while new LMB stays held
      pointer(canvas, 'pointermove', 2, 3); // fresh RMB chord
      expect(source.isActive('aim')).toBe(true);
    });
    it('does not adopt an unknown held button when a different new button begins a gesture', () => {
      const { canvas, source } = setup();
      source.setAvailable(false);
      source.setAvailable(true);
      pointer(canvas, 'pointerdown', 0, 3);
      expect(source.isActive('fire')).toBe(true);
      expect(source.isActive('aim')).toBe(false);
    });

    it('suppresses buttons pressed during suspension and ignores child-input blur', () => {
      const { canvas, source, ui } = setup();
      pointer(canvas, 'pointerdown', 0, 1);
      ui.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
      expect(source.isActive('fire')).toBe(true);
      source.setAvailable(false);
      pointer(canvas, 'pointerdown', 2, 3);
      source.setAvailable(true);
      pointer(canvas, 'pointermove', -1, 3);
      expect(source.isActive('fire')).toBe(false);
      expect(source.isActive('aim')).toBe(false);
    });
  });
  describe('positive cases', () => {
    it.each([0, 2])(
      'reads a native chord and partial release with initial button %s and no second pointerdown',
      (first) => {
        const { canvas, source } = setup();
        pointer(canvas, 'pointerdown', first, first === 0 ? 1 : 2);
        pointer(canvas, 'pointermove', first === 0 ? 2 : 0, 3);
        expect(source.isActive('aim')).toBe(true);
        expect(source.isActive('fire')).toBe(true);
        pointer(canvas, 'pointermove', 0, 2);
        expect(source.isActive('fire')).toBe(false);
        expect(source.isActive('aim')).toBe(true);
        pointer(canvas, 'pointerup', 2, 0);
        expect(source.isActive('aim')).toBe(false);
      },
    );
    it('releases over a UI child which consumes bubbling pointer events', () => {
      const { canvas, source, ui } = setup();
      ui.addEventListener('pointermove', (event) => event.stopPropagation());
      pointer(canvas, 'pointerdown', 0, 1);
      pointer(ui, 'pointermove', 0, 0);
      expect(source.isActive('fire')).toBe(false);
    });
  });
});
