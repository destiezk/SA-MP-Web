// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { Keyboard } from './keyboard';

const keyboards: Keyboard[] = [];

function chat(): HTMLInputElement {
  const input = document.createElement('input');
  input.addEventListener('keydown', (event) => event.stopPropagation());
  input.addEventListener('keyup', (event) => event.stopPropagation());
  document.body.append(input);
  input.focus();

  return input;
}

function start(): Keyboard {
  const keyboard = new Keyboard();
  keyboard.start();
  keyboards.push(keyboard);

  return keyboard;
}

afterEach(() => {
  for (const keyboard of keyboards.splice(0)) keyboard.stop();
  document.body.replaceChildren();
});

describe('keyboard releases across UI propagation boundaries', () => {
  describe('negative cases', () => {
    it('does not activate movement from a keydown consumed by the focused chat input', () => {
      const keyboard = start();
      chat().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, code: 'KeyA' }));
      expect(keyboard.isDown('KeyA')).toBe(false);
    });

    it('removes gameplay listeners and clears held keys when stopped', () => {
      const keyboard = start();
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
      expect(keyboard.isDown('KeyW')).toBe(true);
      keyboard.stop();
      expect(keyboard.isDown('KeyW')).toBe(false);
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD' }));
      expect(keyboard.isDown('KeyD')).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('releases an existing held gameplay key before focused chat stops its bubbling keyup', () => {
      const keyboard = start();
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA' }));
      expect(keyboard.isDown('KeyW')).toBe(true);
      const input = chat();
      input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, code: 'KeyW' }));
      expect(keyboard.isDown('KeyW')).toBe(false);
      expect(keyboard.isDown('KeyA')).toBe(true);
      input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, code: 'KeyA' }));
      expect(keyboard.isDown('KeyA')).toBe(false);
      input.blur();
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
      expect(keyboard.isDown('KeyW')).toBe(true);
    });
  });
});

describe('keyboard availability physical release barriers', () => {
  describe('negative cases', () => {
    it('suppresses an orphan repeat whose original physical press happened outside the game', () => {
      const keyboard = start();
      keyboard.setAvailable(false);
      keyboard.setAvailable(true);
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: true }));
      expect(keyboard.isDown('KeyW')).toBe(false);
    });

    it('suppresses old repeats and hidden-time keys including opposing movement keys', () => {
      const keyboard = start();
      for (const code of ['KeyW', 'KeyS', 'Space', 'ControlLeft'])
        window.dispatchEvent(new KeyboardEvent('keydown', { code }));
      keyboard.setAvailable(false);
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA' }));
      keyboard.setAvailable(true);
      for (const code of ['KeyW', 'KeyS', 'Space', 'ControlLeft', 'KeyA']) {
        window.dispatchEvent(new KeyboardEvent('keydown', { code, repeat: true }));
        expect(keyboard.isDown(code)).toBe(false);
      }
    });
  });
  describe('positive cases', () => {
    it('rearms each physical key after captured release or a fresh non-repeat press', () => {
      const keyboard = start();
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
      keyboard.setAvailable(false);
      keyboard.setAvailable(true);
      const input = chat();
      input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, code: 'KeyW' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
      expect(keyboard.isDown('KeyW')).toBe(true);
      keyboard.setAvailable(false);
      keyboard.setAvailable(true);
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: false }));
      expect(keyboard.isDown('KeyW')).toBe(true);
    });
  });
});
