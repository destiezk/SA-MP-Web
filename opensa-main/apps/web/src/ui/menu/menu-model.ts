import type { TrackedMenu } from '@samp-web/client/samp-session.js';

/** What a pressed key means for the open menu. */
export type MenuAction = { delta: -1 | 1; type: 'move' } | { type: 'exit' } | { type: 'select' };

/** The slice of a KeyboardEvent the router reads (a plain object in tests). */
export interface MenuKeyEvent {
  altKey?: boolean;
  ctrlKey?: boolean;
  key: string;
  metaKey?: boolean;
  repeat?: boolean;
  target?: unknown;
}

/** No row can be highlighted (an empty or fully disabled menu). */
export const NO_ROW = -1;

/** The row highlighted when a menu opens: the first selectable one, else NO_ROW. */
export function firstSelectableRow(menu: TrackedMenu): number {
  return stepSelection(menu, NO_ROW, 1);
}

/**
 * Whether a click / Enter on `row` may produce a reply. open.mp never checks disabled rows
 * and drops a row >= the column-0 count, so the client enforces both (SampSession.selectMenuRow
 * repeats the same rule on the wire side). A disabled menu (DisableMenu) selects nothing.
 */
export function isRowSelectable(menu: TrackedMenu, row: number): boolean {
  return menu.enabled && Number.isInteger(row) && row >= 0 && row < menu.rows.length && menu.rows[row].enabled;
}

/** Text inputs keep their keys (chat, dialog fields): the menu never steals them. */
export function isTypingTarget(target: unknown): boolean {
  const element = target as null | undefined | { isContentEditable?: unknown; tagName?: unknown };
  const tag = typeof element?.tagName === 'string' ? element.tagName.toUpperCase() : '';

  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || element?.isContentEditable === true;
}

/**
 * Keyboard map: ArrowUp / ArrowDown move, Enter selects, Escape exits. Enter and Escape ignore key
 * repeat (a held key must not reply twice); modified chords and typing targets are not menu keys.
 */
export function menuKeyAction(event: MenuKeyEvent): MenuAction | null {
  if (event.altKey === true || event.ctrlKey === true || event.metaKey === true || isTypingTarget(event.target)) {
    return null;
  }
  switch (event.key) {
    case 'ArrowDown':
      return { delta: 1, type: 'move' };
    case 'ArrowUp':
      return { delta: -1, type: 'move' };
    case 'Enter':
      return event.repeat === true ? null : { type: 'select' };
    case 'Escape':
      return event.repeat === true ? null : { type: 'exit' };
    default:
      return null;
  }
}

/**
 * Move the highlight by one selectable row, wrapping at both ends (like the dialog list) and skipping
 * disabled rows. From NO_ROW a step down lands on the first and a step up on the last selectable row.
 * Returns NO_ROW when nothing is selectable. Judgement: wrap + skip is not stated by the oracle.
 */
export function stepSelection(menu: TrackedMenu, current: number, delta: -1 | 1): number {
  const count = menu.rows.length;
  let row = current === NO_ROW && delta === -1 ? count : current;
  for (let tried = 0; tried < count; tried++) {
    row = (row + delta + count) % count;
    if (isRowSelectable(menu, row)) {
      return row;
    }
  }

  return NO_ROW;
}
