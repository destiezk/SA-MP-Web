import type { ChatMessage } from '@samp-web/client/samp-session.js';

import { type CSSProperties, type KeyboardEvent, type ReactElement, useEffect, useRef, useState } from 'react';

import { ColoredText } from '../colored-text';
import {
  type ConnectionSettings,
  DEFAULT_MP_ADDRESS,
  readConnectionSettings,
  saveConnectionSettings,
} from './connection-settings';
import { ConnectionSettingsPanel } from './connection-settings-panel';
import { type ConnectionHandle, useMpConnect } from './use-mp-connect';
import './multiplayer-panel.css';

/** Kept chat lines (older scroll out). */
const MAX_MESSAGES = 100;

/** Within this many px of the bottom the log counts as "following" new lines. */
const FOLLOW_SLACK_PX = 24;

/** PageUp/PageDown scroll the log by this fraction of its visible height. */
const PAGE_SCROLL_FRACTION = 0.9;

/** Keyboard targets where 'T' must keep its normal meaning (typing / activating a control). */
const T_IGNORED_TAGS = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA']);

/** The shell's full-screen overlays (pause menu, disclaimer, error) share this class; see isShellOverlayOpen. */
const SHELL_OVERLAY_SELECTOR = '.sa-overlay';

/**
 * Fallback "game is paused" signal for hosts that do not pass `paused`: the shell mounts its pause
 * menu inside a `.sa-overlay` only while paused. pointerLockElement is NOT usable here: it is also
 * null before the first click-to-play and while the textdraw cursor is free, when T must still work.
 */
function isShellOverlayOpen(): boolean {
  return document.querySelector(SHELL_OVERLAY_SELECTOR) !== null;
}

// Theme matches the F2 debugger: dark panel, white monospace, orange accent.
const ACCENT = '#fd8709';
const BG = 'rgba(8, 8, 8, 0.9)';
const BORDER = 'rgba(255, 255, 255, 0.16)';
// Judgement call (no pixel/hex reference for this): a filled danger red for the
// "Disconnect" state, so the primary action is unmistakable either way — connect
// (filled accent) vs. disconnect (filled red) — rather than both reading alike.
const DANGER = '#c43f2e';

const inputStyle: CSSProperties = {
  background: 'rgba(255, 255, 255, 0.06)',
  border: `1px solid ${BORDER}`,
  borderRadius: 3,
  color: '#fff',
  flex: 1,
  fontFamily: '"Courier New", monospace',
  fontSize: 12,
  letterSpacing: 1,
  minWidth: 0,
  outline: 'none',
  padding: '6px 8px',
};

/** Visible caption above an address/nickname field (classic SA-MP dialogs label every field; exact type size/color are a judgement call, not pixel-evidenced). */
const fieldLabelStyle: CSSProperties = {
  color: 'rgba(255, 255, 255, 0.55)',
  display: 'block',
  fontFamily: '"Courier New", monospace',
  fontSize: 10,
  letterSpacing: 1,
  marginBottom: 2,
  textTransform: 'uppercase',
};

/** Column wrapper so a field's label sits above its input inside a flex row. */
const fieldStyle: CSSProperties = {
  display: 'flex',
  flex: 1,
  flexDirection: 'column',
  minWidth: 0,
};

const buttonStyle: CSSProperties = {
  background: 'transparent',
  border: `1px solid ${ACCENT}`,
  borderRadius: 3,
  color: ACCENT,
  cursor: 'pointer',
  fontFamily: '"Courier New", monospace',
  fontSize: 12,
  letterSpacing: 1,
  marginLeft: 6,
  padding: '6px 10px',
};

/** Primary "Connect" action: filled instead of outlined so it reads as the dialog's main button. */
const connectButtonStyle: CSSProperties = {
  ...buttonStyle,
  background: ACCENT,
  color: '#1a1200',
  fontWeight: 700,
  padding: '6px 14px',
};

/** Primary "Disconnect" action: filled danger red, same weight as Connect so neither looks secondary. */
const disconnectButtonStyle: CSSProperties = {
  ...connectButtonStyle,
  background: DANGER,
  border: `1px solid ${DANGER}`,
  color: '#fff',
};

// Position/stacking come from the .sa-mp-column wrapper (css): the connect box and the chat are
// laid out as one column so the chat always sits below the box, whatever height the box has.
const connectBoxStyle: CSSProperties = {
  background: BG,
  border: `1px solid ${BORDER}`,
  borderRadius: 4,
  padding: 10,
};

const titleStyle: CSSProperties = {
  color: ACCENT,
  fontFamily: '"Courier New", monospace',
  fontSize: 11,
  letterSpacing: 2,
  marginBottom: 8,
};

const rowStyle: CSSProperties = {
  // flex-end (not center): the field column below carries a label above its input, and the
  // Connect/Disconnect button in the nickname row should sit flush with the input's baseline.
  alignItems: 'flex-end',
  display: 'flex',
  marginBottom: 6,
};

const statusStyle: CSSProperties = {
  color: '#989998',
  fontFamily: '"Courier New", monospace',
  fontSize: 11,
  letterSpacing: 1,
};

// Width only — the wrapper has no background/border while idle, so messages float over the
// game with just a text shadow (see lineStyle); the input keeps its own faint border/background
// so there is always a visible place to type. The dark panel (chatBoxActiveChrome) is layered
// on the whole box only while the chat input is focused. Whether the original SA-MP client
// draws any backdrop behind the log is not established by anything in this repo: the idle/active
// split is a judgement call, as is using input focus (not a fade timer) as its trigger.
const chatBoxStyle: CSSProperties = {
  width: 'min(380px, calc(100vw - 24px))',
};

const chatBoxActiveChrome: CSSProperties = {
  background: BG,
  border: `1px solid ${BORDER}`,
  borderRadius: 4,
};

// The chat face is the NATIVE client's chat face, not the atlas fonts: SA-MP.dll renders the chat
// (and dialogs, labels, nametags) through D3DXCreateFont with the OS Arial default (configurable via
// sa-mp.cfg `fontface`), so no fonts.txd counterpart exists — the same face as a web Arial stack is
// the faithful choice, replacing the debugger-theme monospace. The 13 px size is a judgement (the
// D3DX default height is not decoded); colours/opacity/shadow are untouched.
const CHAT_FONT_STACK = 'Arial, "Helvetica Neue", Helvetica, sans-serif';

const logStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  fontFamily: CHAT_FONT_STACK,
  fontSize: 13,
  lineHeight: 1.45,
  overflowY: 'auto',
  padding: '8px 10px',
};

// Judgement call: a stronger two-layer shadow than before, since the log no longer
// has a background panel behind it in the idle state and needs to stay readable
// over bright/busy game scenery on its own.
const lineStyle: CSSProperties = {
  overflowWrap: 'anywhere',
  textShadow: '0 1px 2px rgba(0,0,0,0.95), 0 0 4px rgba(0,0,0,0.7)',
  whiteSpace: 'pre-wrap',
};

/** The multiplayer surface the panel drives (MpConnection satisfies it). */
export interface MultiplayerHandle extends ConnectionHandle {
  chat(message: string): void;
  onChat(cb: (message: ChatMessage) => void): () => void;
}

/** One kept chat line: the wire message plus a stable render key (the log slices old lines out). */
interface ChatLine {
  id: number;
  message: ChatMessage;
}

/**
 * Multiplayer overlay (shown in dev and deploy builds; the F2 debugger is disabled in deploy): a connect
 * box (address + nickname + status) top-left, and the GTA-style chat log with
 * an input underneath it once online, leaving the lower-left radar clear. All keyboard events in the inputs are
 * stopped from reaching the game's window-level keyboard source. The chat log has no
 * background panel until the input is focused (idle messages float over the game), and
 * pressing 'T' (online, not paused) focuses the chat input directly — without touching
 * pointer lock — instead of needing Escape + a click to reach it. Enter sends and closes
 * the input; Escape cancels it; PageUp/PageDown scroll the history.
 *
 * `paused`: pass the host's pause state so 'T' cannot steal focus behind the pause menu. When
 * omitted, a shell overlay in the DOM is used as the signal (see isShellOverlayOpen).
 */
export function MultiplayerPanel({ mp, paused }: { mp: MultiplayerHandle; paused?: boolean }): ReactElement {
  const [messages, setMessages] = useState<ChatLine[]>([]);
  const [settings, setSettings] = useState(initialSettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { cancelRetries, connect, disconnect, error, pending, retrying, status } = useMpConnect(mp, settings);
  const connectBoxRef = useRef<HTMLDivElement>(null);
  const nextLineIdRef = useRef(0);
  function updateSettings(next: ConnectionSettings): void {
    cancelRetries();
    setSettings(next);
    try {
      saveConnectionSettings(window.localStorage, next);
    } catch {
      /* Storage may be disabled. */
    }
  }

  function appendLine(message: ChatMessage): void {
    const id = nextLineIdRef.current++;
    setMessages((current) => [...current.slice(-(MAX_MESSAGES - 1)), { id, message }]);
  }

  useEffect(() => {
    const offChat = mp.onChat((message) => {
      appendLine(message);
    });

    return (): void => {
      offChat();
    };
  }, [mp]);

  const online = status.connection === 'online';

  // Clicking Connect leaves keyboard focus on that button, which becomes "Disconnect". Release it
  // when we go online so 'T' (which ignores buttons) works at once and Enter/Space during play
  // cannot activate Disconnect.
  useEffect(() => {
    const active = document.activeElement;
    if (online && active instanceof HTMLElement && connectBoxRef.current?.contains(active)) {
      active.blur();
    }
  }, [online]);

  const connecting = pending || status.connection === 'connecting';
  const statusLine =
    status.connection === 'online'
      ? `${status.session || 'connecting'} · ${status.players} online · ${settings.connectionType === 'webrtc' ? 'WebRTC' : 'WebSocket'}${status.detail === '' ? '' : ` · ${status.detail}`}`
      : `${status.connection}${status.detail === '' ? '' : ` · ${status.detail}`}`;

  return (
    <div className="sa-mp-column">
      <div
        className="sa-mp-connect"
        data-testid="mp-connection-panel"
        onKeyDown={swallowKeys}
        onKeyUp={swallowKeys}
        ref={connectBoxRef}
        style={connectBoxStyle}
      >
        <div style={titleStyle}>MULTIPLAYER</div>
        <div style={rowStyle}>
          <div style={fieldStyle}>
            <label htmlFor="sa-mp-address" style={fieldLabelStyle}>
              Server address
            </label>
            <input
              disabled={online || connecting}
              id="sa-mp-address"
              onChange={(event) => updateSettings({ ...settings, address: event.target.value })}
              onKeyDown={swallowKeys}
              onKeyUp={swallowKeys}
              placeholder={DEFAULT_MP_ADDRESS}
              style={inputStyle}
              value={settings.address}
            />
          </div>
        </div>
        <div style={rowStyle}>
          <div style={fieldStyle}>
            <label htmlFor="sa-mp-nickname" style={fieldLabelStyle}>
              Nickname
            </label>
            <input
              disabled={online || connecting}
              id="sa-mp-nickname"
              onChange={(event) => updateSettings({ ...settings, nickname: event.target.value })}
              onKeyDown={swallowKeys}
              onKeyUp={swallowKeys}
              placeholder="nickname"
              style={inputStyle}
              value={settings.nickname}
            />
          </div>
          <button
            onClick={() => (online || connecting || retrying ? disconnect() : connect())}
            style={online ? disconnectButtonStyle : connecting || retrying ? buttonStyle : connectButtonStyle}
            type="button"
          >
            {online ? 'Disconnect' : connecting ? 'Cancel' : retrying ? 'Cancel retry' : 'Connect'}
          </button>
        </div>
        <div style={statusStyle}>{statusLine}</div>
        {!online && !connecting && (
          <button
            aria-expanded={settingsOpen}
            className="sa-mp-settings-toggle"
            data-testid="mp-connection-settings"
            onClick={() => setSettingsOpen((open) => !open)}
            type="button"
          >
            Connection settings {settingsOpen ? '▴' : '▾'}
          </button>
        )}
        {!online && !connecting && settingsOpen && (
          <ConnectionSettingsPanel settings={settings} update={updateSettings} />
        )}
        {error !== '' && (
          <div className="sa-mp-error" data-testid="mp-connection-error" role="alert">
            {error}
          </div>
        )}
      </div>
      {online ? <ChatBox messages={messages} mp={mp} paused={paused} /> : null}
    </div>
  );
}

/**
 * The chat log + input, mounted only while online — so every piece of its state (draft, typing
 * chrome, scroll-follow) starts fresh on each connect, and nothing is left stale when the panel
 * goes offline while the input still had focus (an unmount fires no blur).
 */
function ChatBox({
  messages,
  mp,
  paused,
}: {
  messages: ChatLine[];
  mp: MultiplayerHandle;
  paused?: boolean;
}): ReactElement {
  const [draft, setDraft] = useState('');
  // Idle→active chat chrome (see chatBoxActiveChrome).
  const [chatFocused, setChatFocused] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<HTMLInputElement>(null);
  // False once the user scrolled up to read history: new lines then no longer snap the log down.
  const followLogRef = useRef(true);

  useEffect(() => {
    if (followLogRef.current) {
      logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
    }
  }, [messages]);

  function onLogScroll(): void {
    const log = logRef.current;
    if (log) {
      followLogRef.current = log.scrollHeight - log.scrollTop - log.clientHeight <= FOLLOW_SLACK_PX;
    }
  }

  function scrollLogPage(direction: -1 | 1): void {
    const log = logRef.current;
    if (log) {
      log.scrollTo({ top: log.scrollTop + direction * log.clientHeight * PAGE_SCROLL_FRACTION });
    }
  }

  /** Enter: send a non-empty draft, then close the input (native SA-MP closes it either way). */
  function submit(): void {
    send();
    chatInputRef.current?.blur();
  }

  function send(): void {
    const text = draft.trim();
    if (text === '') {
      return;
    }
    // Sending is an explicit "I am talking": jump back to the live end of the log.
    followLogRef.current = true;
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
    mp.chat(text);
    // No local echo (vanilla): open.mp broadcasts our own PlayerChatMessage back to us (the
    // session names our id), and a gamemode that returns 0 in OnPlayerText suppresses the
    // line for everyone — including the sender. Commands (`/…`) never echo.
    setDraft('');
  }

  // 'T' opens chat the way native GTA/SA-MP clients do: it only focuses the
  // existing chat input (no requestPointerLock/exitPointerLock call here).
  // Not browser-verified: whether focusing an <input> while the canvas holds
  // pointer lock makes the browser release the lock on its own (and whether mouse
  // look keeps turning the camera while typing) is unproven and needs a browser run.
  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent): void {
      if (event.code !== 'KeyT' || event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }
      // Behind the pause menu T must not move focus: Escape would then hit the swallowing chat input
      // and the game would need a second Escape to resume.
      if (paused ?? isShellOverlayOpen()) {
        return;
      }
      const target = event.target;
      // Already typing (chat, nickname, address, settings) or on a control that owns the key — let 'T' act normally.
      if (target instanceof HTMLElement && (T_IGNORED_TAGS.has(target.tagName) || target.isContentEditable)) {
        return;
      }
      event.preventDefault();
      chatInputRef.current?.focus();
    }
    window.addEventListener('keydown', onKeyDown);

    return (): void => window.removeEventListener('keydown', onKeyDown);
  }, [paused]);

  return (
    <div
      className="sa-mp-chat"
      data-testid="mp-chat-panel"
      style={{ ...chatBoxStyle, ...(chatFocused ? chatBoxActiveChrome : {}) }}
    >
      <div aria-label="Chat" className="sa-mp-chat-log" onScroll={onLogScroll} ref={logRef} role="log" style={logStyle}>
        {messages.map(({ id, message }) => (
          <div key={id} style={{ ...lineStyle, color: cssColor(message.color) }}>
            <ColoredText text={message.text} />
          </div>
        ))}
        {messages.length === 0 ? <div style={lineStyle}>Chat is quiet. Say something.</div> : null}
      </div>
      <input
        onBlur={() => setChatFocused(false)}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={() => setChatFocused(true)}
        onKeyDown={(event) => {
          swallowKeys(event);
          if (event.key === 'PageUp' || event.key === 'PageDown') {
            event.preventDefault();
            scrollLogPage(event.key === 'PageUp' ? -1 : 1);
          }
        }}
        onKeyUp={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter') {
            submit();
          } else if (event.key === 'Escape') {
            // Cancel without sending, like native SA-MP — the Escape key is already
            // kept from reaching the game's pause handler by swallowKeys above.
            setDraft('');
            chatInputRef.current?.blur();
          }
        }}
        placeholder="T to chat — Enter to send, Esc to cancel"
        ref={chatInputRef}
        style={{ ...inputStyle, borderRadius: 0, borderTop: '1px solid rgba(255,255,255,0.16)' }}
        value={draft}
      />
    </div>
  );
}

/** 0xRRGGBBAA → css color. */
function cssColor(color: number): string {
  const r = (color >>> 24) & 0xff;
  const g = (color >>> 16) & 0xff;
  const b = (color >>> 8) & 0xff;

  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function initialSettings(): ConnectionSettings {
  const nickname = `web${100 + Math.floor(Math.random() * 900)}`;
  try {
    return readConnectionSettings(window.localStorage, nickname);
  } catch {
    return readConnectionSettings({ getItem: () => null }, nickname);
  }
}

/** Keep game keys (WASD/jump) out of the inputs: the Keyboard source listens on window, and React handlers run before the event bubbles that far. */
function swallowKeys(event: KeyboardEvent<HTMLElement>): void {
  event.stopPropagation();
}
