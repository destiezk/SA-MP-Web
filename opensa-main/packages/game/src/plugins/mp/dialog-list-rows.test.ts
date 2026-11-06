import type { ShowDialog } from '@samp-web/netcode/index.js';

import { describe, expect, it } from 'vitest';

import { DIALOG_STYLE, DialogInteraction } from './dialog-ui';

function list(style: number, body: string): DialogInteraction {
  const dialog: ShowDialog = {
    Body: body,
    FirstButton: 'OK',
    ID: 9,
    SecondButton: 'Cancel',
    Style: style,
    Title: 'Rows',
  };

  return new DialogInteraction(dialog);
}

const LIST_STYLES = [DIALOG_STYLE.LIST, DIALOG_STYLE.TABLIST, DIALOG_STYLE.TABLIST_HEADERS];
function withHeader(style: number, body: string): string {
  return style === DIALOG_STYLE.TABLIST_HEADERS ? `Name\tPrice\n${body}` : body;
}

describe('dialog list final newline boundary', () => {
  describe('negative cases', () => {
    it.each(LIST_STYLES)('never navigates or submits the rejected phantom terminal row for style %s', (style) => {
      const state = list(style, withHeader(style, '{ff0000}Alpha\t1\n{00ff00}Bravo\t2\n'));
      expect(state.rows).toStrictEqual(['{ff0000}Alpha\t1', '{00ff00}Bravo\t2']);
      state.moveSelection(-1);
      expect(state.selection).toBe(1);
      expect(state.submitFirst()).toStrictEqual({
        ID: 9,
        ListItem: 1,
        Response: 1,
        Text: style === DIALOG_STYLE.LIST ? 'Bravo\t2' : 'Bravo',
      });
      state.select(99);
      expect(state.submitSecond()).toStrictEqual({
        ID: 9,
        ListItem: 1,
        Response: 0,
        Text: style === DIALOG_STYLE.LIST ? 'Bravo\t2' : 'Bravo',
      });
      state.moveSelection(1);
      expect(state.selection).toBe(0);
    });

    it.each(LIST_STYLES)('retains no selection for an actually empty list body in style %s', (style) => {
      const state = list(style, '');
      expect(state.rows).toStrictEqual([]);
      expect(state.selection).toBe(-1);
      expect(state.submitFirst()).toStrictEqual({ ID: 9, ListItem: -1, Response: 1, Text: '' });
    });

    it('does not invent selectable data from a header terminated by one newline', () => {
      const state = list(DIALOG_STYLE.TABLIST_HEADERS, 'Name\tPrice\n');
      expect(state.header).toBe('Name\tPrice');
      expect(state.rows).toStrictEqual([]);
      expect(state.selection).toBe(-1);
    });
  });

  describe('positive cases', () => {
    it.each(LIST_STYLES)(
      'preserves leading/interior blank rows and removes only one terminal artifact for style %s',
      (style) => {
        const state = list(style, withHeader(style, '\nAlpha\n\nBravo\n\n'));
        expect(state.rows).toStrictEqual(['', 'Alpha', '', 'Bravo', '']);
        state.select(4);
        expect(state.submitFirst()).toStrictEqual({ ID: 9, ListItem: 4, Response: 1, Text: '' });
      },
    );

    it.each([DIALOG_STYLE.LIST, DIALOG_STYLE.TABLIST])(
      'retains a sole newline as one genuine empty row for style %s',
      (style) => {
        const state = list(style, '\n');
        expect(state.rows).toStrictEqual(['']);
        expect(state.selection).toBe(0);
        expect(state.submitSecond()).toStrictEqual({ ID: 9, ListItem: 0, Response: 0, Text: '' });
      },
    );

    it('retains a sole newline header but no data for TABLIST_HEADERS', () => {
      const state = list(DIALOG_STYLE.TABLIST_HEADERS, '\n');
      expect(state.header).toBe('');
      expect(state.rows).toStrictEqual([]);
      expect(state.selection).toBe(-1);
    });

    it.each(LIST_STYLES)('preserves unterminated final data and tabs for style %s', (style) => {
      const state = list(style, withHeader(style, 'Alpha\t1\nBravo\t2'));
      expect(state.rows).toStrictEqual(['Alpha\t1', 'Bravo\t2']);
    });
  });
});
