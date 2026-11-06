// @vitest-environment jsdom
import type { TextdrawEvent, TextdrawSelectEvent, TrackedTextdrawSelect } from '@samp-web/client/samp-session.js';
import type { Colour } from '@samp-web/netcode/index.js';

import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TextdrawSource } from './textdraw-layer';

import { TextdrawLayer } from './textdraw-layer';

/** 0xFFFFFFFF (white) as the session's Colour components (see netcode/bitstream.ts). */
const WHITE: Colour = { a: 0xff, b: 0xff, g: 0xff, r: 0xff };

/**
 * Pointer-lock guard tests for the 2026-10-24 slice: textdraw SELECTION still frees the cursor and
 * must keep it free even if a lock request (a pending "Click to play" or a dialog/menu gesture-close
 * re-lock) is granted while the mode is up — selection needs the cursor. A textdraw click is NOT a
 * re-lock trigger: `clickTextdraw` only sends RPC 83 and the mode stays active until the server ends
 * it, so the layer never requests a lock itself.
 */

class FakeSource implements TextdrawSource {
  selecting: null | TrackedTextdrawSelect = null;
  private selectListeners = new Set<(event: TextdrawSelectEvent) => void>();
  private textdrawListeners = new Set<(event: TextdrawEvent) => void>();

  begin(): void {
    this.selecting = { hoverColour: WHITE };
    act(() => {
      for (const cb of this.selectListeners) cb({ hoverColour: WHITE, type: 'begin' });
    });
  }
  end(): void {
    this.selecting = null;
    act(() => {
      for (const cb of this.selectListeners) cb({ type: 'end' });
    });
  }
  onTextdraw(cb: (event: TextdrawEvent) => void): () => void {
    this.textdrawListeners.add(cb);

    return () => this.textdrawListeners.delete(cb);
  }
  onTextdrawSelect(cb: (event: TextdrawSelectEvent) => void): () => void {
    this.selectListeners.add(cb);

    return () => this.selectListeners.delete(cb);
  }
  status(): { connection: 'online' } {
    return { connection: 'online' };
  }
  textdrawSelectOf(): null | TrackedTextdrawSelect {
    return this.selecting;
  }
}

function installLockModel(): {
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
    exit,
    request,
    setLocked: (value: boolean): void => {
      locked = value ? canvas : null;
      document.dispatchEvent(new Event('pointerlockchange'));
    },
  };
}

function mountLayer(source: FakeSource): void {
  render(createElement(TextdrawLayer, { source, viewport: { height: 0, width: 0 } }));
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  Reflect.deleteProperty(document, 'pointerLockElement');
  Reflect.deleteProperty(document, 'exitPointerLock');
});

describe('textdraw selection pointer-lock guard (2026-10-24 pointer-lock UX)', () => {
  it('does not touch the lock when no selection begins', () => {
    const world = installLockModel();
    const source = new FakeSource();

    mountLayer(source);

    expect(world.exit).not.toHaveBeenCalled();
    expect(world.request).not.toHaveBeenCalled();
  });

  it('keeps the cursor free when a lock is granted while selecting (no cursor theft during selection)', () => {
    const world = installLockModel();
    const source = new FakeSource();
    mountLayer(source);

    source.begin();
    expect(world.exit).toHaveBeenCalledTimes(1); // the begin-time release

    world.setLocked(true); // a pending re-lock request granted during the mode

    expect(world.exit).toHaveBeenCalledTimes(2); // the guard released it
    expect(world.request).not.toHaveBeenCalled(); // selection is never a re-lock trigger
  });

  it('stops guarding when the selection ends (the re-lock after a click-close is not fought)', () => {
    const world = installLockModel();
    const source = new FakeSource();
    mountLayer(source);

    source.begin();
    source.end();
    expect(world.exit).toHaveBeenCalledTimes(1);

    world.setLocked(true); // a lock granted after the mode ended must survive

    expect(world.exit).toHaveBeenCalledTimes(1);
  });
});
