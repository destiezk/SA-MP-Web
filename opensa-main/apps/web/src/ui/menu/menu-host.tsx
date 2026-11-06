import type { MenuEvent, TrackedMenu } from '@samp-web/client/samp-session.js';

import { type ReactElement, useEffect, useRef, useState } from 'react';

import { isTouchDevice } from '../controls/is-touch-device';
import { notePointerLockAtOverlayOpen, reacquirePointerLockAfterGestureClose } from '../hud/pointer-lock-reacquire';
import { firstSelectableRow, isRowSelectable, menuKeyAction, NO_ROW, stepSelection } from './menu-model';
import { MenuPanel } from './menu-panel';

/**
 * The multiplayer surface the host needs (`MpConnection` satisfies it structurally — the
 * textdraw layer's TextdrawSource pattern, so the host stays decoupled from the connection class).
 */
export interface MenuSource {
  /** ESC (client RPC 140; the session sends it once per shown menu and drops a stale `menuId`). */
  exitMenu(menuId: number): void;
  /** Class selection is on screen (optional: polled; a source without it never yields to the class panel). */
  isSelectingClass?(): boolean;
  /** The menu RPC 77 is showing now, or null. */
  menuOf(): null | TrackedMenu;
  /** RPC 76/77/78 lifecycle: `show` carries the menu, `hide` closes it. */
  onMenu(cb: (event: MenuEvent) => void): () => void;
  /** RPC 83 begin / end (optional: a source without it never yields to textdraw selection). */
  onTextdrawSelect?(cb: (event: { type: 'begin' | 'end' }) => void): () => void;
  /** Enter / click on a row of menu `menuId` (client RPC 132; the session drops disabled, out-of-range and stale-menu rows). */
  selectMenuRow(row: number, menuId: number): void;
  /** The active RPC 83 textdraw selection, or null (optional, see onTextdrawSelect). */
  textdrawSelectOf?(): unknown;
}

/** Cadence of the class-selection poll (the class panel's own state has no event either). */
const OTHER_SCREEN_POLL_MS = 250;

/**
 * The wiring half of the menu: follows the connection's menu bus, frees the cursor while a menu is
 * visible, and routes ArrowUp / ArrowDown / Enter / Escape through a window capture-phase keydown (the
 * textdraw layer's Escape precedent) so the app's Escape pause and the game's movement sources never see
 * the menu keys. Mouse: hover highlights and click selects a selectable row.
 *
 * `suspended` hides the menu and ignores its keys without replying (judgement: a dialog, RPC 61, is
 * modal and wins; the paused shell owns Escape). Textdraw selection and class selection suspend it the
 * same way (see useOtherScreenActive). The menu stays open in the session and returns when the
 * suspension ends. Selecting or exiting closes the panel immediately (never wait for the server); every
 * reply names the menu it answers so the session can drop one that raced a server replace.
 * Touch devices get a Close button (judgement: no Esc there). The row click that closes the menu
 * re-acquires the canvas pointer lock (UX judgement, one-line revert in pointer-lock-reacquire.ts).
 */
export function MenuHost({
  onVisibleChange,
  source,
  suspended,
}: {
  /** Reports whether the panel is on screen (the host hides the "Click to play" prompt while it is). */
  onVisibleChange?: (visible: boolean) => void;
  source: MenuSource | null;
  suspended: boolean;
}): null | ReactElement {
  const [menu, setMenu] = useState<null | TrackedMenu>(null);
  const [selection, setSelection] = useState(NO_ROW);
  const selectionRef = useRef(NO_ROW);
  const otherScreen = useOtherScreenActive(source);
  const [closable] = useState(isTouchDevice);
  const visible = menu !== null && !suspended && !otherScreen;

  function select(next: number): void {
    selectionRef.current = next;
    setSelection(next);
  }

  useEffect(() => {
    if (source === null) {
      setMenu(null);

      return;
    }
    const current = source.menuOf();
    setMenu(current);
    select(current === null ? NO_ROW : firstSelectableRow(current));

    return source.onMenu((event) => {
      setMenu(event.type === 'show' ? event.menu : null);
      select(selectionAfter(event));
    });
  }, [source]);

  useEffect(() => {
    onVisibleChange?.(visible);
  }, [onVisibleChange, visible]);

  // Record (once per false→true transition, before the release effect below frees the lock) whether
  // the menu opened while the canvas lock was held: the row-click close re-locks only when the menu
  // TOOK the cursor from a lock — a menu opening while the pointer is already free (pause, F2, chat,
  // touch) changes nothing when it closes (pointer-lock-reacquire.ts).
  const notedLockRef = useRef(false);
  useEffect(() => {
    if (visible && !notedLockRef.current) {
      notedLockRef.current = true;
      notePointerLockAtOverlayOpen();
    } else if (!visible) {
      notedLockRef.current = false;
    }
  }, [visible]);

  useEffect(() => {
    if (!visible || source === null || menu === null) {
      return;
    }
    document.exitPointerLock?.(); // the pointer-lock look would swallow the cursor
    // A lock granted while the menu is up (a pending "Click to play" or gesture-close re-lock
    // request) would swallow the cursor too: menus need it. Same re-release guard as the dialog's
    // release hook — releasing fires a change with null, so no loop.
    const onLockChange = (): void => {
      if (document.pointerLockElement) {
        document.exitPointerLock?.();
      }
    };
    document.addEventListener('pointerlockchange', onLockChange);
    const onKeyDown = (event: KeyboardEvent): void => {
      const action = menuKeyAction(event);
      if (action === null) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (action.type === 'move') {
        select(stepSelection(menu, selectionRef.current, action.delta));
      } else if (action.type === 'select') {
        if (replyRow(source, menu, selectionRef.current)) {
          setMenu(null);
        }
      } else {
        source.exitMenu(menu.id);
        setMenu(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);

    return (): void => {
      document.removeEventListener('pointerlockchange', onLockChange);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menu, source, visible]);

  if (!visible || source === null) {
    return null;
  }

  return (
    <div className="sa-menu-layer">
      <MenuPanel
        menu={menu}
        onClose={
          closable
            ? () => {
                source.exitMenu(menu.id);
                setMenu(null);
              }
            : undefined
        }
        onHover={select}
        onSelect={(row) => {
          if (replyRow(source, menu, row)) {
            setMenu(null);
            // The row click that closes the menu is a user gesture — the one moment the browser
            // allows re-locking the canvas (pointer-lock-reacquire.ts; Enter/Escape closes have no
            // gesture and never re-lock, the touch Close button is a no-op on lock-free touch).
            reacquirePointerLockAfterGestureClose();
          }
        }}
        selection={selection}
      />
    </div>
  );
}

/** Selection after a menu event: a shown menu starts on its first selectable row, a hide clears it. */
export function selectionAfter(event: MenuEvent): number {
  return event.type === 'show' ? firstSelectableRow(event.menu) : NO_ROW;
}

/** Reply with `row` when it is selectable; true when an RPC 132 was requested (the caller closes the panel). */
function replyRow(source: MenuSource, menu: TrackedMenu, row: number): boolean {
  if (!isRowSelectable(menu, row)) {
    return false;
  }
  source.selectMenuRow(row, menu.id);

  return true;
}

/**
 * True while a screen that owns the same keys is up: RPC 83 textdraw selection (its layer takes Escape) or
 * class selection (its host takes Enter / arrows). Judgement (F5): those win, exactly like a dialog - the
 * menu is hidden and silent, stays open in the session, and returns when the other screen ends. No window
 * handler is ever shared, so one Escape cannot both cancel the selection and exit the menu.
 */
function useOtherScreenActive(source: MenuSource | null): boolean {
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (source === null) {
      setActive(false);

      return;
    }
    const read = (): void => setActive(source.textdrawSelectOf?.() != null || source.isSelectingClass?.() === true);
    read();
    const off = source.onTextdrawSelect?.(read);
    const poll = window.setInterval(read, OTHER_SCREEN_POLL_MS);

    return (): void => {
      off?.();
      window.clearInterval(poll);
    };
  }, [source]);

  return active;
}
