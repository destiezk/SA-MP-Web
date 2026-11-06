import type { ShowDialog } from '@samp-web/netcode/index.js';

import { DIALOG_STYLE, type DialogInteraction } from '@opensa/game/plugins/mp/dialog-ui';
import { type CSSProperties, type ReactElement, useState } from 'react';

import { ColoredText } from '../colored-text';
import { noteDialogButtonHandler, useDialogPointerRelease } from './dialog-pointer-release';
import { DialogTabTable, ROW_SELECTED_BG } from './dialog-tab-table';
import { reacquirePointerLockAfterGestureClose } from './pointer-lock-reacquire';

/**
 * The app's one established HUD accent (same literal used by the F2 debugger
 * and the chat/connect panel — see `debug-styles.ts` and `multiplayer-panel.tsx`,
 * both `const ACCENT = '#fd8709'`, and `shell.css`'s `--sa-orange-1`). Reused
 * here, not invented, for the dialog's title-bar accent and primary button.
 */
const ACCENT = '#fd8709';

/** Full-screen dim behind the modal — clickable, unlike the scoreboard overlay. */
const backdropStyle: CSSProperties = {
  alignItems: 'center',
  backgroundColor: 'rgba(0, 0, 0, 0.45)',
  display: 'flex',
  inset: 0,
  justifyContent: 'center',
  position: 'absolute',
  zIndex: 30, // above the scoreboard (25) — a dialog is modal
};

const panelStyle: CSSProperties = {
  backgroundColor: 'rgba(0, 0, 0, 0.85)',
  border: '1px solid rgba(255, 255, 255, 0.25)',
  borderRadius: 4,
  display: 'flex',
  flexDirection: 'column',
  fontFamily: '"Courier New", monospace',
  maxHeight: '70%',
  maxWidth: 480,
  minWidth: 340,
  overflow: 'hidden',
  userSelect: 'none',
  width: '46%',
};

/**
 * SA-style title strip: slightly lighter than the panel, bold caption, with
 * an orange accent divider (reuses the app's existing `ACCENT`, not a new
 * colour). Caption text itself stays the prior white default — real captions
 * without an embedded `{RRGGBB}` tag render plain/white on a real server (see
 * the "[Unregistered-Player] Help..." title in
 * public-play-session-2026-10-23 (historical report, removed)), so only
 * a server-chosen tag (via `ColoredText`) should ever tint the caption text.
 */
const titleBarStyle: CSSProperties = {
  backgroundColor: 'rgba(255, 255, 255, 0.10)',
  // Longhand (not the `borderBottom` shorthand) so the accent colour is independently
  // inspectable via getComputedStyle in tests, regardless of shorthand-parsing support.
  borderBottomColor: ACCENT,
  borderBottomStyle: 'solid',
  borderBottomWidth: 2,
  color: '#ffffff',
  flexShrink: 0,
  fontSize: 15,
  fontWeight: 'bold',
  letterSpacing: 0.5,
  padding: '8px 14px',
};

/** Body area (message text, rows or the input field); scrolls when long. */
const bodyStyle: CSSProperties = {
  color: '#e8e8e8',
  flex: '1 1 auto',
  fontSize: 13,
  lineHeight: 1.45,
  overflowY: 'auto',
  padding: '12px 14px',
  whiteSpace: 'pre-wrap',
};

/** List rows: tabs keep their column alignment (monospace + pre). */
const rowStyle: CSSProperties = {
  cursor: 'pointer',
  padding: '2px 6px',
  whiteSpace: 'pre',
};

const inputStyle: CSSProperties = {
  backgroundColor: 'rgba(255, 255, 255, 0.10)',
  border: '1px solid rgba(255, 255, 255, 0.35)',
  borderRadius: 2,
  color: '#ffffff',
  fontFamily: 'inherit',
  fontSize: 14,
  marginTop: 10,
  padding: '6px 8px',
  width: '100%',
};

/** Bottom button row: one button centers; two sit at opposite corners (SA layout). */
const buttonsStyle: CSSProperties = {
  display: 'flex',
  flexShrink: 0,
  gap: 10,
  justifyContent: 'space-between',
  padding: '10px 14px 12px',
};

/**
 * Shared button chrome. The First/primary button (left, per the SA layout
 * noted on `buttonsStyle` above) gets the accent border to mark it as the
 * default action (`Enter` submits it); the Second button keeps the original
 * plain border. Only the border colour differs — text colour/background/
 * sizing are unchanged from the single style this replaces, so existing
 * colour-tag assertions on button label text are unaffected.
 */
const buttonBaseStyle: CSSProperties = {
  backgroundColor: 'rgba(255, 255, 255, 0.12)',
  borderRadius: 3,
  color: '#ffffff',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 14,
  minWidth: 110,
  padding: '6px 16px',
};

const primaryButtonStyle: CSSProperties = { ...buttonBaseStyle, border: `1px solid ${ACCENT}` };
const secondaryButtonStyle: CSSProperties = { ...buttonBaseStyle, border: '1px solid rgba(255, 255, 255, 0.4)' };

/**
 * The SA-MP dialog modal (RPC 61): title bar, style-dependent body — message
 * text (MSGBOX), a single-line input (INPUT, masked for PASSWORD), scrollable
 * selectable rows with the selected one highlighted (LIST/TABLIST, plus the
 * non-selectable header strip for TABLIST_HEADERS) — and the First/Second
 * button pair (a lone FirstButton centers).
 *
 * PURE VIEW over the {@link DialogInteraction} state machine — it owns no
 * network or keyboard logic:
 *
 * - row click → `state.select(index)` (visual only; submitting still needs a
 *   button/key)
 * - input typing → `state.setText(next)` (the DOM input edits the text; the
 *   state machine clamps to 128 chars and stores RAW text — PASSWORD masking
 *   is done here via `<input type="password">`)
 * - First/Second button click → `onSubmit` with the exact RPC 62 payload from
 *   `state.submitFirst()` / `state.submitSecond()`
 * - while mounted it frees the canvas pointer lock (`useDialogPointerRelease`): a locked pointer
 *   retargets every real mouse event to the canvas, so without this the buttons and rows ignore
 *   a real click and only Enter works (2026-10-23 live /teles runs)
 * - the First/Second button CLICKS re-acquire the canvas lock inside the closing gesture
 *   (`reacquirePointerLockAfterGestureClose`, 2026-10-24 UX judgement — native SA-MP never shows a
 *   cursor, so it never has this dance; gated + one-line revert in pointer-lock-reacquire.ts)
 *
 * NO key listeners here — the round-3 wiring owns the keyboard and is expected
 * to call, on the window/dialog keydown:
 * - `Enter` → treat as `state.submitFirst()` (forward like a FirstButton click)
 * - `Escape` → treat as `state.submitSecond()` (also closes one-button dialogs)
 * - `ArrowUp` / `ArrowDown` (list styles) → `state.moveSelection(-1 / +1)`
 * - `Tab` → preventDefault (focus stays trapped in the modal)
 * - printable keys / Backspace (input styles) → land in the text field natively
 *   (keep it focused; `state.text` follows via onChange)
 * and to re-render after every mutating call (a version counter in component
 * state is enough — mutations are plain assignments). The lone `useState`
 * below is exactly that: a repaint nudge after typing, so the 128-char clamp
 * and any parent state stay in sync; the text itself lives in the state machine.
 */
export function DialogPanel({
  dialog,
  onSubmit,
  state,
}: {
  /** The raw RPC 61 dialog (caption, buttons, style as sent). */
  dialog: ShowDialog;
  /** Receives the exact RPC 62 payload fields of the pressed button. */
  onSubmit: (response: number, listItem: number, text: string) => void;
  /** The interaction state machine built for `dialog`. */
  state: DialogInteraction;
}): null | ReactElement {
  const [, repaint] = useState(0); // re-render nudge after in-place mutations (see JSDoc)
  useDialogPointerRelease(dialog);
  const resetAtTabs = dialog.Style === DIALOG_STYLE.TABLIST || dialog.Style === DIALOG_STYLE.TABLIST_HEADERS;
  const first = () => {
    noteDialogButtonHandler();
    const payload = state.submitFirst();
    onSubmit(payload.Response, payload.ListItem, payload.Text);
    // The click that closes the dialog is a user gesture — the one moment the browser allows
    // re-locking the canvas (2026-10-24 pointer-lock UX; gated/no-op conditions in
    // pointer-lock-reacquire.ts). Enter/Escape closes have no gesture and never re-lock.
    reacquirePointerLockAfterGestureClose();
  };
  const second = () => {
    noteDialogButtonHandler();
    const payload = state.submitSecond();
    onSubmit(payload.Response, payload.ListItem, payload.Text);
    reacquirePointerLockAfterGestureClose();
  };

  return (
    <div data-sa-dialog="panel" style={backdropStyle}>
      <div style={panelStyle}>
        <div style={titleBarStyle}>
          <ColoredText text={dialog.Title} />
        </div>
        <div style={bodyStyle}>
          {state.isListStyle() && resetAtTabs ? (
            <DialogTabTable
              header={state.header}
              onSelect={(index) => {
                state.select(index);
                repaint((version) => version + 1);
              }}
              rows={state.rows}
              selection={state.selection}
            />
          ) : state.isListStyle() ? (
            <>
              {state.rows.map((row, index) => (
                <div
                  key={index}
                  onClick={() => {
                    state.select(index);
                    repaint((version) => version + 1);
                  }}
                  style={{ ...rowStyle, backgroundColor: index === state.selection ? ROW_SELECTED_BG : 'transparent' }}
                >
                  <ColoredText text={row} />
                </div>
              ))}
            </>
          ) : (
            <>
              <ColoredText text={dialog.Body} />
              {state.isInputStyle() && (
                <input
                  autoComplete="off"
                  autoFocus
                  onChange={(event) => {
                    state.setText(event.target.value);
                    repaint((version) => version + 1);
                  }}
                  style={inputStyle}
                  type={dialog.Style === DIALOG_STYLE.PASSWORD ? 'password' : 'text'}
                  value={state.text}
                />
              )}
            </>
          )}
        </div>
        <div style={buttonsStyle}>
          <button onClick={first} style={primaryButtonStyle} type="button">
            <ColoredText text={dialog.FirstButton} />
          </button>
          {dialog.SecondButton !== '' && (
            <button onClick={second} style={secondaryButtonStyle} type="button">
              <ColoredText text={dialog.SecondButton} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
