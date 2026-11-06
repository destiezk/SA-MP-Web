// @vitest-environment jsdom
import type { ShowDialog } from '@samp-web/netcode/index.js';

import { DIALOG_STYLE, DialogInteraction } from '@opensa/game/plugins/mp/dialog-ui';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DialogPanel } from './dialog-panel';

const dialog: ShowDialog = {
  Body: 'Airports\nStunts',
  FirstButton: 'Teleport',
  ID: 19004,
  SecondButton: 'Cancel',
  Style: DIALOG_STYLE.LIST,
  Title: 'Teleports',
};

function mount(onSubmit = vi.fn()) {
  return render(createElement(DialogPanel, { dialog, onSubmit, state: new DialogInteraction(dialog) }));
}

beforeEach(() => {
  delete window.__opensaDialogClicks;
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, 'pointerLockElement');
  Reflect.deleteProperty(document, 'exitPointerLock');
});

describe('dialog click diagnostics (window.__opensaDialogClicks)', () => {
  describe('negative cases', () => {
    it('does not cancel or stop mouse events it observes', () => {
      const view = mount();
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });

      view.getByRole('button', { name: 'Teleport' }).dispatchEvent(click);

      expect(click.defaultPrevented).toBe(false);
    });

    it('does not count mouse events after the dialog unmounted', () => {
      const view = mount();
      view.unmount();

      fireEvent.click(document.body);

      expect(window.__opensaDialogClicks?.events.click.total).toBe(0);
    });

    it('does not report a click as inside the dialog when it was retargeted to a locked canvas', () => {
      const canvas = document.createElement('canvas');
      document.body.append(canvas);
      mount();
      Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas });

      fireEvent.click(canvas);

      expect(window.__opensaDialogClicks?.events.click).toMatchObject({ insideDialog: 0, total: 1, whileLocked: 1 });
      expect(window.__opensaDialogClicks?.buttonHandlerRuns).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('counts a real click on a button as inside the dialog, inside a button, and runs the handler once', () => {
      const view = mount();

      fireEvent.pointerDown(view.getByRole('button', { name: 'Teleport' }));
      fireEvent.click(view.getByRole('button', { name: 'Teleport' }));

      const diagnostics = window.__opensaDialogClicks;
      expect(diagnostics?.events.pointerdown).toMatchObject({ insideButton: 1, insideDialog: 1, total: 1 });
      expect(diagnostics?.events.click).toMatchObject({ insideButton: 1, insideDialog: 1, total: 1, whileLocked: 0 });
      expect(diagnostics?.buttonHandlerRuns).toBe(1);
      expect(diagnostics?.last?.type).toBe('click');
    });

    it('records that the pointer was locked when the dialog opened and that it was released', () => {
      let locked: Element | null = document.body;
      Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => locked });
      Object.defineProperty(document, 'exitPointerLock', {
        configurable: true,
        value: () => {
          locked = null;
        },
      });

      mount();

      expect(window.__opensaDialogClicks).toMatchObject({ lockedAtOpen: 1, lockReleases: 1, opens: 1 });
    });
  });
});
