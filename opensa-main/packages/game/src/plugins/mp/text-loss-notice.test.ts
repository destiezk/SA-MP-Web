import type { ChatMessage } from '@samp-web/client/samp-session.js';

import { describe, expect, it, vi } from 'vitest';

import { MpConnection } from './mp-connection';
import { textLossNotice } from './text-loss-notice';

describe('textLossNotice', () => {
  describe('negative cases', () => {
    it('returns null when nothing is lost (ASCII, Cyrillic under 1251/auto, Western under 1252/auto)', () => {
      expect(textLossNotice('hello {FF0000}world?', 'auto', 'chat')).toBeNull();
      expect(textLossNotice('Привет, мир', 'windows-1251', 'chat')).toBeNull();
      expect(textLossNotice('Привет, мир', 'auto', 'dialog')).toBeNull();
      expect(textLossNotice('Español Türkçe', 'windows-1252', 'chat')).toBeNull();
      expect(textLossNotice('Español', 'auto', 'chat')).toBeNull();
      expect(textLossNotice('', 'auto', 'chat')).toBeNull();
    });

    it('ignores characters past the 128-character chat cut the session applies', () => {
      expect(textLossNotice(`${'a'.repeat(128)}日本`, 'auto', 'chat')).toBeNull();
      expect(textLossNotice(`${'a'.repeat(127)}日本`, 'auto', 'chat')?.text).toContain('"日"');
    });

    it('never echoes characters of a /command line (/login пароль日本 carries a password)', () => {
      for (const line of ['/login пароль日本', '/login pässwörd日', '/me 😀']) {
        const notice = textLossNotice(line, 'windows-1251', 'chat');
        expect(notice?.text).toContain('of your command');
        expect(notice?.text).not.toMatch(/[日本äö😀]/u);
      }
      expect(textLossNotice('/login пароль日本', 'windows-1251', 'chat')?.text).toContain(
        '2 characters of your command',
      );
      expect(textLossNotice('/me 😀', 'windows-1251', 'chat')?.text).toContain('1 character of your command');
      expect(textLossNotice('/me hello', 'windows-1251', 'chat')).toBeNull();
    });

    it('never echoes dialog input characters (it may be a password)', () => {
      const notice = textLossNotice('pässwörd日', 'windows-1251', 'dialog');
      expect(notice?.text).toContain('3 characters');
      expect(notice?.text).not.toMatch(/[äö日]/);
      expect(textLossNotice('日', 'windows-1251', 'dialog')?.text).toContain('1 character of');
    });
  });

  describe('positive cases', () => {
    it('lists the lost characters of a chat line once each, names the encoding, and says "?"', () => {
      const notice = textLossNotice('日本 😀 日 Привет', 'windows-1251', 'chat');
      expect(notice?.text).toBe(
        '[Client] "日" "本" "😀" cannot be sent in the Windows-1251 text encoding and went out as "?".',
      );
      expect(notice?.color).toBe(0xff9a3cff);
    });

    it('flags the accent that Auto drops when the line has Cyrillic, and Cyrillic that 1252 drops', () => {
      expect(textLossNotice('Привет é', 'auto', 'chat')?.text).toContain('"é"');
      expect(textLossNotice('Привет é', 'auto', 'chat')?.text).toContain('Auto');
      expect(textLossNotice('Ñ Я', 'windows-1252', 'chat')?.text).toContain('"Я"');
    });
  });
});

describe('MpConnection text loss notices', () => {
  function connectionWith(
    encoding: 'auto' | 'windows-1251' | 'windows-1252',
    online = true,
  ): {
    connection: MpConnection;
    lines: ChatMessage[];
    session: Record<'chat' | 'respondDialog', ReturnType<typeof vi.fn>>;
  } {
    const connection = new MpConnection();
    const lines: ChatMessage[] = [];
    connection.onChat((message) => lines.push(message));
    const session = { chat: vi.fn(), respondDialog: vi.fn() };
    const internals = connection as unknown as { session: unknown; textEncoding: string };
    internals.textEncoding = encoding;
    if (online) {
      internals.session = session;
    }

    return { connection, lines, session };
  }

  describe('negative cases', () => {
    it('stays silent offline and for text the encoding can represent', () => {
      const offline = connectionWith('windows-1251', false);
      offline.connection.chat('日本');
      offline.connection.respondDialog(1, -1, '日本');
      expect(offline.lines).toEqual([]);

      const fine = connectionWith('windows-1251');
      fine.connection.chat('Привет');
      fine.connection.respondDialog(1, -1, 'пароль123');
      expect(fine.lines).toEqual([]);
      expect(fine.session.chat).toHaveBeenCalledWith('Привет');
    });

    it("shows no notice for a list-row answer (the session returns the row's own bytes)", () => {
      const { connection, lines, session } = connectionWith('windows-1251');
      connection.respondDialog(1, 0, 'Игрок Ràvån купил');
      connection.respondDialog(0, 3, 'ñ日');
      expect(lines).toEqual([]);
      expect(session.respondDialog).toHaveBeenCalledTimes(2);
    });
  });

  describe('positive cases', () => {
    it('still sends the unchanged text to the session and shows one notice per lossy chat line or command', () => {
      const { connection, lines, session } = connectionWith('windows-1251');
      connection.chat('日本 ok');
      connection.chat('/me 😀');
      expect(session.chat).toHaveBeenNthCalledWith(1, '日本 ok');
      expect(session.chat).toHaveBeenNthCalledWith(2, '/me 😀');
      expect(lines.map((line) => line.text)).toEqual([
        '[Client] "日" "本" cannot be sent in the Windows-1251 text encoding and went out as "?".',
        '[Client] 1 character of your command cannot be sent in the Windows-1251 text encoding and went out as "?".',
      ]);
    });

    it('keeps /login password characters out of the on-screen chat log', () => {
      const { connection, lines, session } = connectionWith('windows-1251');
      connection.chat('/login пароль日本');
      expect(session.chat).toHaveBeenCalledWith('/login пароль日本');
      expect(lines).toHaveLength(1);
      expect(lines[0].text).toContain('2 characters of your command');
      expect(lines[0].text).not.toMatch(/[日本]/);
    });

    it('warns about lossy dialog input without echoing it', () => {
      const { connection, lines, session } = connectionWith('windows-1252');
      connection.respondDialog(1, -1, 'парольÑ');
      expect(session.respondDialog).toHaveBeenCalledWith(1, -1, 'парольÑ');
      expect(lines).toHaveLength(1);
      expect(lines[0].text).toContain('6 characters of your dialog input');
      expect(lines[0].text).not.toContain('п');
    });
  });
});
