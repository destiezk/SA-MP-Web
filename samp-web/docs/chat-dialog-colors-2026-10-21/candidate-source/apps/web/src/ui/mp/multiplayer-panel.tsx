import type { ChatMessage } from '@samp-web/client/samp-session.js';

import { type CSSProperties, type KeyboardEvent, type ReactElement, useEffect, useRef, useState } from 'react';

import { ColoredText } from '../colored-text';
import { type ConnectionSettings, readConnectionSettings, saveConnectionSettings } from './connection-settings';
import { ConnectionSettingsPanel } from './connection-settings-panel';
import { type ConnectionHandle, useMpConnect } from './use-mp-connect';
import './multiplayer-panel.css';

/** Kept chat lines (older scroll out). */
const MAX_MESSAGES = 100;

// Theme matches the F2 debugger: dark panel, white monospace, orange accent.
const ACCENT = '#fd8709';
const BG = 'rgba(8, 8, 8, 0.9)';
const BORDER = 'rgba(255, 255, 255, 0.16)';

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

const connectBoxStyle: CSSProperties = {
  background: BG,
  border: `1px solid ${BORDER}`,
  borderRadius: 4,
  left: 12,
  padding: 10,
  position: 'absolute',
  top: 12,
  zIndex: 30,
};

const titleStyle: CSSProperties = {
  color: ACCENT,
  fontFamily: '"Courier New", monospace',
  fontSize: 11,
  letterSpacing: 2,
  marginBottom: 8,
};

const rowStyle: CSSProperties = {
  alignItems: 'center',
  display: 'flex',
  marginBottom: 6,
};

const statusStyle: CSSProperties = {
  color: '#989998',
  fontFamily: '"Courier New", monospace',
  fontSize: 11,
  letterSpacing: 1,
};

const chatBoxStyle: CSSProperties = {
  background: BG,
  border: `1px solid ${BORDER}`,
  borderRadius: 4,
  left: 12,
  position: 'absolute',
  width: 'min(380px, calc(100vw - 24px))',
  zIndex: 30,
};

const logStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  fontFamily: '"Courier New", monospace',
  fontSize: 13,
  lineHeight: 1.45,
  overflowY: 'auto',
  padding: '8px 10px',
};

const lineStyle: CSSProperties = {
  overflowWrap: 'anywhere',
  textShadow: '1px 1px 0 rgba(0,0,0,0.9)',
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
 * Multiplayer overlay (dev builds, same gate as the F2 debugger): a connect
 * box (address + nickname + status) top-left, and the GTA-style chat log with
 * an input underneath once online, leaving the lower-left radar clear. All keyboard events in the inputs are
 * stopped from reaching the game's window-level keyboard source.
 */
export function MultiplayerPanel({ mp }: { mp: MultiplayerHandle }): ReactElement {
  const [messages, setMessages] = useState<ChatLine[]>([]);
  const [settings, setSettings] = useState(initialSettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { cancelRetries, connect, disconnect, error, pending, retrying, status } = useMpConnect(mp, settings);
  const [draft, setDraft] = useState('');
  const logRef = useRef<HTMLDivElement>(null);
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

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [messages]);

  function send(): void {
    const text = draft.trim();
    if (text === '') {
      return;
    }
    mp.chat(text);
    // No local echo (vanilla): open.mp broadcasts our own PlayerChatMessage back to us (the
    // session names our id), and a gamemode that returns 0 in OnPlayerText suppresses the
    // line for everyone — including the sender. Commands (`/…`) never echo.
    setDraft('');
  }

  // Keep game keys (WASD/jump) out of the inputs: the Keyboard source listens
  // on window, and React handlers run before the event bubbles that far.
  function swallowKeys(event: KeyboardEvent<HTMLElement>): void {
    event.stopPropagation();
  }

  const online = status.connection === 'online';
  const connecting = pending || status.connection === 'connecting';
  const statusLine =
    status.connection === 'online'
      ? `${status.session || 'connecting'} · ${status.players} online · ${settings.connectionType === 'webrtc' ? 'WebRTC' : 'WebSocket'}${status.detail === '' ? '' : ` · ${status.detail}`}`
      : `${status.connection}${status.detail === '' ? '' : ` · ${status.detail}`}`;

  return (
    <>
      <div
        className="sa-mp-connect"
        data-testid="mp-connection-panel"
        onKeyDown={swallowKeys}
        onKeyUp={swallowKeys}
        style={connectBoxStyle}
      >
        <div style={titleStyle}>MULTIPLAYER</div>
        <div style={rowStyle}>
          <input
            aria-label="Server address"
            disabled={online || connecting}
            onChange={(event) => updateSettings({ ...settings, address: event.target.value })}
            onKeyDown={swallowKeys}
            onKeyUp={swallowKeys}
            placeholder="server address"
            style={inputStyle}
            value={settings.address}
          />
        </div>
        <div style={rowStyle}>
          <input
            aria-label="Nickname"
            disabled={online || connecting}
            onChange={(event) => updateSettings({ ...settings, nickname: event.target.value })}
            onKeyDown={swallowKeys}
            onKeyUp={swallowKeys}
            placeholder="nickname"
            style={inputStyle}
            value={settings.nickname}
          />
          <button
            onClick={() => (online || connecting || retrying ? disconnect() : connect())}
            style={buttonStyle}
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
      {online ? (
        <div className="sa-mp-chat" data-testid="mp-chat-panel" style={chatBoxStyle}>
          <div className="sa-mp-chat-log" ref={logRef} style={logStyle}>
            {messages.map(({ id, message }) => (
              <div key={id} style={{ ...lineStyle, color: cssColor(message.color) }}>
                <ColoredText text={message.text} />
              </div>
            ))}
            {messages.length === 0 ? <div style={lineStyle}>Chat is quiet. Say something.</div> : null}
          </div>
          <input
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={swallowKeys}
            onKeyUp={(event) => {
              event.stopPropagation();
              if (event.key === 'Enter') {
                send();
              }
            }}
            placeholder="chat — Enter to send"
            style={{ ...inputStyle, borderRadius: 0, borderTop: '1px solid rgba(255,255,255,0.16)' }}
            value={draft}
          />
        </div>
      ) : null}
    </>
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
