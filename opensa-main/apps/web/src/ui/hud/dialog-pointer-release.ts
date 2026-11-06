import { useEffect } from 'react';

import { notePointerLockAtOverlayOpen } from './pointer-lock-reacquire';

/** Read-only diagnostic for live runs: `window.__opensaDialogClicks` (see the 2026-10-23 dialog-click README). */
export interface DialogClickDiagnostics {
  buttonHandlerRuns: number;
  events: Record<DialogMouseEventType, DialogEventCounter>;
  last: null | {
    insideButton: boolean;
    insideDialog: boolean;
    locked: boolean;
    tag: string;
    type: DialogMouseEventType;
  };
  lockedAtOpen: number;
  lockReleases: number;
  opens: number;
}

export interface DialogEventCounter {
  insideButton: number;
  insideDialog: number;
  total: number;
  whileLocked: number;
}

/**
 * While the pointer is locked (the canvas "Click to play" capture) the browser retargets every
 * real mouse event to the locked element and sends no cursor position, so a click on a dialog
 * button or row never reaches the DOM node under the cursor (Enter still works: key events follow
 * focus). The menu host and the textdraw selection layer already free the cursor for the same
 * reason; the dialog modal must do it too.
 */
export type DialogMouseEventType = 'click' | 'mousedown' | 'mouseup' | 'pointerdown';

declare global {
  interface Window {
    __opensaDialogClicks?: DialogClickDiagnostics;
  }
}

const DIALOG_ROOT_SELECTOR = '[data-sa-dialog]';
const EVENT_TYPES: readonly DialogMouseEventType[] = ['pointerdown', 'mousedown', 'mouseup', 'click'];

/** Called by the panel's First/Second button handlers: proves the React handler itself ran. */
export function noteDialogButtonHandler(): void {
  if (typeof window !== 'undefined') {
    diagnosticsOf(window).buttonHandlerRuns += 1;
  }
}

/**
 * Frees the cursor whenever `dialog` (a new RPC 61) is shown and again if a lock lands while it is
 * open (a pending "Click to play" request can be granted after the dialog appeared), and records
 * passive capture-phase mouse counters (never preventDefault/stopPropagation) for the next live run.
 * The close-side counterpart (re-lock from the button-click gesture) lives in the panel's button
 * handlers via pointer-lock-reacquire.ts — an Esc/Enter close has no gesture and must not re-lock.
 */
export function useDialogPointerRelease(dialog: unknown): void {
  // Mount-only (NOT [dialog]), declared before the release effect so it records BEFORE the lock is
  // freed: the gesture-close re-lock only happens when the dialog TOOK the cursor from a held lock.
  // A replacement RPC 61 keeps the flag recorded by the dialog that first took the cursor, so a
  // chained-dialog flow still re-locks at its final click; a fresh panel mount always re-records
  // (the pointer may have been freed on purpose in between — pause, F2, chat, touch).
  useEffect(() => {
    notePointerLockAtOverlayOpen();
  }, []);
  useEffect(() => {
    const diagnostics = diagnosticsOf(window);
    diagnostics.opens += 1;
    if (document.pointerLockElement) {
      diagnostics.lockedAtOpen += 1;
    }
    releasePointerLock(document, diagnostics);

    const onLockChange = (): void => {
      if (document.pointerLockElement) {
        releasePointerLock(document, diagnostics);
      }
    };
    const onMouse = (event: Event): void => {
      const type = event.type as DialogMouseEventType;
      const target = event.target instanceof Element ? event.target : null;
      const insideDialog = target?.closest(DIALOG_ROOT_SELECTOR) != null;
      const insideButton = insideDialog && target?.closest('button') != null;
      const locked = Boolean(document.pointerLockElement);
      const counter = diagnostics.events[type];
      counter.total += 1;
      counter.insideDialog += insideDialog ? 1 : 0;
      counter.insideButton += insideButton ? 1 : 0;
      counter.whileLocked += locked ? 1 : 0;
      diagnostics.last = { insideButton, insideDialog, locked, tag: target?.tagName ?? '', type };
    };

    document.addEventListener('pointerlockchange', onLockChange);
    for (const type of EVENT_TYPES) {
      document.addEventListener(type, onMouse, { capture: true, passive: true });
    }

    return (): void => {
      document.removeEventListener('pointerlockchange', onLockChange);
      for (const type of EVENT_TYPES) {
        document.removeEventListener(type, onMouse, { capture: true });
      }
    };
  }, [dialog]);
}

function diagnosticsOf(win: Window): DialogClickDiagnostics {
  win.__opensaDialogClicks ??= {
    buttonHandlerRuns: 0,
    events: { click: emptyCounter(), mousedown: emptyCounter(), mouseup: emptyCounter(), pointerdown: emptyCounter() },
    last: null,
    lockedAtOpen: 0,
    lockReleases: 0,
    opens: 0,
  };

  return win.__opensaDialogClicks;
}

function emptyCounter(): DialogEventCounter {
  return { insideButton: 0, insideDialog: 0, total: 0, whileLocked: 0 };
}

function releasePointerLock(doc: Document, diagnostics: DialogClickDiagnostics): void {
  if (doc.pointerLockElement !== null && doc.pointerLockElement !== undefined) {
    diagnostics.lockReleases += 1;
  }
  doc.exitPointerLock?.();
}
