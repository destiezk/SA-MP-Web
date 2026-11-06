// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { observeInputAvailability } from './input-availability';

const cleanups: (() => void)[] = [];
let visible = true;
let focused = true;

function observe(): boolean[] {
  visible = true;
  focused = true;
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (visible ? 'visible' : 'hidden'));
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  const values: boolean[] = [];
  cleanups.push(observeInputAvailability((value) => values.push(value)));

  return values;
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('input availability lifecycle', () => {
  describe('negative cases', () => {
    it('requires focus as well as visibility to resume', () => {
      const values = observe();
      focused = false;
      window.dispatchEvent(new Event('blur'));
      visible = false;
      document.dispatchEvent(new Event('visibilitychange'));
      visible = true;
      document.dispatchEvent(new Event('visibilitychange'));
      expect(values).toEqual([true, false]);
      focused = true;
      window.dispatchEvent(new Event('focus'));
      expect(values).toEqual([true, false, true]);
    });

    it('does not confuse chat focus or its child blur with window blur', () => {
      const values = observe();
      const input = document.createElement('input');
      document.body.append(input);
      input.focus();
      input.blur();
      expect(values).toEqual([true]);
    });

    it('removes every listener and makes retired callbacks inert', () => {
      const values = observe();
      cleanups[0]();
      focused = false;
      visible = false;
      window.dispatchEvent(new Event('blur'));
      document.dispatchEvent(new Event('visibilitychange'));
      focused = true;
      visible = true;
      window.dispatchEvent(new Event('focus'));
      expect(values).toEqual([true]);
    });

    it('ignores already queued release callbacks after cleanup', async () => {
      const release = vi.fn();
      const cleanup = observeInputAvailability(() => undefined, release);
      window.dispatchEvent(new Event('pointerup'));
      cleanup();
      await Promise.resolve();
      expect(release).not.toHaveBeenCalled();
    });
  });

  describe('positive cases', () => {
    it('latches raw holds before an earlier registered device blur listener clears them', () => {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      let held = true;
      const sourceBlur = (): void => {
        held = false;
      };
      window.addEventListener('blur', sourceBlur);
      const samples: boolean[] = [];
      const stop = observeInputAvailability((available) => {
        if (!available) samples.push(held);
      });
      expect(samples).toEqual([]);
      window.dispatchEvent(new Event('blur'));
      stop();
      window.removeEventListener('blur', sourceBlur);
      expect(samples).toEqual([true]);
      expect(held).toBe(false);
    });

    it('suspends on window blur even before hasFocus changes, with no duplicate boundaries', () => {
      const values = observe();
      window.dispatchEvent(new Event('blur'));
      focused = false;
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('blur'));
      expect(values).toEqual([true, false]);
    });

    it('suspends on hidden without a blur and refuses focus while still hidden', () => {
      const values = observe();
      visible = false;
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      expect(values).toEqual([true, false]);
      visible = true;
      document.dispatchEvent(new Event('visibilitychange'));
      expect(values).toEqual([true, false, true]);
    });

    it('publishes initial unavailability before any renderer event', () => {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      const values: boolean[] = [];
      cleanups.push(observeInputAvailability((value) => values.push(value)));
      expect(values).toEqual([false]);
    });

    it('observes a consumed release after raw device state updates, between frames', async () => {
      const states: boolean[] = [];
      let held = true;
      const input = document.createElement('input');
      document.body.append(input);
      input.addEventListener('keyup', (event) => {
        held = false;
        event.stopPropagation();
      });
      cleanups.push(
        observeInputAvailability(
          () => undefined,
          () => states.push(held),
        ),
      );
      input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, code: 'KeyW' }));
      expect(states).toEqual([]);
      await Promise.resolve();
      expect(states).toEqual([false]);
    });
  });
});
