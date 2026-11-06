// @vitest-environment jsdom
import type { MenuEvent, TrackedMenu } from '@samp-web/client/samp-session.js';

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MenuHost, type MenuSource } from './menu-host';

/**
 * Pointer-lock wiring tests for the 2026-10-24 gesture-close re-lock: the row CLICK that closes
 * the menu re-locks the canvas (the menu's only mouse gesture-close); Enter/Escape closes are
 * keyboard events and never re-lock (the 2026-10-23 fallback stays); a lock granted while the
 * menu is open is released (menus need the cursor).
 */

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
  private listeners = new Set<(event: MenuEvent) => void>();

  emit(event: MenuEvent): void {
    this.current = event.type === 'show' ? event.menu : null;
    act(() => {
      for (const cb of this.listeners) cb(event);
    });
  }
  exitMenu(menuId: number): void {
    this.exits(menuId);
  }
  menuOf(): null | TrackedMenu {
    return this.current;
  }
  onMenu(cb: (event: MenuEvent) => void): () => void {
    this.listeners.add(cb);

    return () => this.listeners.delete(cb);
  }
  selectMenuRow(row: number, menuId: number): void {
    this.rows(row, menuId);
  }
}

function installLockModel(): {
  canvas: HTMLCanvasElement;
  exit: ReturnType<typeof vi.fn>;
  request: ReturnType<typeof vi.fn>;
  setLocked: (locked: boolean) => void;
} {
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  let locked: Element | null = null;
  Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => locked });
  const exit = vi.fn(() => {
    locked = null;
  });
  Object.defineProperty(document, 'exitPointerLock', { configurable: true, value: exit });
  const request = vi.fn<() => Promise<void> | void>(() => undefined);
  Object.defineProperty(canvas, 'requestPointerLock', { configurable: true, value: request });

  return {
    canvas,
    exit,
    request,
    setLocked: (value: boolean): void => {
      locked = value ? canvas : null;
      document.dispatchEvent(new Event('pointerlockchange'));
    },
  };
}

function key(name: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: name });
  act(() => {
    window.dispatchEvent(event);
  });

  return event;
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  Reflect.deleteProperty(document, 'pointerLockElement');
  Reflect.deleteProperty(document, 'exitPointerLock');
});

describe('menu gesture-close re-lock (2026-10-24 pointer-lock UX)', () => {
  describe('negative cases', () => {
    it('does not re-lock on an Enter close (keyboard, no gesture)', () => {
      const world = installLockModel();
      world.setLocked(true);
      const source = new FakeSource();
      const view = render(createElement(MenuHost, { source, suspended: false }));
      source.emit({ menu: MENU, type: 'show' });
      world.request.mockClear();

      key('Enter');

      expect(source.rows).toHaveBeenCalledTimes(1);
      expect(view.container.querySelector('.sa-menu')).toBeNull();
      expect(world.request).not.toHaveBeenCalled();
    });

    it('does not re-lock on an Escape close (keyboard, no gesture)', () => {
      const world = installLockModel();
      world.setLocked(true);
      const source = new FakeSource();
      const view = render(createElement(MenuHost, { source, suspended: false }));
      source.emit({ menu: MENU, type: 'show' });
      world.request.mockClear();

      key('Escape');

      expect(source.exits).toHaveBeenCalledTimes(1);
      expect(view.container.querySelector('.sa-menu')).toBeNull();
      expect(world.request).not.toHaveBeenCalled();
    });

    it('does not re-lock for a disabled-row click (the menu stays open)', () => {
      const world = installLockModel();
      world.setLocked(true);
      const source = new FakeSource();
      const view = render(createElement(MenuHost, { source, suspended: false }));
      source.emit({ menu: MENU, type: 'show' });
      world.request.mockClear();

      fireEvent.click(view.getByText('Pistol'));

      expect(source.rows).not.toHaveBeenCalled();
      expect(view.container.querySelector('.sa-menu')).not.toBeNull();
      expect(world.request).not.toHaveBeenCalled();
    });

    it('does not re-lock when the menu opened with the pointer already free', () => {
      const world = installLockModel();
      world.setLocked(false);
      const source = new FakeSource();
      const view = render(createElement(MenuHost, { source, suspended: false }));
      source.emit({ menu: MENU, type: 'show' });
      world.request.mockClear();

      fireEvent.click(view.getByText('Armour'));

      expect(source.rows).toHaveBeenCalledTimes(1);
      expect(world.request).not.toHaveBeenCalled();
    });

    it('does not re-lock while the shell pause overlay (.sa-overlay) is up', () => {
      const world = installLockModel();
      world.setLocked(true);
      const overlay = document.createElement('div');
      overlay.className = 'sa-overlay';
      document.body.append(overlay);
      const source = new FakeSource();
      const view = render(createElement(MenuHost, { source, suspended: false }));
      source.emit({ menu: MENU, type: 'show' });
      world.request.mockClear();

      fireEvent.click(view.getByText('Armour'));

      expect(world.request).not.toHaveBeenCalled();
    });

    it('releases a lock granted while the menu is open (pending request)', () => {
      const world = installLockModel();
      world.setLocked(false);
      const source = new FakeSource();
      render(createElement(MenuHost, { source, suspended: false }));
      source.emit({ menu: MENU, type: 'show' });
      world.exit.mockClear();

      world.setLocked(true);

      expect(world.exit).toHaveBeenCalledTimes(1);
      expect(world.request).not.toHaveBeenCalled();
    });
  });

  describe('positive cases', () => {
    it('re-locks the canvas from the row click that closes the menu', () => {
      const world = installLockModel();
      world.setLocked(true);
      const source = new FakeSource();
      const view = render(createElement(MenuHost, { source, suspended: false }));
      source.emit({ menu: MENU, type: 'show' });
      world.exit.mockClear();

      fireEvent.click(view.getByText('Armour'));

      expect(source.rows).toHaveBeenCalledTimes(1);
      expect(view.container.querySelector('.sa-menu')).toBeNull();
      expect(world.request).toHaveBeenCalledTimes(1);
    });

    it('re-locks after a server replacement menu (the taken-cursor record survives it)', () => {
      const world = installLockModel();
      world.setLocked(true);
      const source = new FakeSource();
      const view = render(createElement(MenuHost, { source, suspended: false }));
      source.emit({ menu: MENU, type: 'show' });
      source.emit({ menu: { ...MENU, id: 9, title: 'Bank' }, type: 'show' });
      world.request.mockClear();

      fireEvent.click(view.getByText('Armour'));

      expect(source.rows).toHaveBeenCalledWith(2, 9);
      expect(world.request).toHaveBeenCalledTimes(1);
    });
  });
});
