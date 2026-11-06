// @vitest-environment jsdom
import type { ShowDialog } from '@samp-web/netcode/index.js';

import { DIALOG_STYLE, DialogInteraction } from '@opensa/game/plugins/mp/dialog-ui';
import { cleanup, fireEvent, render, type RenderResult } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DialogPanel } from './dialog-panel';

/**
 * Body of Stunt Earth's `/teles` (TABLIST_HEADERS), captured live 2026-10-23
 * (public-run-stuntearth-2026-10-23 (historical report, removed), `hookText` minus the title line and buttons).
 */
const STUNT_EARTH_TELES_BODY = [
  '{F81414}Teleports\t{00aeff}Total',
  '{F81414}» {FF8E02}Stunt Teleports\t{FFFFFF}| {00aeff}Total: 10 {FFFFFF}|',
  '{F81414}» {FF8E02}Race Teleports\t{FFFFFF}| {00aeff}Total: 17 {FFFFFF}|',
  '{F81414}» {FF8E02}Vehicle Jumps\t{FFFFFF}| {00aeff}Total: 46 {FFFFFF}|',
  '{F81414}» {FF8E02}iDDs\t{FFFFFF}| {00aeff}Total: 390 {FFFFFF}|',
  '{F81414}» {FF8E02}Deathmatch\t{FFFFFF}| {00aeff}Total: 13 {FFFFFF}|',
  '{F81414}» {FF8E02}Cities and Houses\t{FFFFFF}| {00aeff}Total: 38 {FFFFFF}|',
  '{F81414}» {FF8E02}Parkour and Skydive\t{FFFFFF}| {00aeff}Total: 19 {FFFFFF}|',
  '{F81414}» {FF8E02}Other Teleports\t{FFFFFF}| {00aeff}Total: 19 {FFFFFF}|',
  '{F81414}» {FF8E02}Interiors\t{FFFFFF}| {00aeff}Total: 152 {FFFFFF}|',
  '{F81414}» {FFFFFF}Total teleports:{00aeff} 704 ({FF8E02}757980{00aeff} objects)',
  '',
].join('\n');

function mount(
  dialog: ShowDialog,
  onSubmit = vi.fn(),
): { onSubmit: typeof onSubmit; state: DialogInteraction; view: RenderResult } {
  const state = new DialogInteraction(dialog);

  return { onSubmit, state, view: render(createElement(DialogPanel, { dialog, onSubmit, state })) };
}

function stuntEarthTeles(partial: Partial<ShowDialog> = {}): ShowDialog {
  return {
    Body: STUNT_EARTH_TELES_BODY,
    FirstButton: 'Select',
    ID: 0,
    SecondButton: 'Close',
    Style: DIALOG_STYLE.TABLIST_HEADERS,
    Title: '{FF9900}Teleports',
    ...partial,
  };
}

const spanOf = (row: HTMLTableRowElement): number => [...row.cells].reduce((total, cell) => total + cell.colSpan, 0);

afterEach(() => cleanup());

describe('DialogPanel TABLIST/TABLIST_HEADERS as a table (Stunt Earth /teles, 2026-10-23)', () => {
  describe('negative cases', () => {
    it('does not render the tab dialog as tab-character text in div rows (the ragged layout)', () => {
      const { view } = mount(stuntEarthTeles());

      const pointerDivs = [...view.container.querySelectorAll<HTMLElement>('div')].filter(
        (element) => element.style.cursor === 'pointer',
      );

      expect(pointerDivs).toHaveLength(0);
      expect(view.container.querySelectorAll('tbody tr')).toHaveLength(10);
      expect(view.container.querySelector('table')?.textContent).not.toContain('\t');
    });

    it('does not let a tab-less footer row widen the first column: it spans every column', () => {
      const { view } = mount(stuntEarthTeles());
      const footer = view.container.querySelectorAll<HTMLTableRowElement>('tbody tr')[9];

      expect(footer.cells).toHaveLength(1);
      expect(footer.cells[0].colSpan).toBe(2);
    });

    it('does not make the header row selectable or clickable', () => {
      const { state, view } = mount(stuntEarthTeles());

      fireEvent.click(view.getByText('Total'));

      expect(state.selection).toBe(0);
      expect(view.container.querySelector('thead tr')?.hasAttribute('aria-selected')).toBe(false);
      expect(view.container.querySelectorAll('thead th')).toHaveLength(2);
    });

    it('does not leave a ragged column count: header and every row cover the same number of columns', () => {
      const { view } = mount(stuntEarthTeles());
      const rows = [...view.container.querySelectorAll<HTMLTableRowElement>('tr')];

      expect(rows).toHaveLength(11);
      expect(rows.map(spanOf)).toEqual(rows.map(() => 2));
    });

    it('does not break when a row has more cells than the header (columns follow the widest row)', () => {
      const { view } = mount(stuntEarthTeles({ Body: 'A\tB\nx\ty\tz\nw' }));
      const rows = [...view.container.querySelectorAll<HTMLTableRowElement>('tr')];

      expect(rows.map(spanOf)).toEqual([3, 3, 3]);
    });

    it('does not change LIST (style 2) rendering: still one pre-formatted div row per entry, no table', () => {
      const { view } = mount(stuntEarthTeles({ Body: 'Airports\nStunts', Style: DIALOG_STYLE.LIST }));

      expect(view.container.querySelector('table')).toBeNull();
      expect(
        [...view.container.querySelectorAll<HTMLElement>('div')].filter(
          (element) => element.style.cursor === 'pointer',
        ),
      ).toHaveLength(2);
    });

    it('does not add a phantom row for the captured trailing newline (10 rows, not 11)', () => {
      const { state } = mount(stuntEarthTeles());

      expect(state.rows).toHaveLength(10);
    });
  });

  describe('positive cases', () => {
    it('renders header and rows as one table with a header cell and a data cell per tab column', () => {
      const { view } = mount(stuntEarthTeles());
      const first = view.container.querySelectorAll<HTMLTableRowElement>('tbody tr')[0];

      expect(view.container.querySelectorAll('table')).toHaveLength(1);
      expect([...view.container.querySelectorAll('thead th')].map((cell) => cell.textContent)).toEqual([
        'Teleports',
        'Total',
      ]);
      expect([...first.cells].map((cell) => cell.textContent)).toEqual(['» Stunt Teleports', '| Total: 10 |']);
    });

    it('keeps {RRGGBB} colouring per cell and the dimmed bold header look for untagged header text', () => {
      const { view } = mount(stuntEarthTeles({ Body: 'H1\tH2\n{ff0000}a\tb' }));

      expect(getComputedStyle(view.getByText('H1')).color).toBe('rgba(255, 255, 255, 0.55)');
      expect(getComputedStyle(view.container.querySelector('th')!).fontWeight).toBe('bold');
      expect(view.getByText('a').style.color).toBe('rgb(255, 0, 0)');
      expect(getComputedStyle(view.getByText('b')).color).toBe('rgb(232, 232, 232)');
    });

    it('makes the whole row the click target and highlights it (aria-selected)', () => {
      const { state, view } = mount(stuntEarthTeles());
      const rows = view.container.querySelectorAll<HTMLTableRowElement>('tbody tr');

      fireEvent.click(rows[3].cells[1]);

      expect(state.selection).toBe(3);
      expect(rows[3].getAttribute('aria-selected')).toBe('true');
      expect(rows[3].style.backgroundColor).toBe('rgba(255, 255, 255, 0.22)');
      expect(rows[0].getAttribute('aria-selected')).toBe('false');
    });

    it('submits the unchanged RPC 62 payload: selected row index and the colour-stripped first column', () => {
      const { onSubmit, view } = mount(stuntEarthTeles());

      fireEvent.click(view.getByText('iDDs'));
      fireEvent.click(view.getByRole('button', { name: 'Select' }));

      expect(onSubmit).toHaveBeenCalledExactlyOnceWith(1, 3, '» iDDs');
    });

    it('renders TABLIST (style 4, no header) as a table without a header row', () => {
      const { view } = mount(stuntEarthTeles({ Body: 'MP5\t$500\nPistol\t$100', Style: DIALOG_STYLE.TABLIST }));

      expect(view.container.querySelector('thead')).toBeNull();
      expect(view.container.querySelectorAll('tbody tr')).toHaveLength(2);
    });
  });
});
