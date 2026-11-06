// @vitest-environment jsdom
import type { ShowDialog } from '@samp-web/netcode/index.js';

import { DIALOG_STYLE, DialogInteraction } from '@opensa/game/plugins/mp/dialog-ui';
import { act, cleanup, fireEvent, render, type RenderResult } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DialogPanel } from './dialog-panel';

/**
 * Offline reproduction of the 2026-10-23 live-run defect: after spawn a REAL mouse click on the
 * `/teles` LIST dialog's "Teleport" button did nothing (4/4) while Enter worked.
 * Root cause: the canvas "Click to play" pointer lock was still held when the dialog opened.
 * jsdom has no pointer lock, so this file models the two browser behaviours that matter:
 *  - `document.pointerLockElement` / `exitPointerLock()` (a lock is held until something releases it);
 *  - mouse routing: while locked, mousedown/mouseup/click are dispatched to the locked element,
 *    never to the node under the cursor; a click is only synthesized if the mousedown node is
 *    still in the document at mouseup.
 */

const TELES_ROWS = ['Airports', 'Parachuting Spots', 'Drift Zones', 'Ammo (Ammu-Nation)', 'Deathmatch Zones'];

interface LockWorld {
  canvas: HTMLCanvasElement;
  exitSpy: ReturnType<typeof vi.fn>;
  lock: () => void;
}

function button(view: RenderResult, name: string): HTMLElement {
  return view.getByRole('button', { name });
}

/** The same host structure canvas-host.tsx wraps around the panel (focus host, fixed, zIndex 40). */
function hosted(dialog: ShowDialog, state: DialogInteraction, onSubmit: () => void): ReactElement {
  return createElement(
    'div',
    { onKeyDown: (event: { stopPropagation: () => void }) => event.stopPropagation(), tabIndex: -1 },
    createElement(DialogPanel, { dialog, onSubmit, state }),
  );
}

/** Installs a minimal pointer-lock model on `document` (the canvas is the lock target). */
function installPointerLock(): LockWorld {
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  let locked: Element | null = null;
  Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => locked });
  const exitSpy = vi.fn(() => {
    locked = null;
    document.dispatchEvent(new Event('pointerlockchange'));
  });
  Object.defineProperty(document, 'exitPointerLock', { configurable: true, value: exitSpy });

  return {
    canvas,
    exitSpy,
    lock: () => {
      locked = canvas;
      document.dispatchEvent(new Event('pointerlockchange'));
    },
  };
}

/** A real mouse press: pointerdown+mousedown, optional work while the button is held, pointerup+mouseup, click. */
function realClick(target: Element, whileHeld?: () => void): Element {
  const destination = document.pointerLockElement ?? target;
  fireEvent.pointerDown(destination);
  fireEvent.mouseDown(destination);
  whileHeld?.();
  fireEvent.pointerUp(destination);
  fireEvent.mouseUp(destination);
  if (destination.isConnected) {
    fireEvent.click(destination);
  }

  return destination;
}

function removePointerLock(): void {
  Reflect.deleteProperty(document, 'pointerLockElement');
  Reflect.deleteProperty(document, 'exitPointerLock');
}

function telesDialog(partial: Partial<ShowDialog> = {}): ShowDialog {
  return {
    Body: TELES_ROWS.join('\n'),
    FirstButton: 'Teleport',
    ID: 19004,
    SecondButton: 'Cancel',
    Style: DIALOG_STYLE.LIST,
    Title: 'RevolutionX Teleports...',
    ...partial,
  };
}

let world: LockWorld;

beforeEach(() => {
  world = installPointerLock();
});

afterEach(() => {
  cleanup();
  removePointerLock();
  document.body.innerHTML = '';
});

describe('dialog real-mouse click after the pointer lock was taken (2026-10-23 /teles defect)', () => {
  describe('negative cases', () => {
    it('does not swallow the Teleport click when the canvas pointer lock is held as the dialog opens', () => {
      const dialog = telesDialog();
      const onSubmit = vi.fn();
      world.lock();
      const view = render(hosted(dialog, new DialogInteraction(dialog), onSubmit));

      realClick(button(view, 'Teleport'));

      expect(onSubmit).toHaveBeenCalledTimes(1);
    });

    it('does not leave a list row unselectable by a real click while the lock is held (row 0 is selected by default and proves nothing)', () => {
      const dialog = telesDialog();
      const state = new DialogInteraction(dialog);
      world.lock();
      const view = render(hosted(dialog, state, vi.fn()));

      realClick(view.getByText('Drift Zones'));

      expect(state.selection).toBe(2);
    });

    it('does not let a lock granted after the dialog appeared (pending "Click to play" request) swallow the click', () => {
      const dialog = telesDialog();
      const onSubmit = vi.fn();
      const view = render(hosted(dialog, new DialogInteraction(dialog), onSubmit));
      act(() => world.lock());

      realClick(button(view, 'Teleport'));

      expect(onSubmit).toHaveBeenCalledTimes(1);
    });

    it('does not keep the old lock for a replacement dialog (RPC 61 while another one is open)', () => {
      const first = telesDialog();
      const second = telesDialog({ Body: 'Los Santos Airport\nSan Fierro Airport', ID: 19011, Title: 'Airports' });
      const onSubmit = vi.fn();
      const view = render(hosted(first, new DialogInteraction(first), onSubmit));
      world.exitSpy.mockClear();
      world.lock();
      view.rerender(hosted(second, new DialogInteraction(second), onSubmit));

      expect(world.exitSpy).toHaveBeenCalled();
    });

    it('does not throw where the Pointer Lock API is missing (jsdom, old browsers)', () => {
      removePointerLock();
      const dialog = telesDialog();

      expect(() => render(hosted(dialog, new DialogInteraction(dialog), vi.fn()))).not.toThrow();
    });
  });

  describe('negative cases (rejected hypotheses: these hold on the OLD code too)', () => {
    it('does not lose the click when the panel re-renders between mousedown and mouseup', () => {
      const dialog = telesDialog();
      const state = new DialogInteraction(dialog);
      const onSubmit = vi.fn();
      const view = render(hosted(dialog, state, onSubmit));
      const before = button(view, 'Teleport');

      realClick(before, () => {
        state.moveSelection(1);
        view.rerender(hosted(dialog, state, onSubmit));
      });

      expect(button(view, 'Teleport')).toBe(before);
      expect(onSubmit).toHaveBeenCalledWith(1, 1, 'Parachuting Spots');
    });

    it('does not replace the button label spans on repaint (a mousedown target span must survive)', () => {
      const dialog = telesDialog();
      const state = new DialogInteraction(dialog);
      const view = render(hosted(dialog, state, vi.fn()));
      const span = button(view, 'Teleport').querySelector('span');

      fireEvent.click(view.getByText('Drift Zones'));

      expect(span?.isConnected).toBe(true);
      expect(button(view, 'Teleport').querySelector('span')).toBe(span);
    });
  });

  describe('positive cases', () => {
    it('submits the exact RPC 62 payload after the harness sequence: real row click, then real Teleport click, lock held at open', () => {
      const dialog = telesDialog();
      const state = new DialogInteraction(dialog);
      const onSubmit = vi.fn();
      world.lock();
      const view = render(hosted(dialog, state, onSubmit));

      realClick(view.getByText('Drift Zones'));
      realClick(button(view, 'Teleport'));

      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(onSubmit).toHaveBeenCalledWith(1, 2, 'Drift Zones');
    });

    it('releases the pointer lock when the dialog opens', () => {
      const dialog = telesDialog();
      world.lock();

      render(hosted(dialog, new DialogInteraction(dialog), vi.fn()));

      expect(document.pointerLockElement).toBeNull();
    });

    it('routes a real click to the canvas (the old behaviour) only while a lock is still held', () => {
      world.lock();
      const target = document.createElement('button');
      document.body.append(target);

      expect(realClick(target)).toBe(world.canvas);
    });
  });
});
