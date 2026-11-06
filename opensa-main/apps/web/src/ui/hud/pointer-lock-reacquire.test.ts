// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { notePointerLockAtOverlayOpen, reacquirePointerLockAfterGestureClose } from './pointer-lock-reacquire';

/**
 * Unit tests for the 2026-10-24 gesture-close re-lock (pointer-lock-reacquire.ts). jsdom has no
 * pointer lock, so this file models the two browser behaviours that matter, exactly like the
 * dialog-click-repro tests: `document.pointerLockElement` / `exitPointerLock()` (a lock is held
 * until something releases it) and a spy `requestPointerLock` on the canvas.
 */

interface LockWorld {
  canvas: HTMLCanvasElement;
  exit: ReturnType<typeof vi.fn>;
  request: ReturnType<typeof vi.fn>;
  /** Sets the modelled lock state (and fires the browser's pointerlockchange). */
  setLocked: (locked: boolean) => void;
}

function installLockModel(): LockWorld {
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  let locked: Element | null = null;
  Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => locked });
  const exit = vi.fn(() => {
    locked = null;
  });
  Object.defineProperty(document, 'exitPointerLock', { configurable: true, value: exit });
  const request = vi.fn<() => Promise<void> | void>(() => undefined);
  Object.defineProperty(canvas, 'requestPointerLock', { configurable: true, value: request });

  return {
    canvas,
    exit,
    request,
    setLocked: (value: boolean): void => {
      locked = value ? canvas : null;
      document.dispatchEvent(new Event('pointerlockchange'));
    },
  };
}

/**
 * The real close sequence: the overlay opens, records the held lock (`notePointerLockAtOverlayOpen`)
 * and its release effect frees the cursor; the close click then re-locks. Tests that pin the
 * positive path must model the release step, or the already-locked safety net would (correctly)
 * refuse to re-lock.
 */
function openTakingCursorFromLock(world: LockWorld): void {
  world.setLocked(true);
  notePointerLockAtOverlayOpen();
  document.exitPointerLock();
}

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  document.body.innerHTML = '';
  Reflect.deleteProperty(document, 'pointerLockElement');
  Reflect.deleteProperty(document, 'exitPointerLock');
});

describe('reacquirePointerLockAfterGestureClose (2026-10-24 pointer-lock UX)', () => {
  describe('negative cases', () => {
    it('does not re-lock when the overlay opened with the pointer already free', () => {
      const world = installLockModel();
      world.setLocked(false);
      notePointerLockAtOverlayOpen();

      reacquirePointerLockAfterGestureClose();

      expect(world.request).not.toHaveBeenCalled();
    });

    it('does not re-lock while the shell pause overlay (.sa-overlay) is up', () => {
      const world = installLockModel();
      world.setLocked(true);
      notePointerLockAtOverlayOpen();
      const overlay = document.createElement('div');
      overlay.className = 'sa-overlay';
      document.body.append(overlay);

      reacquirePointerLockAfterGestureClose();

      expect(world.request).not.toHaveBeenCalled();
    });

    it('does not re-lock while a lock is already held', () => {
      const world = installLockModel();
      world.setLocked(true);
      notePointerLockAtOverlayOpen();

      reacquirePointerLockAfterGestureClose();

      expect(world.request).not.toHaveBeenCalled();
    });

    it('does not re-lock when the game canvas is gone', () => {
      const world = installLockModel();
      world.setLocked(true);
      notePointerLockAtOverlayOpen();
      world.canvas.remove();

      reacquirePointerLockAfterGestureClose();

      expect(world.request).not.toHaveBeenCalled();
    });

    it('does not re-lock (and does not throw) where the Pointer Lock API is missing', () => {
      const world = installLockModel();
      world.setLocked(true);
      notePointerLockAtOverlayOpen();
      delete (world.canvas as { requestPointerLock?: unknown }).requestPointerLock;

      expect(() => reacquirePointerLockAfterGestureClose()).not.toThrow();
      expect(world.request).not.toHaveBeenCalled();
    });

    it('never retries a rejected request (browsers reject non-gesture/denied requests)', async () => {
      const world = installLockModel();
      openTakingCursorFromLock(world);
      world.request.mockRejectedValue(new Error('denied'));

      reacquirePointerLockAfterGestureClose();
      await Promise.resolve();
      await Promise.resolve();

      expect(world.request).toHaveBeenCalledTimes(1);
    });

    it('consumes the record: a second close in the same overlay does not re-lock twice', () => {
      const world = installLockModel();
      openTakingCursorFromLock(world);

      reacquirePointerLockAfterGestureClose();
      reacquirePointerLockAfterGestureClose();

      expect(world.request).toHaveBeenCalledTimes(1);
    });
  });

  describe('positive cases', () => {
    it('re-locks the marked game canvas even when another canvas is earlier in the document', () => {
      const world = installLockModel();
      openTakingCursorFromLock(world);
      const radarCanvas = document.createElement('canvas'); // the radar/weapon-icon canvases render later in canvas-host
      document.body.prepend(radarCanvas);
      world.canvas.setAttribute('data-sa-game-canvas', '');
      world.request.mockClear();

      reacquirePointerLockAfterGestureClose();

      expect(world.request).toHaveBeenCalledTimes(1);
    });

    it('re-locks the first canvas when none is marked (unmarked fallback)', () => {
      const world = installLockModel();
      openTakingCursorFromLock(world);

      reacquirePointerLockAfterGestureClose();

      expect(world.request).toHaveBeenCalledTimes(1);
    });

    it('accepts void-returning engines (requestPointerLock without a Promise)', () => {
      const world = installLockModel();
      openTakingCursorFromLock(world);
      world.request.mockImplementation(() => undefined);

      expect(() => reacquirePointerLockAfterGestureClose()).not.toThrow();
      expect(world.request).toHaveBeenCalledTimes(1);
    });

    it('a fresh open while the pointer is free resets a stale held-at-open record', () => {
      const world = installLockModel();
      world.setLocked(true);
      notePointerLockAtOverlayOpen(); // overlay A took the cursor from a held lock...
      world.setLocked(false);
      notePointerLockAtOverlayOpen(); // ...overlay B opened after the pointer was freed on purpose

      reacquirePointerLockAfterGestureClose();

      expect(world.request).not.toHaveBeenCalled();
    });
  });
});
