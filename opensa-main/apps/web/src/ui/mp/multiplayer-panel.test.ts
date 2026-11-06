// @vitest-environment jsdom
import type { MpConnectOptions, MpStatus } from '@opensa/game/plugins/mp/mp-connection';
import type { ChatMessage } from '@samp-web/client/samp-session.js';

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type MultiplayerHandle, MultiplayerPanel } from './multiplayer-panel';

/** The jsdom-missing HTMLElement.scrollTo, replaced per test (a handle, so assertions avoid an unbound method read). */
let scrollToMock = vi.fn();

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
function fakeMp(): {
  chat: ReturnType<typeof vi.fn<(message: string) => void>>;
  connect: ReturnType<typeof vi.fn<(options: MpConnectOptions) => Promise<void>>>;
  disconnect: ReturnType<typeof vi.fn<() => void>>;
  emitChat: (message: ChatMessage) => void;
  mp: MultiplayerHandle;
  state: MpStatus;
} {
  const state: MpStatus = { connection: 'closed', detail: '', players: 0, session: '' };
  const connect = vi.fn<(options: MpConnectOptions) => Promise<void>>().mockResolvedValue();
  const disconnect = vi.fn(() => {
    state.connection = 'closed';
    state.detail = '';
  });

  const chat = vi.fn<(message: string) => void>();
  const chatListeners = new Set<(message: ChatMessage) => void>();

  return {
    chat,
    connect,
    disconnect,
    emitChat: (message): void => {
      act(() => chatListeners.forEach((listener) => listener(message)));
    },
    mp: {
      chat,
      connect,
      disconnect,
      onChat: (cb) => {
        chatListeners.add(cb);

        return () => chatListeners.delete(cb);
      },
      status: () => ({ ...state }),
    },
    state,
  };
}
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  const values = new Map<string, string>([['mp.nickname', 'UiTester']]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  });
  scrollToMock = vi.fn();
  HTMLElement.prototype.scrollTo = scrollToMock;
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('MultiplayerPanel connection controls', () => {
  describe('negative cases', () => {
    it('shows malformed address errors and never calls connect', async () => {
      const data = fakeMp();
      const view = render(createElement(MultiplayerPanel, { mp: data.mp }));
      fireEvent.change(view.getByLabelText('Server address'), { target: { value: 'localhost:nope' } });
      fireEvent.click(view.getByRole('button', { name: 'Connect' }));
      await flush();
      expect(view.getByRole('alert').textContent).toContain('IPv4');
      expect(data.connect).not.toHaveBeenCalled();
      await advance(60_000);
      expect(data.connect).not.toHaveBeenCalled();
    });

    it('rejects unavailable RTC and keeps validation out of auto-retry', async () => {
      vi.stubGlobal('RTCPeerConnection', undefined);
      const data = fakeMp();
      const view = render(createElement(MultiplayerPanel, { mp: data.mp }));
      fireEvent.click(view.getByTestId('mp-connection-settings'));
      fireEvent.change(view.getByTestId('mp-transport'), { target: { value: 'webrtc' } });
      fireEvent.click(view.getByRole('button', { name: 'Connect' }));
      await advance(60_000);
      expect(view.getByRole('alert').textContent).toContain('unavailable');
      expect(data.connect).not.toHaveBeenCalled();
    });

    it('catches connect rejection and does not retry an RTC/transport error', async () => {
      const data = fakeMp();
      data.connect.mockRejectedValue(new Error('RTC negotiation failed'));
      const view = render(createElement(MultiplayerPanel, { mp: data.mp }));
      fireEvent.click(view.getByRole('button', { name: 'Connect' }));
      await flush();
      expect(view.getByRole('alert').textContent).toBe('RTC negotiation failed');
      await advance(60_000);
      expect(data.connect).toHaveBeenCalledTimes(1);
    });

    it('bounds parked-name retries to three instead of resetting the counter on every attempt', async () => {
      const data = fakeMp();
      data.state.detail = 'server denied: bad name or name in use';
      const view = render(createElement(MultiplayerPanel, { mp: data.mp }));
      fireEvent.click(view.getByRole('button', { name: 'Connect' }));
      await flush();
      await advance(90_000);
      expect(data.connect).toHaveBeenCalledTimes(4);
      expect(view.getByRole('alert').textContent).toContain('after 3 retries');
    });

    it('cancels a scheduled retry when configuration changes and next attempt uses the current configuration', async () => {
      const data = fakeMp();
      data.state.detail = 'server disconnected';
      const view = render(createElement(MultiplayerPanel, { mp: data.mp }));
      fireEvent.click(view.getByRole('button', { name: 'Connect' }));
      await flush();
      await advance(300);
      fireEvent.change(view.getByLabelText('Server address'), { target: { value: '203.0.113.9:7778' } });
      await advance(10_000);
      expect(data.connect).toHaveBeenCalledTimes(1);
      fireEvent.click(view.getByRole('button', { name: 'Connect' }));
      await flush();
      expect(data.connect.mock.calls[1][0]).toMatchObject({ host: '203.0.113.9', port: 7778 });
    });

    it('lets the user cancel a queued retry explicitly', async () => {
      const data = fakeMp();
      data.state.detail = 'server disconnected';
      const view = render(createElement(MultiplayerPanel, { mp: data.mp }));
      fireEvent.click(view.getByRole('button', { name: 'Connect' }));
      await flush();
      await advance(300);
      fireEvent.click(view.getByRole('button', { name: 'Cancel retry' }));
      await advance(30_000);
      expect(data.disconnect).toHaveBeenCalledTimes(1);
      expect(data.connect).toHaveBeenCalledTimes(1);
    });

    it('allows pending cancellation, suppresses duplicate connects and ignores a cancelled completion', async () => {
      const data = fakeMp();
      let resolveConnect: (() => void) | undefined;
      data.connect.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            resolveConnect = resolve;
          }),
      );
      const view = render(createElement(MultiplayerPanel, { mp: data.mp }));
      fireEvent.click(view.getByRole('button', { name: 'Connect' }));
      await flush();
      expect(view.queryByTestId('mp-connection-settings')).toBeNull();
      fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
      expect(data.disconnect).toHaveBeenCalledTimes(1);
      await act(async () => {
        resolveConnect?.();
        await Promise.resolve();
      });
      await advance(20_000);
      expect(data.connect).toHaveBeenCalledTimes(1);
      expect(view.getByRole('button', { name: 'Connect' })).toBeDefined();
    });
  });

  describe('positive cases', () => {
    it('still retries a name refusal after RakNet briefly becomes online before PlayerInit', async () => {
      const data = fakeMp();
      const view = render(createElement(MultiplayerPanel, { mp: data.mp }));
      fireEvent.click(view.getByRole('button', { name: 'Connect' }));
      await flush();
      data.state.connection = 'online';
      data.state.session = 'connecting';
      await advance(300);
      data.state.connection = 'closed';
      data.state.detail = 'server denied: bad name or name in use';
      await advance(6_600);
      expect(data.connect).toHaveBeenCalledTimes(2);
    });

    it('starts with collapsed WS settings, persists RTC settings and forwards the configured bridge unchanged', async () => {
      vi.stubGlobal('RTCPeerConnection', class {});
      const data = fakeMp();
      const view = render(createElement(MultiplayerPanel, { mp: data.mp }));
      expect(view.queryByTestId('mp-transport')).toBeNull();
      fireEvent.click(view.getByTestId('mp-connection-settings'));
      expect((view.getByTestId('mp-transport') as HTMLSelectElement).value).toBe('websocket');
      fireEvent.change(view.getByTestId('mp-transport'), { target: { value: 'webrtc' } });
      fireEvent.change(view.getByTestId('mp-bridge-url'), { target: { value: 'ws://127.0.0.1:8765/relay?keep=1' } });
      fireEvent.click(view.getByRole('button', { name: 'Connect' }));
      await flush();
      expect(data.connect).toHaveBeenCalledExactlyOnceWith({
        bridgeUrl: 'ws://127.0.0.1:8765/relay?keep=1',
        classSelection: true,
        connectionType: 'webrtc',
        host: '127.0.0.1',
        name: 'UiTester',
        port: 7777,
        textEncoding: 'auto',
      });
      expect(window.localStorage.getItem('mp.connectionType')).toBe('webrtc');
      expect(window.localStorage.getItem('mp.bridgeUrl')).toContain('/relay?keep=1');
    });

    it('defaults the text encoding to auto, persists a forced choice and forwards it', async () => {
      const data = fakeMp();
      const view = render(createElement(MultiplayerPanel, { mp: data.mp }));
      fireEvent.click(view.getByTestId('mp-connection-settings'));
      expect((view.getByTestId('mp-text-encoding') as HTMLSelectElement).value).toBe('auto');
      fireEvent.change(view.getByTestId('mp-text-encoding'), { target: { value: 'windows-1252' } });
      fireEvent.click(view.getByRole('button', { name: 'Connect' }));
      await flush();
      expect(data.connect).toHaveBeenCalledWith(expect.objectContaining({ textEncoding: 'windows-1252' }));
      expect(window.localStorage.getItem('mp.textEncoding')).toBe('windows-1252');
    });

    it('keeps settings collapsed online and shows the active transport without adding inputs before chat', () => {
      const data = fakeMp();
      data.state.connection = 'online';
      data.state.session = 'spawned';
      const view = render(createElement(MultiplayerPanel, { mp: data.mp }));
      expect(view.queryByTestId('mp-transport')).toBeNull();
      expect(view.queryByTestId('mp-connection-settings')).toBeNull();
      expect(view.getByText(/online · WebSocket/)).toBeDefined();
      expect(view.getByPlaceholderText('T to chat — Enter to send, Esc to cancel')).toBeDefined();
    });

    it('prevents transport and bridge keyboard events from reaching game window listeners', () => {
      const data = fakeMp();
      const onKey = vi.fn();
      const view = render(createElement(MultiplayerPanel, { mp: data.mp }));
      fireEvent.click(view.getByTestId('mp-connection-settings'));
      window.addEventListener('keydown', onKey);
      window.addEventListener('keyup', onKey);
      fireEvent.keyDown(view.getByTestId('mp-transport'), { code: 'KeyW', key: 'w' });
      fireEvent.keyUp(view.getByTestId('mp-bridge-url'), { code: 'Space', key: ' ' });
      expect(onKey).not.toHaveBeenCalled();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    });
  });
});

/** Dispatches keydown on `target`; returns false when a listener called preventDefault (testing-library semantics). */
function pressKey(target: Element | Window, init: KeyboardEventInit): boolean {
  return fireEvent.keyDown(target, init);
}

/** An online panel (session already spawned) plus the pieces the chat tests poke at. */
function renderOnline(props: { paused?: boolean } = {}): ReturnType<typeof fakeMp> & {
  chatInput: HTMLInputElement;
  view: ReturnType<typeof render>;
} {
  const data = fakeMp();
  data.state.connection = 'online';
  data.state.session = 'spawned';
  const view = render(createElement(MultiplayerPanel, { mp: data.mp, ...props }));

  return { ...data, chatInput: view.getByTestId('mp-chat-panel').querySelector('input') as HTMLInputElement, view };
}

const PRESS_T: KeyboardEventInit = { code: 'KeyT', key: 't' };

function chatMessage(text: string): ChatMessage {
  return { color: 0xffffffff, text };
}

/** jsdom has no layout: give the log element a scroll geometry. */
function setLogGeometry(
  log: HTMLElement,
  geometry: { clientHeight: number; scrollHeight: number; scrollTop: number },
): void {
  Object.defineProperty(log, 'clientHeight', { configurable: true, value: geometry.clientHeight });
  Object.defineProperty(log, 'scrollHeight', { configurable: true, value: geometry.scrollHeight });
  log.scrollTop = geometry.scrollTop;
}

describe('MultiplayerPanel chat (T keybind, input lifecycle, history)', () => {
  describe('negative cases', () => {
    it('ignores T while offline: nothing is focused and the key is not consumed', () => {
      const data = fakeMp();
      const view = render(createElement(MultiplayerPanel, { mp: data.mp }));
      expect(view.queryByTestId('mp-chat-panel')).toBeNull();
      expect(pressKey(document.body, PRESS_T)).toBe(true);
      expect(document.activeElement).toBe(document.body);
    });

    it.each([
      ['Alt', { altKey: true }],
      ['Ctrl', { ctrlKey: true }],
      ['Meta', { metaKey: true }],
    ])('ignores T with the %s modifier', (_name, modifier) => {
      const { chatInput } = renderOnline();
      expect(pressKey(document.body, { ...PRESS_T, ...modifier })).toBe(true);
      expect(document.activeElement).not.toBe(chatInput);
    });

    it('ignores other keys', () => {
      const { chatInput } = renderOnline();
      expect(pressKey(document.body, { code: 'KeyY', key: 'y' })).toBe(true);
      expect(document.activeElement).not.toBe(chatInput);
    });

    it.each(['input', 'textarea', 'select', 'button'])('ignores T typed into / pressed on a <%s>', (tag) => {
      const { chatInput } = renderOnline();
      const other = document.body.appendChild(document.createElement(tag));
      other.focus();
      expect(pressKey(other, PRESS_T)).toBe(true);
      expect(document.activeElement).toBe(other);
      expect(document.activeElement).not.toBe(chatInput);
    });

    it('ignores T inside a contenteditable element', () => {
      const { chatInput } = renderOnline();
      const editable = document.body.appendChild(document.createElement('div'));
      // jsdom does not implement isContentEditable; mirror what browsers report for contenteditable="true".
      Object.defineProperty(editable, 'isContentEditable', { value: true });
      expect(pressKey(editable, PRESS_T)).toBe(true);
      expect(document.activeElement).not.toBe(chatInput);
    });

    it('ignores T while the host reports paused, even if a shell overlay is absent', () => {
      const { chatInput } = renderOnline({ paused: true });
      expect(pressKey(document.body, PRESS_T)).toBe(true);
      expect(document.activeElement).not.toBe(chatInput);
    });

    it('ignores T behind a shell overlay (pause menu) when the host passes no paused prop', () => {
      const { chatInput } = renderOnline();
      document.body.appendChild(document.createElement('div')).className = 'sa-overlay';
      expect(pressKey(document.body, PRESS_T)).toBe(true);
      expect(document.activeElement).not.toBe(chatInput);
    });

    it('stops handling T once the panel goes offline', async () => {
      const data = renderOnline();
      data.state.connection = 'closed';
      await advance(300);
      expect(data.view.queryByTestId('mp-chat-panel')).toBeNull();
      expect(pressKey(document.body, PRESS_T)).toBe(true);
      expect(document.activeElement).toBe(document.body);
    });

    it('stops handling T after unmount', () => {
      const { chatInput, view } = renderOnline();
      view.unmount();
      expect(pressKey(document.body, PRESS_T)).toBe(true);
      expect(document.activeElement).not.toBe(chatInput);
    });

    it('does not send on Escape: the draft is cleared and the input is closed', () => {
      const { chat, chatInput } = renderOnline();
      chatInput.focus();
      fireEvent.change(chatInput, { target: { value: 'half a thought' } });
      fireEvent.keyUp(chatInput, { key: 'Escape' });
      expect(chat).not.toHaveBeenCalled();
      expect(chatInput.value).toBe('');
      expect(document.activeElement).not.toBe(chatInput);
    });

    it('does not send a blank draft on Enter, but still closes the input', () => {
      const { chat, chatInput } = renderOnline();
      chatInput.focus();
      fireEvent.change(chatInput, { target: { value: '   ' } });
      fireEvent.keyUp(chatInput, { key: 'Enter' });
      expect(chat).not.toHaveBeenCalled();
      expect(document.activeElement).not.toBe(chatInput);
    });

    it('does not send on Enter keydown (only the keyup sends, once)', () => {
      const { chat, chatInput } = renderOnline();
      chatInput.focus();
      fireEvent.change(chatInput, { target: { value: 'hi' } });
      fireEvent.keyDown(chatInput, { key: 'Enter' });
      expect(chat).not.toHaveBeenCalled();
    });

    it('keeps game keys typed in the chat input away from window listeners', () => {
      const { chatInput } = renderOnline();
      const onKey = vi.fn();
      window.addEventListener('keydown', onKey);
      fireEvent.keyDown(chatInput, { code: 'KeyW', key: 'w' });
      window.removeEventListener('keydown', onKey);
      expect(onKey).not.toHaveBeenCalled();
    });

    it('does not snap the log to the bottom for a new line while the user has scrolled up', () => {
      const data = renderOnline();
      const log = data.view.getByRole('log');
      setLogGeometry(log, { clientHeight: 180, scrollHeight: 1000, scrollTop: 100 });
      fireEvent.scroll(log);
      scrollToMock.mockClear();
      data.emitChat(chatMessage('new line'));
      expect(scrollToMock).not.toHaveBeenCalled();
    });

    it('starts the next session without the typing chrome even if the input vanished while focused', async () => {
      const data = renderOnline();
      act(() => data.chatInput.focus());
      expect(data.view.getByTestId('mp-chat-panel').style.backgroundColor).not.toBe('');
      data.state.connection = 'closed';
      await advance(300);
      data.state.connection = 'online';
      await advance(300);
      expect(data.view.getByTestId('mp-chat-panel').style.backgroundColor).toBe('');
    });
  });

  describe('positive cases', () => {
    it('focuses the chat input on T when online and consumes the key', () => {
      const { chatInput } = renderOnline();
      expect(pressKey(document.body, PRESS_T)).toBe(false);
      expect(document.activeElement).toBe(chatInput);
    });

    it('also opens chat on Shift+T', () => {
      const { chatInput } = renderOnline();
      expect(pressKey(document.body, { ...PRESS_T, shiftKey: true })).toBe(false);
      expect(document.activeElement).toBe(chatInput);
    });

    it('lets an explicit paused={false} win over a lingering shell overlay element', () => {
      const { chatInput } = renderOnline({ paused: false });
      document.body.appendChild(document.createElement('div')).className = 'sa-overlay';
      expect(pressKey(document.body, PRESS_T)).toBe(false);
      expect(document.activeElement).toBe(chatInput);
    });

    it('resumes handling T when paused turns false again', () => {
      const data = renderOnline({ paused: true });
      data.view.rerender(createElement(MultiplayerPanel, { mp: data.mp, paused: false }));
      expect(pressKey(document.body, PRESS_T)).toBe(false);
      expect(document.activeElement).toBe(data.chatInput);
    });

    it('toggles the dark typing chrome with input focus', () => {
      const { chatInput, view } = renderOnline();
      const box = view.getByTestId('mp-chat-panel');
      expect(box.style.backgroundColor).toBe('');
      act(() => chatInput.focus());
      expect(box.style.backgroundColor).not.toBe('');
      act(() => chatInput.blur());
      expect(box.style.backgroundColor).toBe('');
    });

    it('sends the trimmed draft on Enter, clears it and closes the input', () => {
      const { chat, chatInput } = renderOnline();
      chatInput.focus();
      fireEvent.change(chatInput, { target: { value: '  hello world  ' } });
      fireEvent.keyUp(chatInput, { key: 'Enter' });
      expect(chat).toHaveBeenCalledExactlyOnceWith('hello world');
      expect(chatInput.value).toBe('');
      expect(document.activeElement).not.toBe(chatInput);
    });

    it('follows new lines while at the bottom', () => {
      const data = renderOnline();
      const log = data.view.getByRole('log');
      setLogGeometry(log, { clientHeight: 180, scrollHeight: 1000, scrollTop: 820 });
      fireEvent.scroll(log);
      scrollToMock.mockClear();
      data.emitChat(chatMessage('follow me'));
      expect(scrollToMock).toHaveBeenCalledWith({ top: 1000 });
    });

    it('jumps back to the newest line when the user sends a message after scrolling up', () => {
      const data = renderOnline();
      const log = data.view.getByRole('log');
      setLogGeometry(log, { clientHeight: 180, scrollHeight: 1000, scrollTop: 100 });
      fireEvent.scroll(log);
      data.chatInput.focus();
      fireEvent.change(data.chatInput, { target: { value: 'back' } });
      scrollToMock.mockClear();
      fireEvent.keyUp(data.chatInput, { key: 'Enter' });
      expect(scrollToMock).toHaveBeenCalledWith({ top: 1000 });
    });

    it('scrolls the history with PageUp/PageDown from the chat input without leaking the keys', () => {
      const data = renderOnline();
      const log = data.view.getByRole('log');
      setLogGeometry(log, { clientHeight: 200, scrollHeight: 1000, scrollTop: 500 });
      data.chatInput.focus();
      const onKey = vi.fn();
      window.addEventListener('keydown', onKey);
      expect(fireEvent.keyDown(data.chatInput, { key: 'PageUp' })).toBe(false);
      expect(scrollToMock).toHaveBeenLastCalledWith({ top: 320 });
      expect(fireEvent.keyDown(data.chatInput, { key: 'PageDown' })).toBe(false);
      expect(scrollToMock).toHaveBeenLastCalledWith({ top: 680 });
      window.removeEventListener('keydown', onKey);
      expect(onKey).not.toHaveBeenCalled();
    });

    it('exposes the log as a live log region and advertises T in the input placeholder', () => {
      const { chatInput, view } = renderOnline();
      expect(view.getByRole('log').textContent).toContain('Chat is quiet');
      expect(chatInput.placeholder).toContain('T to chat');
    });

    it('keeps the chat rows on the native client’s D3DX face (OS Arial), never a fonts.txd atlas bitmap', () => {
      const { emitChat, view } = renderOnline();
      emitChat(chatMessage('hello'));
      const log = view.getByRole('log');
      // SA-MP.dll draws the chat (and dialogs/labels/nametags) through D3DXCreateFont with the
      // sa-mp.cfg `fontface` default (Arial) — an OS face, not the fonts.txd atlas — so the
      // faithful rendering is the matching web Arial stack, and no atlas <img> ever rides a row
      // (the atlas switch is for the HUD lines/textdraws/GameText only).
      expect(getComputedStyle(log).fontFamily).toBe('Arial, "Helvetica Neue", Helvetica, sans-serif');
      expect(log.querySelectorAll('img')).toHaveLength(0);
      expect(log.textContent).toContain('hello');
    });

    it('releases keyboard focus from the Connect/Disconnect button once online', async () => {
      const data = fakeMp();
      const view = render(createElement(MultiplayerPanel, { mp: data.mp }));
      const button = view.getByRole('button', { name: 'Connect' });
      button.focus();
      expect(document.activeElement).toBe(button);
      data.state.connection = 'online';
      data.state.session = 'spawned';
      await advance(300);
      expect(document.activeElement).not.toBe(view.getByRole('button', { name: 'Disconnect' }));
    });

    it('lays the chat out after the connect box in one column, with no hard-coded top/position', () => {
      const { view } = renderOnline();
      const column = view.getByTestId('mp-connection-panel').parentElement as HTMLElement;
      expect(column.className).toBe('sa-mp-column');
      expect(Array.from(column.children).map((child) => child.getAttribute('data-testid'))).toEqual([
        'mp-connection-panel',
        'mp-chat-panel',
      ]);
      for (const testId of ['mp-connection-panel', 'mp-chat-panel']) {
        const box = view.getByTestId(testId);
        expect(box.style.position).toBe('');
        expect(box.style.top).toBe('');
      }
    });
  });
});
