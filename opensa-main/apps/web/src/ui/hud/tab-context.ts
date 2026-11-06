/**
 * What the keyboard Tab key should do while the multiplayer session is online. Read from the DOM at
 * key time so the HUD needs no props from the (root-owned) canvas host:
 * - `paused`: the pause menu (`.sa-overlay`) is up - Tab must move focus to "Continue", no scoreboard.
 * - `capture-prompt`: "Click to play" (`.sa-capture`) is up and the pointer is not locked - the board
 *   still shows, but Tab keeps its default so keyboard users can reach the button.
 * - `playing`: the real hold-Tab scoreboard; Tab is suppressed for the hold (no focus cycling).
 */
export type TabContext = 'capture-prompt' | 'paused' | 'playing';

export function tabContextOf(doc: Document): TabContext {
  if (doc.querySelector('.sa-overlay') !== null) return 'paused';
  if (doc.querySelector('.sa-capture') !== null && !doc.pointerLockElement) return 'capture-prompt';

  return 'playing';
}
