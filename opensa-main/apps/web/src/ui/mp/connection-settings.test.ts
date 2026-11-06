import { describe, expect, it } from 'vitest';

import {
  type ConnectionSettings,
  DEFAULT_MP_BRIDGE,
  readConnectionSettings,
  saveConnectionSettings,
  validateConnection,
} from './connection-settings';

const environment = { protocol: 'http:', rtcSupported: true };
function settings(): ConnectionSettings {
  return {
    address: '127.0.0.1:7777',
    bridgeUrl: DEFAULT_MP_BRIDGE,
    connectionType: 'websocket',
    nickname: 'Roman_123',
    textEncoding: 'auto',
  };
}

describe('connection settings', () => {
  describe('negative cases', () => {
    it.each([
      '',
      'localhost',
      ':7777',
      'localhost:abc',
      '127.0.0.1:7777oops',
      'bad host:7777',
      'foo..bar:7777',
      'foo-.bar:7777',
      '999.1.2.3:7777',
    ])('rejects malformed server address %s', (address) => {
      expect(validateConnection({ ...settings(), address }, environment).error).toContain('IPv4');
    });
    it.each(['127.0.0.1:0', '127.0.0.1:65536', '127.0.0.1:99999999999999999999'])(
      'rejects out-of-range port %s',
      (address) => {
        expect(validateConnection({ ...settings(), address }, environment).error).toContain('1 and 65535');
      },
    );
    it.each(['', 'ab', 'a'.repeat(25), 'has space', 'hello!'])('rejects invalid nickname %s', (nickname) => {
      expect(validateConnection({ ...settings(), nickname }, environment).error).toContain('3–24');
    });
    it.each([
      'ab',
      'ПА',
      'has space',
      'Иван Петров',
      'hello!',
      'Ник!',
      'Ник-1',
      'a'.repeat(25),
      'Я'.repeat(25),
      'a😀b',
    ])('still rejects invalid nickname %s (length, spaces, punctuation, non-letters)', (nickname) => {
      expect(validateConnection({ ...settings(), nickname }, environment).error).toContain('3–24');
    });
    it.each([
      ['Нікіта_Ё', 'windows-1252', 'Н'],
      ['Ник_日本', 'auto', '日'],
      ['Ник_日本', 'windows-1251', '日'],
      ['Nombre_Ñ', 'windows-1251', 'Ñ'],
      ['Ник_Ñ', 'auto', 'Ñ'],
      ['Ăndrei', 'auto', 'Ă'],
    ] as const)('names the characters the encoding cannot send in nickname %s (%s)', (nickname, textEncoding, lost) => {
      const error = validateConnection({ ...settings(), nickname, textEncoding }, environment).error;
      expect(error).toContain(`"${lost}"`);
      expect(error).toContain('cannot send');
      expect(error).toContain('?');
    });
    it.each(['http://localhost:8765', 'ws:localhost', 'ws://', 'ws://user:pass@localhost', 'ws://localhost/#hash'])(
      'rejects unsupported bridge URL %s',
      (bridgeUrl) => {
        expect(validateConnection({ ...settings(), bridgeUrl }, environment).error).toBeDefined();
      },
    );
    it('rejects mixed content and unavailable RTC before attempting a connection', () => {
      expect(validateConnection(settings(), { ...environment, protocol: 'https:' }).error).toContain('wss://');
      expect(
        validateConnection({ ...settings(), connectionType: 'webrtc' }, { ...environment, rtcSupported: false }).error,
      ).toContain('unavailable');
    });
    it('falls back when storage is blocked and tolerates a corrupt saved transport', () => {
      const blocked = {
        getItem: (): string => {
          throw new Error('blocked');
        },
      };
      expect(readConnectionSettings(blocked, 'Fallback')).toEqual({ ...settings(), nickname: 'Fallback' });
      expect(() =>
        saveConnectionSettings(
          {
            setItem: (): void => {
              throw new Error('blocked');
            },
          },
          settings(),
        ),
      ).not.toThrow();
      expect(readConnectionSettings({ getItem: () => 'bogus' }, 'Fallback').connectionType).toBe('websocket');
      expect(readConnectionSettings({ getItem: () => 'bogus' }, 'Fallback').textEncoding).toBe('auto');
    });
    it('does not accept an unknown or empty saved text encoding', () => {
      for (const saved of ['', 'utf-8', 'AUTO', 'windows-1250']) {
        expect(
          readConnectionSettings({ getItem: (key) => (key === 'mp.textEncoding' ? saved : null) }, 'N').textEncoding,
        ).toBe('auto');
      }
    });
  });
  describe('positive cases', () => {
    it('composes a pasted decomposed nickname (и + U+0306 = й) so it validates and is sent as typed letters', () => {
      const result = validateConnection({ ...settings(), nickname: 'Ми\u0306ша' }, environment);
      expect(result.error).toBeUndefined();
      expect(result.options?.name).toBe('Мйша');
    });
    it.each([
      ['ПАПА_ГРИБ', 'auto'],
      ['Живчик', 'windows-1251'],
      ['Кремний[]', 'auto'],
      ['Нікіта_Ґ', 'windows-1251'],
      ['Ñandú_1', 'auto'],
      ['Türkçe_é', 'windows-1252'],
      ['90236пубды', 'auto'],
    ] as const)(
      'accepts the real-server style nickname %s under %s and sends it unchanged',
      (nickname, textEncoding) => {
        const result = validateConnection({ ...settings(), nickname, textEncoding }, environment);
        expect(result.error).toBeUndefined();
        expect(result.options?.name).toBe(nickname);
        expect(result.options?.textEncoding).toBe(textEncoding);
      },
    );
    it('keeps WS as the default and passes a literal IPv4 and bridge path/query through intact', () => {
      const result = validateConnection(
        { ...settings(), address: ' 203.0.113.9:7777 ', bridgeUrl: 'wss://bridge.example.test/relay?keep=1' },
        { protocol: 'https:', rtcSupported: true },
      );
      expect(result.options).toEqual({
        bridgeUrl: 'wss://bridge.example.test/relay?keep=1',
        classSelection: true,
        connectionType: 'websocket',
        host: '203.0.113.9',
        name: 'Roman_123',
        port: 7777,
        textEncoding: 'auto',
      });
    });
    it('persists address, bridge, nickname and transport with backwards-compatible nickname storage', () => {
      const saved = new Map<string, string>();
      const state = { ...settings(), address: 'remote.example:7778', connectionType: 'webrtc' as const };
      saveConnectionSettings(
        {
          setItem: (key, value) => {
            saved.set(key, value);
          },
        },
        state,
      );
      expect(saved.get('mp.nickname')).toBe('Roman_123');
      expect(readConnectionSettings({ getItem: (key) => saved.get(key) ?? null }, 'Other')).toEqual(state);
    });
    it('persists a forced text encoding and passes it to the connection options', () => {
      const saved = new Map<string, string>();
      const state = { ...settings(), textEncoding: 'windows-1252' as const };
      saveConnectionSettings({ setItem: (key, value) => void saved.set(key, value) }, state);
      expect(saved.get('mp.textEncoding')).toBe('windows-1252');
      expect(readConnectionSettings({ getItem: (key) => saved.get(key) ?? null }, 'Other').textEncoding).toBe(
        'windows-1252',
      );
      expect(validateConnection(state, environment).options?.textEncoding).toBe('windows-1252');
      expect(validateConnection({ ...state, textEncoding: 'windows-1251' }, environment).options?.textEncoding).toBe(
        'windows-1251',
      );
    });
  });
});
