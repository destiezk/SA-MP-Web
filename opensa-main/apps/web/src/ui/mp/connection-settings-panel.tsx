import type { ReactElement } from 'react';

import { TEXT_ENCODINGS } from '@samp-web/client/cp1251.js';

import { type ConnectionSettings, DEFAULT_MP_BRIDGE } from './connection-settings';

/**
 * The "Connection settings" disclosure body: transport, bridge URL and text
 * encoding. Kept visually secondary to the address/nickname/Connect fields in
 * {@link MultiplayerPanel} — muted heading, smaller boxed inputs (see
 * `.sa-mp-settings` in multiplayer-panel.css) — since a default SA-MP/open.mp
 * join never needs to touch them.
 */
export function ConnectionSettingsPanel({
  settings,
  update,
}: {
  settings: ConnectionSettings;
  update: (settings: ConnectionSettings) => void;
}): ReactElement {
  return (
    <div className="sa-mp-settings">
      <div className="sa-mp-settings-heading">Advanced — defaults work for most servers</div>
      <label htmlFor="sa-mp-transport">Transport</label>
      <select
        data-testid="mp-transport"
        id="sa-mp-transport"
        onChange={(event) =>
          update({ ...settings, connectionType: event.target.value === 'webrtc' ? 'webrtc' : 'websocket' })
        }
        value={settings.connectionType}
      >
        <option value="websocket">WebSocket</option>
        <option value="webrtc">WebRTC</option>
      </select>
      <span className="sa-mp-settings-help">Server targets currently require IPv4:port.</span>
      <label htmlFor="sa-mp-bridge">Bridge URL</label>
      <input
        data-testid="mp-bridge-url"
        id="sa-mp-bridge"
        onChange={(event) => update({ ...settings, bridgeUrl: event.target.value })}
        placeholder={DEFAULT_MP_BRIDGE}
        type="url"
        value={settings.bridgeUrl}
      />
      <span className="sa-mp-settings-help" data-testid="mp-bridge-hint">
        Enter your WebSocket gateway. An https:// page needs a wss:// gateway; ws://127.0.0.1:8765 only reaches a bridge
        on this computer.
      </span>
      <label htmlFor="sa-mp-text-encoding">Text encoding</label>
      <select
        data-testid="mp-text-encoding"
        id="sa-mp-text-encoding"
        onChange={(event) =>
          update({
            ...settings,
            textEncoding: TEXT_ENCODINGS.find((encoding) => encoding === event.target.value) ?? 'auto',
          })
        }
        value={settings.textEncoding}
      >
        <option value="auto">Auto (detect per line)</option>
        <option value="windows-1251">Windows-1251 (Cyrillic)</option>
        <option value="windows-1252">Windows-1252 (Western)</option>
      </select>
    </div>
  );
}
