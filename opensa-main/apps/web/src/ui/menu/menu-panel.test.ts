// @vitest-environment jsdom
import type { TrackedMenu } from '@samp-web/client/samp-session.js';

import { cleanup, fireEvent, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MenuPanel } from './menu-panel';

function draw(
  data: TrackedMenu,
  selection = 0,
): { onHover: ReturnType<typeof vi.fn>; onSelect: ReturnType<typeof vi.fn>; view: ReturnType<typeof render> } {
  const onHover = vi.fn();
  const onSelect = vi.fn();
  const view = render(createElement(MenuPanel, { menu: data, onHover, onSelect, selection }));

  return { onHover, onSelect, view };
}

function menu(over: Partial<TrackedMenu> = {}): TrackedMenu {
  return {
    enabled: true,
    headers: ['Item'],
    id: 1,
    position: { x: 120, y: 90 },
    rows: [
      { cells: ['Pistol'], enabled: true },
      { cells: ['Shotgun'], enabled: false },
      { cells: ['Armour'], enabled: true },
    ],
    title: 'Gun shop',
    widths: [150],
    ...over,
  };
}

afterEach(() => cleanup());

describe('MenuPanel', () => {
  describe('negative cases', () => {
    it('reports no click or hover for a disabled row', () => {
      const { onHover, onSelect, view } = draw(menu());
      fireEvent.mouseEnter(view.getByText('Shotgun'));
      fireEvent.click(view.getByText('Shotgun'));

      expect(onHover).not.toHaveBeenCalled();
      expect(onSelect).not.toHaveBeenCalled();
      expect(view.getByText('Shotgun').getAttribute('data-disabled')).toBe('true');
      expect(view.getByText('Shotgun').closest('[role="menuitem"]')!.getAttribute('aria-disabled')).toBe('true');
    });

    it('greys and ignores every row of a disabled menu, even the highlighted one', () => {
      const { onSelect, view } = draw(menu({ enabled: false }), 0);
      fireEvent.click(view.getByText('Pistol'));

      expect(onSelect).not.toHaveBeenCalled();
      expect(view.getByText('Pistol').getAttribute('data-disabled')).toBe('true');
      expect(view.getByText('Pistol').getAttribute('data-selected')).toBe('false');
    });

    it('draws no Close button unless onClose is given', () => {
      const { view } = draw(menu());

      expect(view.queryByRole('button', { name: 'Close' })).toBeNull();
    });

    it('gives no row aria-current and no active descendant when nothing is highlighted', () => {
      const { view } = draw(menu(), -1);

      expect(view.container.querySelectorAll('[aria-current]')).toHaveLength(0);
      expect(view.getByRole('menu').getAttribute('aria-activedescendant')).toBeNull();
    });

    it('draws no header strip when every header is empty', () => {
      const { view } = draw(menu({ headers: [''] }));

      expect(view.container.querySelectorAll('.sa-menu-header')).toHaveLength(0);
    });

    it('does not mark a row as selected when the selection is none', () => {
      const { view } = draw(menu(), -1);

      expect(view.container.querySelectorAll('[data-selected="true"]')).toHaveLength(0);
    });
  });

  describe('positive cases', () => {
    it('draws the title, header and rows', () => {
      const { view } = draw(menu());

      expect(view.getByText('Gun shop').className).toBe('sa-menu-title');
      expect(view.getByText('Item').className).toBe('sa-menu-header');
      expect(view.getAllByRole('menuitem').map((row) => row.textContent)).toEqual(['Pistol', 'Shotgun', 'Armour']);
    });

    it('places the panel from the CreateMenu position and first column width', () => {
      const { view } = draw(menu());
      const panel = view.container.querySelector<HTMLElement>('.sa-menu')!;

      expect(panel.style.getPropertyValue('--menu-x')).toBe('120');
      expect(panel.style.getPropertyValue('--menu-y')).toBe('90');
      expect(panel.style.getPropertyValue('--menu-col-1')).toBe('150');
    });

    it('exposes one menuitem per ROW (not per cell) and names the highlighted row as the active descendant', () => {
      const { view } = draw(
        menu({
          headers: ['Item', 'Price'],
          rows: [
            { cells: ['Pistol', '$100'], enabled: true },
            { cells: ['Uzi', '$300'], enabled: true },
          ],
          widths: [150, 60],
        }),
        1,
      );
      const items = view.getAllByRole('menuitem');

      expect(items).toHaveLength(2);
      expect(items[1].getAttribute('aria-current')).toBe('true');
      expect(view.getByRole('menu').getAttribute('aria-activedescendant')).toBe(items[1].id);
    });

    it('draws a Close button that reports onClose', () => {
      const onClose = vi.fn();
      const view = render(
        createElement(MenuPanel, { menu: menu(), onClose, onHover: vi.fn(), onSelect: vi.fn(), selection: 0 }),
      );
      fireEvent.click(view.getByRole('button', { name: 'Close' }));

      expect(onClose).toHaveBeenCalledOnce();
    });

    it('lays out two columns with their headers and widths', () => {
      const { view } = draw(
        menu({
          headers: ['Item', 'Price'],
          rows: [{ cells: ['Pistol', '$100'], enabled: true }],
          widths: [150, 60],
        }),
      );
      const panel = view.container.querySelector<HTMLElement>('.sa-menu')!;

      expect(view.container.querySelector('.sa-menu-grid')!.getAttribute('data-columns')).toBe('2');
      expect(panel.style.getPropertyValue('--menu-col-2')).toBe('60');
      expect(view.getByText('Price').className).toBe('sa-menu-header');
      expect(view.getByText('$100').className).toBe('sa-menu-cell');
    });

    it('highlights the selected row and reports hover and click on selectable rows', () => {
      const { onHover, onSelect, view } = draw(menu(), 2);
      expect(view.getByText('Armour').getAttribute('data-selected')).toBe('true');
      expect(view.getByText('Pistol').getAttribute('data-selected')).toBe('false');

      fireEvent.mouseEnter(view.getByText('Pistol'));
      fireEvent.click(view.getByText('Armour'));

      expect(onHover).toHaveBeenCalledWith(0);
      expect(onSelect).toHaveBeenCalledWith(2);
    });
  });
});
