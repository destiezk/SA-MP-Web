// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { tabContextOf } from './tab-context';

function lockPointerOn(element: Element | null): void {
  Object.defineProperty(document, 'pointerLockElement', { configurable: true, value: element });
}

afterEach(() => {
  document.body.innerHTML = '';
  Reflect.deleteProperty(document, 'pointerLockElement');
});

describe('tabContextOf', () => {
  describe('negative cases', () => {
    it('is playing, not capture-prompt, when the pointer is locked even though the Click-to-play button is in the DOM', () => {
      document.body.innerHTML = '<canvas id="c"></canvas><button class="sa-capture">Click to play</button>';
      lockPointerOn(document.getElementById('c'));
      expect(tabContextOf(document)).toBe('playing');
    });

    it('is paused, not capture-prompt or playing, whenever the pause overlay is up (even with a lock or the capture button)', () => {
      document.body.innerHTML = '<div class="sa-overlay"></div><button class="sa-capture">Click to play</button>';
      expect(tabContextOf(document)).toBe('paused');
      lockPointerOn(document.body);
      expect(tabContextOf(document)).toBe('paused');
    });
  });

  describe('positive cases', () => {
    it('is capture-prompt when Click-to-play is shown and nothing holds the pointer lock (null or unsupported)', () => {
      document.body.innerHTML = '<button class="sa-capture">Click to play</button>';
      expect(tabContextOf(document)).toBe('capture-prompt');
      lockPointerOn(null);
      expect(tabContextOf(document)).toBe('capture-prompt');
    });

    it('is playing with neither the overlay nor the capture button', () => {
      expect(tabContextOf(document)).toBe('playing');
    });
  });
});
