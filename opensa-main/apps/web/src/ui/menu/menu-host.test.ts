// @vitest-environment jsdom
import type { MenuEvent, TrackedMenu } from '@samp-web/client/samp-session.js';

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MenuHost, type MenuSource, selectionAfter } from './menu-host';

const MENU: TrackedMenu = {
  enabled: true,
  headers: ['Item'],
  id: 4,
  position: { x: 100, y: 80 },
  rows: [
    { cells: ['Pistol'], enabled: false },
    { cells: ['Shotgun'], enabled: true },
    { cells: ['Armour'], enabled: true },
  ],
  title: 'Gun shop',
  widths: [120],
};

class FakeSource implements MenuSource {
  current: null | TrackedMenu = null;
  readonly exits = vi.fn();
  readonly rows = vi.fn();
  selectingClass = false;
  selectingTextdraw = false;
  private listeners = new Set<(event: MenuEvent) => void>();
  private textdrawListeners = new Set<(event: { type: 'begin' | 'end' }) => void>();

  beginTextdrawSelect(): void {
    this.selectingTextdraw = true;
    act(() => {
      for (const cb of this.textdrawListeners) cb({ type: 'begin' });
    });
  }
  emit(event: MenuEvent): void {
    this.current = event.type === 'show' ? event.menu : null;
    act(() => {
      for (const cb of this.listeners) cb(event);
    });
  }
  endTextdrawSelect(): void {
    this.selectingTextdraw = false;
    act(() => {
      for (const cb of this.textdrawListeners) cb({ type: 'end' });
    });
  }
  exitMenu(menuId: number): void {
    this.exits(menuId);
  }
  isSelectingClass(): boolean {
    return this.selectingClass;
  }

  listenerCount(): number {
    return this.listeners.size;
  }
  menuOf(): null | TrackedMenu {
    return this.current;
  }
  onMenu(cb: (event: MenuEvent) => void): () => void {
    this.listeners.add(cb);

    return () => this.listeners.delete(cb);
  }
  onTextdrawSelect(cb: (event: { type: 'begin' | 'end' }) => void): () => void {
    this.textdrawListeners.add(cb);

    return () => this.textdrawListeners.delete(cb);
  }
  selectMenuRow(row: number, menuId: number): void {
    this.rows(row, menuId);
  }
  textdrawSelectOf(): null | object {
    return this.selectingTextdraw ? { hoverColour: 0 } : null;
  }
}

function key(name: string, init: KeyboardEventInit = {}, target: Element | Window = window): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: name, ...init });
  act(() => {
    target.dispatchEvent(event);
  });

  return event;
}

function mount(source: FakeSource, suspended = false, onVisibleChange?: (visible: boolean) => void) {
  return render(createElement(MenuHost, { onVisibleChange, source, suspended }));
}

afterEach(() => cleanup());

describe('MenuHost', () => {
  describe('negative cases', () => {
    it('draws nothing and sends nothing while no menu is shown', () => {
      const source = new FakeSource();
      const view = mount(source);
      key('Enter');
      key('Escape');

      expect(view.container.querySelector('.sa-menu')).toBeNull();
      expect(source.rows).not.toHaveBeenCalled();
      expect(source.exits).not.toHaveBeenCalled();
    });

    it('draws nothing for a null source', () => {
      const view = render(createElement(MenuHost, { source: null, suspended: false }));

      expect(view.container.innerHTML).toBe('');
    });

    it('stays hidden and silent while suspended (a dialog is open), then returns', () => {
      const source = new FakeSource();
      source.current = MENU;
      const view = mount(source, true);
      const escape = key('Escape');
      key('Enter');

      expect(view.container.querySelector('.sa-menu')).toBeNull();
      expect(escape.defaultPrevented).toBe(false);
      expect(source.rows).not.toHaveBeenCalled();
      expect(source.exits).not.toHaveBeenCalled();

      view.rerender(createElement(MenuHost, { source, suspended: false }));
      expect(view.container.querySelector('.sa-menu')).not.toBeNull();
    });

    it('does not steal Escape or Enter from a focused text input', () => {
      const source = new FakeSource();
      source.current = MENU;
      mount(source);
      const input = document.createElement('input');
      document.body.append(input);
      key('Escape', {}, input);
      key('Enter', {}, input);
      input.remove();

      expect(source.rows).not.toHaveBeenCalled();
      expect(source.exits).not.toHaveBeenCalled();
    });

    it('yields to textdraw selection: hidden, silent, and Escape stays with the textdraw layer; returns when it ends', () => {
      const source = new FakeSource();
      source.current = MENU;
      source.selectingTextdraw = true;
      const view = mount(source);
      const escape = key('Escape');
      key('Enter');

      expect(view.container.querySelector('.sa-menu')).toBeNull();
      expect(escape.defaultPrevented).toBe(false);
      expect(source.exits).not.toHaveBeenCalled();
      expect(source.rows).not.toHaveBeenCalled();

      source.endTextdrawSelect();
      expect(view.container.querySelector('.sa-menu')).not.toBeNull();
      source.beginTextdrawSelect();
      expect(view.container.querySelector('.sa-menu')).toBeNull();
      key('Enter');
      expect(source.rows).not.toHaveBeenCalled();
    });

    it('yields to class selection (Enter belongs to the class panel) and returns when it ends', () => {
      vi.useFakeTimers();
      try {
        const source = new FakeSource();
        source.current = MENU;
        source.selectingClass = true;
        const view = mount(source);
        key('Enter');
        key('ArrowDown');

        expect(view.container.querySelector('.sa-menu')).toBeNull();
        expect(source.rows).not.toHaveBeenCalled();

        source.selectingClass = false;
        act(() => {
          vi.advanceTimersByTime(300);
        });
        expect(view.container.querySelector('.sa-menu')).not.toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('shows no Close button on a non-touch device', () => {
      const source = new FakeSource();
      source.current = MENU;
      const view = mount(source);

      expect(view.queryByRole('button', { name: 'Close' })).toBeNull();
    });

    it('does not reply twice for a stale panel: an Enter after the server replaced the menu answers the new menu', () => {
      const source = new FakeSource();
      source.current = MENU;
      mount(source);
      source.emit({ menu: { ...MENU, id: 9 }, type: 'show' });
      key('Enter');

      expect(source.rows).toHaveBeenCalledExactlyOnceWith(1, 9);
    });

    it('does not reply for a disabled row clicked with the mouse', () => {
      const source = new FakeSource();
      source.current = MENU;
      const view = mount(source);
      fireEvent.click(view.getByText('Pistol'));

      expect(source.rows).not.toHaveBeenCalled();
      expect(view.container.querySelector('.sa-menu')).not.toBeNull();
    });

    it('does not reply on Enter for a menu with nothing selectable, but Escape still exits', () => {
      const source = new FakeSource();
      source.current = { ...MENU, enabled: false };
      const view = mount(source);
      key('Enter');
      key('Escape');

      expect(source.rows).not.toHaveBeenCalled();
      expect(source.exits).toHaveBeenCalledTimes(1);
      expect(view.container.querySelector('.sa-menu')).toBeNull();
    });

    it('replies to Escape once: the panel closes, then the second Escape is NOT consumed (it reaches the app shell, which opens Pause)', () => {
      const source = new FakeSource();
      source.current = MENU;
      const view = mount(source);
      const first = key('Escape');
      const second = key('Escape');

      expect(source.exits).toHaveBeenCalledTimes(1);
      expect(first.defaultPrevented).toBe(true);
      expect(second.defaultPrevented).toBe(false);
      expect(view.container.querySelector('.sa-menu')).toBeNull();
    });

    it('does not fire on a held (repeating) Enter or Escape', () => {
      const source = new FakeSource();
      source.current = MENU;
      mount(source);
      key('Enter', { repeat: true });
      key('Escape', { repeat: true });

      expect(source.rows).not.toHaveBeenCalled();
      expect(source.exits).not.toHaveBeenCalled();
    });

    it('closes on a server hide and stops listening to keys; unmount unsubscribes', () => {
      const source = new FakeSource();
      source.current = MENU;
      const view = mount(source);
      source.emit({ type: 'hide' });
      key('Enter');

      expect(view.container.querySelector('.sa-menu')).toBeNull();
      expect(source.rows).not.toHaveBeenCalled();
      view.unmount();
      expect(source.listenerCount()).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('shows the menu pushed by the source and highlights its first selectable row', () => {
      const source = new FakeSource();
      const view = mount(source);
      source.emit({ menu: MENU, type: 'show' });

      expect(view.getByText('Gun shop')).toBeDefined();
      expect(view.getByText('Shotgun').getAttribute('data-selected')).toBe('true');
      expect(selectionAfter({ menu: MENU, type: 'show' })).toBe(1);
      expect(selectionAfter({ type: 'hide' })).toBe(-1);
    });

    it('picks up a menu that was already open at mount', () => {
      const source = new FakeSource();
      source.current = MENU;
      const view = mount(source);

      expect(view.getByText('Gun shop')).toBeDefined();
    });

    it('moves with the arrows (wrapping, skipping the disabled row) and Enter replies with the row', () => {
      const source = new FakeSource();
      source.current = MENU;
      const view = mount(source);
      const down = key('ArrowDown');
      expect(down.defaultPrevented).toBe(true);
      expect(view.getByText('Armour').getAttribute('data-selected')).toBe('true');
      key('ArrowDown'); // wraps past the disabled row 0 back to row 1
      expect(view.getByText('Shotgun').getAttribute('data-selected')).toBe('true');
      key('ArrowUp'); // wraps to the last row
      expect(view.getByText('Armour').getAttribute('data-selected')).toBe('true');
      key('Enter');

      expect(source.rows).toHaveBeenCalledExactlyOnceWith(2, MENU.id);
      expect(view.container.querySelector('.sa-menu')).toBeNull();
    });

    it('swallows the menu keys so the app Escape pause never sees them', () => {
      const source = new FakeSource();
      source.current = MENU;
      mount(source);
      const bubbled = vi.fn();
      window.addEventListener('keydown', bubbled);
      key('Escape');
      window.removeEventListener('keydown', bubbled);

      expect(bubbled).not.toHaveBeenCalled();
      expect(source.exits).toHaveBeenCalledExactlyOnceWith(MENU.id);
    });

    it('replies with the clicked selectable row', () => {
      const source = new FakeSource();
      source.current = MENU;
      const view = mount(source);
      fireEvent.click(view.getByText('Armour'));

      expect(source.rows).toHaveBeenCalledExactlyOnceWith(2, MENU.id);
      expect(view.container.querySelector('.sa-menu')).toBeNull();
    });

    it('shows a Close button on a touch device that exits the open menu once', () => {
      Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });
      try {
        const source = new FakeSource();
        source.current = MENU;
        const view = mount(source);
        fireEvent.click(view.getByRole('button', { name: 'Close' }));

        expect(source.exits).toHaveBeenCalledExactlyOnceWith(MENU.id);
        expect(view.container.querySelector('.sa-menu')).toBeNull();
      } finally {
        Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 0 });
      }
    });

    it('hover moves the highlight to a selectable row', () => {
      const source = new FakeSource();
      source.current = MENU;
      const view = mount(source);
      fireEvent.mouseEnter(view.getByText('Armour'));

      expect(view.getByText('Armour').getAttribute('data-selected')).toBe('true');
      expect(view.getByText('Shotgun').getAttribute('data-selected')).toBe('false');
    });

    it('releases the pointer lock when the menu appears and reports its visibility', () => {
      const source = new FakeSource();
      const exitPointerLock = vi.fn();
      document.exitPointerLock = exitPointerLock;
      const visible = vi.fn();
      mount(source, false, visible);
      expect(visible).toHaveBeenLastCalledWith(false);
      expect(exitPointerLock).not.toHaveBeenCalled();

      source.emit({ menu: MENU, type: 'show' });
      expect(exitPointerLock).toHaveBeenCalled();
      expect(visible).toHaveBeenLastCalledWith(true);

      source.emit({ type: 'hide' });
      expect(visible).toHaveBeenLastCalledWith(false);
    });

    it('shows the replacement when the server shows another menu', () => {
      const source = new FakeSource();
      source.current = MENU;
      const view = mount(source);
      source.emit({ menu: { ...MENU, id: 5, title: 'Bank' }, type: 'show' });

      expect(view.queryByText('Gun shop')).toBeNull();
      expect(view.getByText('Bank')).toBeDefined();
      expect(source.exits).not.toHaveBeenCalled();
    });
  });
});
