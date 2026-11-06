// @vitest-environment jsdom
import type { ShowDialog } from '@samp-web/netcode/index.js';

import { DIALOG_STYLE, DialogInteraction } from '@opensa/game/plugins/mp/dialog-ui';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DialogPanel } from './dialog-panel';

/**
 * Wiring tests for the 2026-10-24 gesture-close re-lock (pointer-lock-reacquire.ts) at the dialog
 * panel: the First/Second button CLICKS re-lock the canvas (the only user gestures the dialog
 * close paths carry); Esc/Enter/programmatic closes live in canvas-host.tsx (`onDialogKeyDown` /
 * server hide) and make no re-lock call at all, so the panel-side assertions here pin the
 * trigger set exhaustively: only the two buttons ever request.
 */

const dialog: ShowDialog = {
  Body: 'Airports\nStunts',
  FirstButton: 'Teleport',
  ID: 19004,
  SecondButton: 'Cancel',
  Style: DIALOG_STYLE.LIST,
  Title: 'Teleports',
};

interface LockWorld {
  canvas: HTMLCanvasElement;
  exit: ReturnType<typeof vi.fn>;
  /** Releases of a lock that was actually HELD (the mount-time no-op exitPointerLock excluded). */
  releasesOfHeld: () => number;
  request: ReturnType<typeof vi.fn>;
  setLocked: (locked: boolean) => void;
}

function installLockModel(): LockWorld {
  const canvas = document.createElement('canvas');
  document.body.append(canvas); // before render: the unmarked-fallback lookup finds the game canvas first
  let locked: Element | null = null;
  let releasesOfHeld = 0;
  Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => locked });
  const exit = vi.fn(() => {
    releasesOfHeld += locked !== null ? 1 : 0;
    locked = null;
  });
  Object.defineProperty(document, 'exitPointerLock', { configurable: true, value: exit });
  const request = vi.fn<() => Promise<void> | void>(() => undefined);
  Object.defineProperty(canvas, 'requestPointerLock', { configurable: true, value: request });

  return {
    canvas,
    exit,
    releasesOfHeld: (): number => releasesOfHeld,
    request,
    setLocked: (value: boolean): void => {
      locked = value ? canvas : null;
      document.dispatchEvent(new Event('pointerlockchange'));
    },
  };
}

function mount(world: LockWorld, dialogFixture: ShowDialog = dialog, onSubmit = vi.fn()) {
  return render(
    createElement(DialogPanel, { dialog: dialogFixture, onSubmit, state: new DialogInteraction(dialogFixture) }),
  );
}

beforeEach(() => {
  document.body.innerHTML = '';
  delete window.__opensaDialogClicks;
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  Reflect.deleteProperty(document, 'pointerLockElement');
  Reflect.deleteProperty(document, 'exitPointerLock');
});

describe('dialog gesture-close re-lock (2026-10-24 pointer-lock UX)', () => {
  describe('negative cases', () => {
    it('does not re-lock for a row click (a gesture, but one that does not close the dialog)', () => {
      const world = installLockModel();
      world.setLocked(true);
      const view = mount(world);

      fireEvent.click(view.getByText('Stunts'));

      expect(world.request).not.toHaveBeenCalled();
    });

    it('does not re-lock on key events (keys belong to the host; Enter/Escape closes have no gesture)', () => {
      const world = installLockModel();
      world.setLocked(true);
      const view = mount(world);

      fireEvent.keyDown(view.getByRole('button', { name: 'Teleport' }), { key: 'Enter' });
      fireEvent.keyDown(view.getByRole('button', { name: 'Teleport' }), { key: 'Escape' });

      expect(world.request).not.toHaveBeenCalled();
    });

    it('does not re-lock when the dialog opened with the pointer already free (pre-spawn login flow)', () => {
      const world = installLockModel();
      world.setLocked(false);
      const view = mount(world);
      world.request.mockClear(); // the release hook itself must not have requested either

      fireEvent.click(view.getByRole('button', { name: 'Teleport' }));

      expect(world.request).not.toHaveBeenCalled();
    });

    it('does not re-lock while the shell pause overlay (.sa-overlay) is up', () => {
      const world = installLockModel();
      world.setLocked(true);
      const overlay = document.createElement('div');
      overlay.className = 'sa-overlay';
      document.body.append(overlay);
      const view = mount(world);

      fireEvent.click(view.getByRole('button', { name: 'Teleport' }));

      expect(world.request).not.toHaveBeenCalled();
    });

    it('releases a lock granted while a dialog is still open (pending request lands late)', () => {
      const world = installLockModel();
      world.setLocked(false);
      mount(world);

      world.setLocked(true); // the pending "Click to play" request is granted while the dialog is up

      expect(world.releasesOfHeld()).toBe(1);
      expect(world.request).not.toHaveBeenCalled();
    });

    it('releases a lock granted right after a re-lock when a new dialog is already open', () => {
      const world = installLockModel();
      world.setLocked(true);
      const first = mount(world);
      fireEvent.click(first.getByRole('button', { name: 'Teleport' })); // close + re-lock request
      first.unmount(); // canvas-host dismisses the dialog on submit
      const second = mount(world); // the server immediately opens the next dialog
      const before = world.releasesOfHeld(); // the second mount's own no-op exit is not a release
      world.setLocked(true); // the re-lock request granted after the new dialog appeared

      expect(world.releasesOfHeld() - before).toBe(1); // the late grant was released
      expect(second.container.querySelector('[data-sa-dialog]')).not.toBeNull();
      expect(world.request).toHaveBeenCalledTimes(1);
    });
  });

  describe('positive cases', () => {
    it('re-locks the canvas from the First button click when the dialog took the cursor from a held lock', () => {
      const world = installLockModel();
      world.setLocked(true);
      const onSubmit = vi.fn();
      const view = mount(world, dialog, onSubmit);
      world.exit.mockClear();

      fireEvent.click(view.getByRole('button', { name: 'Teleport' }));

      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(world.request).toHaveBeenCalledTimes(1);
    });

    it('re-locks from the Second button click too', () => {
      const world = installLockModel();
      world.setLocked(true);
      const view = mount(world);

      fireEvent.click(view.getByRole('button', { name: 'Cancel' }));

      expect(world.request).toHaveBeenCalledTimes(1);
    });

    it('re-locks after a replacement dialog (RPC 61 while open keeps the taken-cursor record)', () => {
      const world = installLockModel();
      world.setLocked(true);
      const second: ShowDialog = { ...dialog, Body: 'Los Santos Airport', ID: 19011, Title: 'Airports' };
      const view = mount(world);
      view.rerender(
        createElement(DialogPanel, { dialog: second, onSubmit: vi.fn(), state: new DialogInteraction(second) }),
      );

      fireEvent.click(view.getByRole('button', { name: 'Teleport' }));

      expect(world.request).toHaveBeenCalledTimes(1);
    });

    it('one request per closing gesture: a rejected re-lock is not retried', async () => {
      const world = installLockModel();
      world.setLocked(true);
      world.request.mockRejectedValue(new Error('denied'));
      const view = mount(world);

      fireEvent.click(view.getByRole('button', { name: 'Teleport' }));
      await Promise.resolve();
      await Promise.resolve();

      expect(world.request).toHaveBeenCalledTimes(1);
    });
  });
});
