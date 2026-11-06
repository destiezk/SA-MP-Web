// @vitest-environment jsdom
import type { ShowDialog } from '@samp-web/netcode/index.js';

import { DIALOG_STYLE, DialogInteraction } from '@opensa/game/plugins/mp/dialog-ui';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DialogPanel } from './dialog-panel';

/** The app's established HUD accent reused for the title-bar divider and the primary button (see dialog-panel.tsx). */
const ACCENT_RGB = 'rgb(253, 135, 9)';

function show(partial: Partial<ShowDialog> = {}): ShowDialog {
  return {
    Body: '',
    FirstButton: 'OK',
    ID: 42,
    SecondButton: 'Cancel',
    Style: DIALOG_STYLE.MSGBOX,
    Title: 'Title',
    ...partial,
  };
}

/** Row <div>s only have `cursor: pointer` inline (buttons are <button>s; the header row is `cursor: default`). */
function rowDivs(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('div')].filter((element) => element.style.cursor === 'pointer');
}

afterEach(() => cleanup());

describe('DialogPanel — 2026-10-23 styling pass regressions', () => {
  describe('negative cases', () => {
    it('does not add a phantom empty row for a LIST body ending in a trailing newline', () => {
      const dialog = show({ Body: 'Alpha\nBravo\n', Style: DIALOG_STYLE.LIST });
      const state = new DialogInteraction(dialog);
      const view = render(createElement(DialogPanel, { dialog, onSubmit: vi.fn(), state }));

      expect(rowDivs(view.container)).toHaveLength(2);
    });

    it('does not tint the default (untagged) caption orange — only a server {RRGGBB} tag should colour it', () => {
      const dialog = show({ Title: 'Plain Caption' });
      const state = new DialogInteraction(dialog);
      const view = render(createElement(DialogPanel, { dialog, onSubmit: vi.fn(), state }));

      expect(getComputedStyle(view.getByText('Plain Caption')).color).toBe('rgb(255, 255, 255)');
    });

    it('does not give the Second (non-primary) button the accent border', () => {
      const dialog = show();
      const state = new DialogInteraction(dialog);
      const view = render(createElement(DialogPanel, { dialog, onSubmit: vi.fn(), state }));

      expect(getComputedStyle(view.getByRole('button', { name: 'Cancel' })).borderColor).not.toBe(ACCENT_RGB);
    });
  });

  describe('positive cases', () => {
    it('keeps the correct selection/response for the real last row once the trailing-newline row is removed', () => {
      const dialog = show({ Body: 'Alpha\n{ff0000}Bravo\n', Style: DIALOG_STYLE.LIST });
      const state = new DialogInteraction(dialog);
      state.select(1); // the real last row (index 1 of exactly 2 rows), not a phantom index-2 row
      const submit = vi.fn();
      const view = render(createElement(DialogPanel, { dialog, onSubmit: submit, state }));
      const rows = rowDivs(view.container);

      expect(rows).toHaveLength(2);
      expect(rows[1]!.style.backgroundColor).toBe('rgba(255, 255, 255, 0.22)'); // highlighted
      expect(rows[0]!.style.backgroundColor).toBe('transparent');
      fireEvent.click(view.getByRole('button', { name: 'OK' }));
      expect(submit).toHaveBeenCalledExactlyOnceWith(1, 1, 'Bravo'); // colour tag stripped from the response
    });

    it('still applies an embedded {RRGGBB} tag to list-row text (colour-embedding candidate unaffected)', () => {
      const dialog = show({ Body: '{ff0000}Alpha', Style: DIALOG_STYLE.LIST });
      const state = new DialogInteraction(dialog);
      const view = render(createElement(DialogPanel, { dialog, onSubmit: vi.fn(), state }));

      expect(view.getByText('Alpha').style.color).toBe('rgb(255, 0, 0)');
    });

    it('gives the title bar an orange accent divider using the app-wide HUD accent', () => {
      const dialog = show();
      const state = new DialogInteraction(dialog);
      const view = render(createElement(DialogPanel, { dialog, onSubmit: vi.fn(), state }));
      // `getByText` matches ColoredText's inner <span>; the title-bar div (its border lives there) is its parent.
      const titleBar = view.getByText('Title').parentElement!;

      expect(getComputedStyle(titleBar).borderBottomColor).toBe(ACCENT_RGB);
    });

    it('gives the First/primary button the accent border (SA layout: left button is primary)', () => {
      const dialog = show();
      const state = new DialogInteraction(dialog);
      const view = render(createElement(DialogPanel, { dialog, onSubmit: vi.fn(), state }));

      expect(getComputedStyle(view.getByRole('button', { name: 'OK' })).borderColor).toBe(ACCENT_RGB);
    });
  });
});
