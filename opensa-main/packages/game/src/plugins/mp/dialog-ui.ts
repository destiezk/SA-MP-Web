import type { ShowDialog } from '@samp-web/netcode/index.js';

import { stripEmbeddedColors } from '../../textdraws/color-embedding';

/**
 * SA-MP dialog styles (the RPC 61 `Style` byte, dialog.hpp).
 */
export const DIALOG_STYLE = {
  /** Body text plus a single-line input. */
  INPUT: 1,
  /** Scrollable list of body lines; Enter submits the selected row. */
  LIST: 2,
  /** Plain message box — body text, no input, no list. */
  MSGBOX: 0,
  /** INPUT, but the text field renders masked (the state still holds raw text). */
  PASSWORD: 3,
  /** LIST with tab-separated columns per row. */
  TABLIST: 4,
  /** TABLIST whose FIRST body line is a non-selectable header. */
  TABLIST_HEADERS: 5,
} as const;

/** The exact payload of RPC 62 OnPlayerDialogResponse (frozen codec field order). */
export interface DialogResponsePayload {
  /** The dialog id from RPC 61 (the server matches it against its bookkeeping). */
  readonly ID: number;
  /** Selected row for LIST/TABLIST/TABLIST_HEADERS; -1 for every other style. */
  readonly ListItem: number;
  /** 1 = first/left button (Enter), 0 = second/right button (Escape). */
  readonly Response: number;
  /** Input text (INPUT/PASSWORD), the selected row's text (list styles), else ''. */
  readonly Text: string;
}

/** Styles with a single-line text input. */
export function styleIsInput(style: number): boolean {
  return style === DIALOG_STYLE.INPUT || style === DIALOG_STYLE.PASSWORD;
}

/** Styles whose body is a selectable row list. */
export function styleIsList(style: number): boolean {
  return style === DIALOG_STYLE.LIST || style === DIALOG_STYLE.TABLIST || style === DIALOG_STYLE.TABLIST_HEADERS;
}

/** The vanilla client's dialog input box limit (the wire field fits 255). */
const MAX_INPUT_CHARS = 128;

/** No row selected (list styles with an empty body, and every non-list style). */
const NO_LIST_ITEM = -1;

/**
 * Pure interaction state for ONE open SA-MP dialog — zero React, zero DOM, zero
 * key listeners. The renderer (dialog-panel.tsx) draws from it; the key wiring
 * (round 3) drives it:
 *
 * - `Enter` → {@link submitFirst} (also the FirstButton click)
 * - `Escape` → {@link submitSecond} (also the SecondButton click — and the
 *   close of a one-button dialog: vanilla sends Response 0 either way)
 * - `ArrowUp` / `ArrowDown` on list styles → {@link moveSelection}(-1 / +1)
 * - typing on INPUT/PASSWORD → {@link setText} with the input field's next value
 *
 * Both `submit*` methods return the exact RPC 62 payload; forward it as
 * `MpConnection.respondDialog(payload.Response, payload.ListItem, payload.Text)`.
 * Mutations are plain assignments — the owner re-renders after each call (e.g. a
 * version counter in component state).
 */
export class DialogInteraction {
  readonly dialog: ShowDialog;
  /** TABLIST_HEADERS only: the first body line (rendered, never selectable). */
  readonly header: null | string;
  /** Selectable rows (the full body for LIST/TABLIST, minus the header for TABLIST_HEADERS). */
  readonly rows: string[];

  private selectionValue = 0;
  private textValue = '';

  constructor(dialog: ShowDialog) {
    this.dialog = dialog;
    // An empty body is NO rows (a bare split would yield one empty line).
    const lines = dialog.Body === '' ? [] : dialog.Body.split('\n');
    // A final newline terminates the last row; the server excludes it when validating ListItem.
    if (dialog.Body.endsWith('\n')) lines.pop();
    if (dialog.Style === DIALOG_STYLE.TABLIST_HEADERS) {
      this.header = lines[0] ?? '';
      this.rows = lines.slice(1);

      return;
    }
    this.header = null;
    this.rows = styleIsList(dialog.Style) ? lines : [];
  }

  /** Selected row index (list styles; indexes {@link rows}, so TABLIST_HEADERS counts data rows only). */
  get selection(): number {
    return this.rows.length === 0 ? NO_LIST_ITEM : this.selectionValue;
  }

  /** Current input text (INPUT/PASSWORD; raw — password masking is a view concern). */
  get text(): string {
    return this.textValue;
  }

  /** Whether this dialog renders a selectable row list (LIST/TABLIST/TABLIST_HEADERS). */
  isListStyle(): boolean {
    return styleIsList(this.dialog.Style);
  }

  /** Whether this dialog renders a text input (INPUT/PASSWORD). */
  isInputStyle(): boolean {
    return styleIsInput(this.dialog.Style);
  }

  /**
   * Move the list selection by `delta` rows (ArrowUp = -1, ArrowDown = +1).
   * WRAPS like the vanilla list (up from the first row lands on the last);
   * no-op for input/message styles or an empty list.
   */
  moveSelection(delta: number): void {
    if (!this.isListStyle() || this.rows.length === 0) {
      return;
    }
    const count = this.rows.length;
    this.selectionValue = (((this.selectionValue + delta) % count) + count) % count;
  }

  /**
   * Select row `index` absolutely (a list row CLICK in the view). Clamped into
   * range; no-op for input/message styles or an empty list.
   */
  select(index: number): void {
    if (!this.isListStyle() || this.rows.length === 0) {
      return;
    }
    this.selectionValue = Math.min(this.rows.length - 1, Math.max(0, index));
  }

  /**
   * Replace the input text (INPUT/PASSWORD only; no-op otherwise). Clamped to
   * {@link MAX_INPUT_CHARS} characters like the vanilla input box.
   */
  setText(text: string): void {
    if (this.isInputStyle()) {
      this.textValue = text.slice(0, MAX_INPUT_CHARS);
    }
  }

  /**
   * Enter / FirstButton: Response 1. For list styles the payload carries the
   * selected row (its index in {@link rows} and its colour-stripped text;
   * TABLIST styles submit only the first column); for INPUT/PASSWORD the
   * typed text; ListItem is -1 and Text empty for MSGBOX (the server rejects listitem != -1 there).
   */
  submitFirst(): DialogResponsePayload {
    return this.submit(1);
  }

  /**
   * Escape / SecondButton: Response 0 — vanilla behaviour whether or not the
   * server gave a second button (a one-button dialog closes with 0 too). The
   * list selection still rides along, exactly like a first-button submit.
   */
  submitSecond(): DialogResponsePayload {
    return this.submit(0);
  }

  private submit(response: number): DialogResponsePayload {
    if (this.isListStyle() && this.rows.length > 0) {
      const listItem = this.selectionValue;
      const row = this.rows[listItem] ?? '';
      const text = this.dialog.Style === DIALOG_STYLE.LIST ? row : (row.split('\t')[0] ?? '');

      return { ID: this.dialog.ID, ListItem: listItem, Response: response, Text: stripEmbeddedColors(text) };
    }

    return {
      ID: this.dialog.ID,
      ListItem: NO_LIST_ITEM,
      Response: response,
      Text: this.isInputStyle() ? this.textValue : '',
    };
  }
}
