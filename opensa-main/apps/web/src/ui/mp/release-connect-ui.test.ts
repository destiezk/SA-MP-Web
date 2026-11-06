// @vitest-environment jsdom
import type { MpConnectOptions, MpStatus } from '@opensa/game/plugins/mp/mp-connection';

import { cleanup, fireEvent, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type MultiplayerHandle, MultiplayerPanel } from './multiplayer-panel';

const UI_DIR = resolve(__dirname, '..');
const DEBUGGER_FLAG = '__DEBUGGER_HIDE__';

function fakeMp(connection: MpStatus['connection']): MultiplayerHandle {
  const status: MpStatus = { connection, detail: '', players: 1, session: 'spawned' };

  return {
    chat: vi.fn(),
    connect: vi.fn<(options: MpConnectOptions) => Promise<void>>().mockResolvedValue(),
    disconnect: vi.fn(),
    onChat: () => () => undefined,
    status: () => ({ ...status }),
  };
}

function source(...segments: string[]): string {
  return readFileSync(resolve(UI_DIR, ...segments), 'utf8');
}

beforeEach(() => {
  const values = new Map<string, string>([['mp.nickname', 'ReleaseUser']]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  });
  HTMLElement.prototype.scrollTo = vi.fn();
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('release build connect UI (__DEBUGGER_HIDE__ = true)', () => {
  describe('negative cases', () => {
    it('does not gate the MultiplayerPanel mount on the debugger-hide flag', () => {
      const host = source('canvas-host.tsx');
      const panelLine = host.split('\n').find((line) => line.includes('<MultiplayerPanel'));
      expect(panelLine).toBeDefined();
      expect(panelLine).not.toContain(DEBUGGER_FLAG);
      // The flag may appear in the host only to disable the F2 debugger side effects (fly-cam exit / pointer-lock release).
      const flagged = host.split('\n').filter((line) => line.includes(DEBUGGER_FLAG));
      expect(flagged.every((line) => line.includes("'F2'"))).toBe(true);
    });

    it('keeps every connect-UI module free of the debugger-hide flag', () => {
      for (const file of [
        'mp/multiplayer-panel.tsx',
        'mp/connection-settings-panel.tsx',
        'mp/connection-settings.ts',
        'mp/use-mp-connect.ts',
      ]) {
        expect(source(file), file).not.toContain(DEBUGGER_FLAG);
      }
    });

    it('keeps the F2 debugger (disabled entirely in release) behind the flag', () => {
      expect(source('debug/debug-overlay.tsx')).toContain(DEBUGGER_FLAG);
      expect(source('shell/game-hint.tsx')).toContain(DEBUGGER_FLAG);
    });

    it('renders no chat input while offline, so no chat line is offered before connecting', () => {
      vi.stubGlobal('__DEBUGGER_HIDE__', true);
      const view = render(createElement(MultiplayerPanel, { mp: fakeMp('closed') }));
      expect(view.queryByPlaceholderText(/T to chat/)).toBeNull();
      expect(view.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    });

    it('keeps the advanced bridge/transport fields collapsed until Connection settings is opened', () => {
      vi.stubGlobal('__DEBUGGER_HIDE__', true);
      const view = render(createElement(MultiplayerPanel, { mp: fakeMp('closed') }));
      expect(view.queryByTestId('mp-bridge-url')).toBeNull();
      expect(view.queryByTestId('mp-transport')).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('shows server address, nickname, Connect and Connection settings', () => {
      vi.stubGlobal('__DEBUGGER_HIDE__', true);
      const view = render(createElement(MultiplayerPanel, { mp: fakeMp('closed') }));
      expect(view.getByLabelText('Server address')).toBeDefined();
      expect(view.getByLabelText('Nickname')).toBeDefined();
      expect(view.getByRole('button', { name: 'Connect' })).toBeDefined();
      expect(view.getByTestId('mp-connection-settings')).toBeDefined();
    });

    it('lets the user enter a gateway address in Connection settings and hints that https needs wss://', () => {
      vi.stubGlobal('__DEBUGGER_HIDE__', true);
      const view = render(createElement(MultiplayerPanel, { mp: fakeMp('closed') }));
      fireEvent.click(view.getByTestId('mp-connection-settings'));
      const bridge = view.getByTestId('mp-bridge-url') as HTMLInputElement;
      fireEvent.change(bridge, { target: { value: 'wss://gateway.example.net/bridge' } });
      expect(bridge.value).toBe('wss://gateway.example.net/bridge');
      expect(view.getByTestId('mp-transport')).toBeDefined();
      expect(view.getByTestId('mp-bridge-hint').textContent).toContain('wss://');
    });

    it('shows the chat input and Disconnect once online', () => {
      vi.stubGlobal('__DEBUGGER_HIDE__', true);
      const view = render(createElement(MultiplayerPanel, { mp: fakeMp('online') }));
      expect(view.getByPlaceholderText(/T to chat/)).toBeDefined();
      expect(view.getByRole('button', { name: 'Disconnect' })).toBeDefined();
    });
  });
});

describe('dev build connect UI (__DEBUGGER_HIDE__ = false) is unchanged', () => {
  describe('positive cases', () => {
    it('renders the same controls as in release', () => {
      vi.stubGlobal('__DEBUGGER_HIDE__', false);
      const view = render(createElement(MultiplayerPanel, { mp: fakeMp('closed') }));
      expect(view.getByLabelText('Server address')).toBeDefined();
      expect(view.getByLabelText('Nickname')).toBeDefined();
      expect(view.getByRole('button', { name: 'Connect' })).toBeDefined();
      expect(view.getByTestId('mp-connection-settings')).toBeDefined();
    });
  });
});
