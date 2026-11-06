/**
 * Re-acquire the canvas pointer lock from the mouse gesture that CLOSES a cursor-needing overlay
 * (2026-10-24 pointer-lock UX slice; see pointer-lock-ux-2026-10-24 (historical report, removed)).
 *
 * UX JUDGEMENT, not native SA-MP evidence: a native client never shows a cursor, so it never has to
 * re-lock one. After the 2026-10-23 pointer-release fix, every dialog/menu close cost one extra
 * "Click to play" click — a context switch native SA-MP never has. This closes that gap only for
 * close-by-click flows:
 *
 * - Browser constraint: `requestPointerLock()` must run inside a user-gesture (transient activation)
 *   task. The closing CLICK is the only such moment on these paths — an Esc/Enter close, a server
 *   hide and a chat Enter/Esc are keyboard/network events, so they keep the 2026-10-23 fallback
 *   (cursor stays free, "Click to play" returns).
 * - The request targets the game canvas (a sibling of the overlays in canvas-host.tsx) with the same
 *   swallow-everything shape as the "Click to play" handler (`capture()`); a rejected request is
 *   never retried, so a denied/late grant cannot loop.
 * - Only overlays that TOOK the cursor from a held lock re-lock (see notePointerLockAtOverlayOpen):
 *   when the pointer was already free at open (pause, F2 debugger, chat, touch), closing is a no-op.
 */

/**
 * One-line revert: change `true` to `false` to restore the 2026-10-23 behaviour (the cursor stays
 * free after every close; "Click to play" always returns).
 */
export const REACQUIRE_POINTER_LOCK_ON_GESTURE_CLOSE = true;

/**
 * The shell's full-screen overlays share `.sa-overlay` (pause menu, disclaimer, error — see
 * multiplayer-panel.tsx's `isShellOverlayOpen` and hud/tab-context.ts). While one is up the shell
 * owns the screen and the lock must not be taken from it.
 */
const SHELL_OVERLAY_SELECTOR = '.sa-overlay';

/** True when the overlay now closing opened while the canvas lock was held. */
let pointerLockedAtOverlayOpen = false;

/**
 * Record whether the canvas lock was HELD when an overlay opened. Called by each cursor-needing
 * overlay at its open (dialog: once per panel mount; menu: once per visible transition) BEFORE its
 * release effect frees the lock. Every new open overwrites — a fresh open while the pointer is
 * already free resets a stale flag.
 */
export function notePointerLockAtOverlayOpen(doc: Document = document): void {
  pointerLockedAtOverlayOpen = doc.pointerLockElement !== null && doc.pointerLockElement !== undefined;
}

/**
 * Re-request the canvas pointer lock inside the closing gesture. No-op (and safe to call) when the
 * feature is reverted, the overlay opened with the pointer already free, a shell overlay (pause) is
 * up, a lock is already held, there is no game canvas, or the engine has no Pointer Lock API.
 */
export function reacquirePointerLockAfterGestureClose(doc: Document = document): void {
  if (!REACQUIRE_POINTER_LOCK_ON_GESTURE_CLOSE) {
    return;
  }
  if (!pointerLockedAtOverlayOpen || doc.querySelector(SHELL_OVERLAY_SELECTOR) !== null) {
    return;
  }
  if (doc.pointerLockElement !== null && doc.pointerLockElement !== undefined) {
    return;
  }
  // The marked game canvas (staged one-line canvas-host marker fragment, see the README); the
  // unmarked fallback keeps this working without it — canvas-host.tsx renders the game canvas first
  // in the document, before the radar/weapon-icon canvases.
  const canvas = doc.querySelector<HTMLCanvasElement>('canvas[data-sa-game-canvas]') ?? doc.querySelector('canvas');
  if (canvas === null || typeof canvas.requestPointerLock !== 'function') {
    return;
  }
  pointerLockedAtOverlayOpen = false; // consumed: one request per closing gesture, never a retry
  // Same shape as canvas-host.tsx `capture()`: older engines return void, newer ones a Promise that
  // can reject (gesture expired / denied); the rejection is swallowed and nothing re-requests.
  void Promise.resolve(canvas.requestPointerLock()).catch(() => undefined);
}
