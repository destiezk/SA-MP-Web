import type { BoardEntry } from '@samp-web/client/samp-session.js';
import type { ShowDialog } from '@samp-web/netcode/index.js';

import { describe, expect, it } from 'vitest';

import { parseEmbeddedColors, stripEmbeddedColors } from '../../textdraws/color-embedding';
import { NAMED_TEXT_COLORS, parseTextdrawRuns } from '../../textdraws/textdraw-model';
import { DIALOG_STYLE, DialogInteraction } from './dialog-ui';
import { GameTextStore } from './game-text';
import { KillFeedStore } from './kill-feed';
import { buildScoreboardRows } from './scoreboard';

/**
 * The UI side of the Cyrillic audit: strings arrive from the session already decoded (samp-web
 * cp1251.ts). These texts are the ones recorded from Absolute DM Play / CrimeGTA (samp-web/docs/m6)
 * and must pass the stores, parsers and models untouched.
 */
const TITLE = '{E1DFFF}Регистрация';
const BODY =
  '{FFFFFF}Добро пожаловать на {33CCFF}Absolute DM Play{FFFFFF}\nМы ради видеть тебя, ты крутой!\n\nЗапиши наш IP адрес {00FFFF}185.71.66.21:7777{FFFFFF}';
const NAMES = ['ПАПА_ГРИБ', 'Живчик', 'мотвейка', 'Джеф_Коста', '90236пубды', 'Кремний[]', 'Van[BRUTAL]'];

function dialog(style: number, body: string): DialogInteraction {
  const data: ShowDialog = {
    Body: body,
    FirstButton: 'Далее',
    ID: 2,
    SecondButton: 'Опции',
    Style: style,
    Title: TITLE,
  };

  return new DialogInteraction(data);
}

describe('Cyrillic text through the UI models', () => {
  describe('negative cases', () => {
    it('does not read Cyrillic look-alikes as colour tags or ~ codes (they stay literal text)', () => {
      // Cyrillic Е/А/В in the braces, Cyrillic г / к after ~
      expect(parseEmbeddedColors('{ЕАВ123}Привет')).toStrictEqual([{ color: null, text: '{ЕАВ123}Привет' }]);
      expect(stripEmbeddedColors('{ЕАВ123}Привет')).toBe('{ЕАВ123}Привет');
      expect(parseTextdrawRuns('~г~Привет~к~')).toStrictEqual([{ color: null, kind: 'text', text: '~г~Привет~к~' }]);
    });

    it('keeps a malformed 5-digit tag in front of Russian text literal', () => {
      expect(parseEmbeddedColors('{E1DFF}Регистрация')).toStrictEqual([{ color: null, text: '{E1DFF}Регистрация' }]);
    });

    it('does not turn a Cyrillic LIST row into a phantom selection or lose it on an empty selection', () => {
      const state = dialog(DIALOG_STYLE.LIST, '');
      expect(state.rows).toStrictEqual([]);
      expect(state.submitFirst().Text).toBe('');
    });
  });

  describe('positive cases', () => {
    it('splits the recorded dialog body into colour runs without touching the Russian text', () => {
      const runs = parseEmbeddedColors(BODY);
      expect(runs.map((run) => run.text).join('')).toBe(stripEmbeddedColors(BODY));
      expect(runs[0]).toStrictEqual({ color: 0xffffff, text: 'Добро пожаловать на ' });
      expect(runs[1]).toStrictEqual({ color: 0x33ccff, text: 'Absolute DM Play' });
      expect(stripEmbeddedColors(TITLE)).toBe('Регистрация');
    });

    it('parses Cyrillic textdraw / game text with ~colour~ and ~n~ codes', () => {
      expect(parseTextdrawRuns('~y~Далее~n~~w~Опции', null)).toStrictEqual([
        { color: NAMED_TEXT_COLORS.y, kind: 'text', text: 'Далее' },
        { kind: 'newline' },
        { color: NAMED_TEXT_COLORS.w, kind: 'text', text: 'Опции' },
      ]);
      const store = new GameTextStore({ now: (): number => 0 });
      expect(store.show({ Style: 3, Text: 'Привет, мир', Time: 3000 }, 0)).toBe(true);
      expect(store.visible(1)[0]?.text).toBe('Привет, мир');
      expect(store.visible(1)[0]?.runs.map((run) => run.kind === 'text' && run.text)).toStrictEqual(['Привет, мир']);
    });

    it('answers a Cyrillic LIST row with the colour-stripped row text and its index', () => {
      const state = dialog(DIALOG_STYLE.LIST, '{FF0000}Пистолет\n{00FF00}Дробовик\nАптечка');
      state.moveSelection(1);
      expect(state.submitFirst()).toStrictEqual({ ID: 2, ListItem: 1, Response: 1, Text: 'Дробовик' });
      state.select(2);
      expect(state.submitSecond()).toStrictEqual({ ID: 2, ListItem: 2, Response: 0, Text: 'Аптечка' });
    });

    it('answers a Cyrillic TABLIST row with its first column and keeps the header text', () => {
      const state = dialog(DIALOG_STYLE.TABLIST_HEADERS, 'Оружие\tЦена\n{FF0000}Пистолет\t$100\nДробовик\t$250');
      expect(state.header).toBe('Оружие\tЦена');
      state.select(1);
      expect(state.submitFirst()).toStrictEqual({ ID: 2, ListItem: 1, Response: 1, Text: 'Дробовик' });
    });

    it('sends typed Cyrillic INPUT text through unchanged (the session encodes it)', () => {
      const state = dialog(DIALOG_STYLE.INPUT, BODY);
      state.setText('пароль_Ёж');
      expect(state.submitFirst()).toStrictEqual({ ID: 2, ListItem: -1, Response: 1, Text: 'пароль_Ёж' });
    });

    it('keeps Cyrillic player names in scoreboard rows and the kill feed (stable score/id ordering)', () => {
      const entries: BoardEntry[] = NAMES.map((name, index) => ({ id: index, isNpc: false, name, score: 10 - index }));
      const rows = buildScoreboardRows(entries, 3);
      expect(rows.map((row) => row.name)).toStrictEqual(NAMES);
      expect(rows[3]?.isLocal).toBe(true);

      const feed = new KillFeedStore({ now: (): number => 0 });
      const line = feed.push(
        { killer: { color: '#ff0000', name: NAMES[0] }, reason: 24, victim: { color: '#0000ff', name: NAMES[3] } },
        0,
      );
      expect(line.killer?.name).toBe('ПАПА_ГРИБ');
      expect(line.victim.name).toBe('Джеф_Коста');
    });
  });
});
