import { TEXT_ENCODINGS, type TextEncoding, unrepresentableChars } from '@samp-web/client/cp1251.js';

export interface ConnectionSettings {
  address: string;
  bridgeUrl: string;
  connectionType: ConnectionType;
  nickname: string;
  textEncoding: TextEncoding;
}
export type ConnectionType = 'webrtc' | 'websocket';
export interface ValidatedConnection {
  bridgeUrl: string;
  classSelection: true;
  connectionType: ConnectionType;
  host: string;
  name: string;
  port: number;
  textEncoding: TextEncoding;
}
/** ASCII name characters plus any Unicode letter (Russian servers pool names like ПАПА_ГРИБ); the encoding check below decides what can be sent. */
const NICKNAME_PATTERN = /^[\w[\]$=().@\p{L}]+$/u;
const ENCODING_LABELS: Record<TextEncoding, string> = {
  auto: 'Auto',
  'windows-1251': 'Windows-1251',
  'windows-1252': 'Windows-1252',
};
export const DEFAULT_MP_ADDRESS = '127.0.0.1:7777';
export const DEFAULT_MP_BRIDGE = 'ws://127.0.0.1:8765';

const STORAGE_KEYS: Record<keyof ConnectionSettings, string> = {
  address: 'mp.address',
  bridgeUrl: 'mp.bridgeUrl',
  connectionType: 'mp.connectionType',
  nickname: 'mp.nickname',
  textEncoding: 'mp.textEncoding',
};

export function readConnectionSettings(storage: Pick<Storage, 'getItem'>, defaultNickname: string): ConnectionSettings {
  const read = (key: keyof ConnectionSettings): null | string => {
    try {
      return storage.getItem(STORAGE_KEYS[key]);
    } catch {
      return null;
    }
  };

  return {
    address: read('address') || DEFAULT_MP_ADDRESS,
    bridgeUrl: read('bridgeUrl') || DEFAULT_MP_BRIDGE,
    connectionType: read('connectionType') === 'webrtc' ? 'webrtc' : 'websocket',
    nickname: read('nickname') || defaultNickname,
    textEncoding: TEXT_ENCODINGS.find((encoding) => encoding === read('textEncoding')) ?? 'auto',
  };
}

export function saveConnectionSettings(storage: Pick<Storage, 'setItem'>, settings: ConnectionSettings): void {
  for (const key of Object.keys(STORAGE_KEYS) as (keyof ConnectionSettings)[]) {
    try {
      storage.setItem(STORAGE_KEYS[key], settings[key]);
    } catch {
      /* Private mode can disable storage. */
    }
  }
}

export function validateConnection(
  settings: ConnectionSettings,
  environment: { protocol: string; rtcSupported: boolean },
): { error: string; options?: never } | { error?: never; options: ValidatedConnection } {
  const address = /^([a-z\d](?:[a-z\d.-]*[a-z\d])?):(\d+)$/i.exec(settings.address.trim());
  if (!address) return { error: 'Enter a server as IPv4:port, for example 127.0.0.1:7777.' };
  if (!validIpv4(address[1]))
    return {
      error:
        'Browser multiplayer currently requires an IPv4 address, for example 127.0.0.1:7777. Resolve the hostname first.',
    };
  const port = Number(address[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: 'Server port must be between 1 and 65535.' };
  const name = settings.nickname.trim().normalize('NFC'); // pasted decomposed letters (и + U+0306) become single letters
  if (name.length < 3 || name.length > 24 || !NICKNAME_PATTERN.test(name)) {
    return { error: 'Use a nickname of 3–24 letters, numbers or [ ] _ $ = ( ) . @.' };
  }
  const lost = unrepresentableChars(name, settings.textEncoding);
  if (lost.length > 0) {
    return {
      error: `The ${ENCODING_LABELS[settings.textEncoding]} text encoding cannot send ${lost.map((char) => `"${char}"`).join(' ')} in the nickname (it would become "?"). Change the nickname or the text encoding.`,
    };
  }
  let bridge: URL;
  if (!/^wss?:\/\//i.test(settings.bridgeUrl.trim())) return { error: 'Enter a complete ws:// or wss:// bridge URL.' };
  try {
    bridge = new URL(settings.bridgeUrl.trim());
  } catch {
    return { error: 'Enter a complete ws:// or wss:// bridge URL.' };
  }
  if (!['ws:', 'wss:'].includes(bridge.protocol) || bridge.username || bridge.password || bridge.hash) {
    return { error: 'Bridge URL must use ws:// or wss:// without a username, password or fragment.' };
  }
  if (environment.protocol === 'https:' && bridge.protocol === 'ws:') {
    return { error: 'This secure page requires a wss:// bridge.' };
  }
  if (settings.connectionType === 'webrtc' && !environment.rtcSupported) {
    return { error: 'WebRTC is unavailable in this browser. Choose WebSocket.' };
  }

  return {
    options: {
      bridgeUrl: bridge.href,
      classSelection: true,
      connectionType: settings.connectionType,
      host: address[1],
      name,
      port,
      textEncoding: settings.textEncoding,
    },
  };
}

function validIpv4(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) && host.split('.').every((octet) => Number(octet) <= 255);
}
