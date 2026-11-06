import type { ShowDialog } from '@samp-web/netcode/index.js';

import { describe, expect, it } from 'vitest';

import { DIALOG_STYLE, DialogInteraction } from './dialog-ui';

function dialog(partial: Partial<ShowDialog>): ShowDialog {
  return {
    Body: '',
    FirstButton: 'OK',
    ID: 1,
    SecondButton: '',
    Style: DIALOG_STYLE.MSGBOX,
    Title: 'Test',
    ...partial,
  };
}

describe('DialogInteraction', () => {
  describe('MSGBOX (style 0)', () => {
    it('Enter submits response 1 with no list item and empty text', () => {
      const state = new DialogInteraction(dialog({ Body: 'Hello\nworld', ID: 12, Style: DIALOG_STYLE.MSGBOX }));
      expect(state.isListStyle()).toBe(false);
      expect(state.isInputStyle()).toBe(false);
      expect(state.submitFirst()).toStrictEqual({ ID: 12, ListItem: -1, Response: 1, Text: '' });
    });

    it('Escape submits response 0 — with AND without a second button', () => {
      const withSecond = new DialogInteraction(
        dialog({ Body: 'hi', FirstButton: 'OK', SecondButton: 'Cancel', Style: DIALOG_STYLE.MSGBOX }),
      );
      expect(withSecond.submitSecond()).toStrictEqual({ ID: 1, ListItem: -1, Response: 0, Text: '' });

      const withoutSecond = new DialogInteraction(
        dialog({ Body: 'hi', FirstButton: 'OK', SecondButton: '', Style: DIALOG_STYLE.MSGBOX }),
      );
      // No second button: Escape still closes with response 0 (vanilla behaviour).
      expect(withoutSecond.submitSecond().Response).toBe(0);
    });
  });

  describe('INPUT (style 1)', () => {
    it('stores the typed text and submits it with ListItem -1', () => {
      const state = new DialogInteraction(
        dialog({ Body: 'Name?', FirstButton: 'Send', SecondButton: 'Cancel', Style: DIALOG_STYLE.INPUT }),
      );
      state.setText('derby fan');
      expect(state.text).toBe('derby fan');
      expect(state.submitFirst()).toStrictEqual({ ID: 1, ListItem: -1, Response: 1, Text: 'derby fan' });
    });

    it('Escape submits response 0 but still carries the typed text', () => {
      const state = new DialogInteraction(dialog({ Body: 'Name?', Style: DIALOG_STYLE.INPUT }));
      state.setText('typed anyway');
      expect(state.submitSecond()).toStrictEqual({ ID: 1, ListItem: -1, Response: 0, Text: 'typed anyway' });
    });

    it('clamps input to 128 characters', () => {
      const state = new DialogInteraction(dialog({ Style: DIALOG_STYLE.INPUT }));
      state.setText('x'.repeat(500));
      expect(state.text.length).toBe(128);
    });
  });

  describe('LIST (style 2)', () => {
    it('moves the selection down and WRAPS both ends', () => {
      const state = new DialogInteraction(
        dialog({ Body: 'Alpha\nBravo\nCharlie', FirstButton: 'Pick', SecondButton: 'Close', Style: DIALOG_STYLE.LIST }),
      );
      expect(state.selection).toBe(0);
      state.moveSelection(1);
      state.moveSelection(1);
      expect(state.selection).toBe(2);
      state.moveSelection(1); // down past the last row wraps to the first
      expect(state.selection).toBe(0);
      state.moveSelection(-1); // up past the first row wraps to the last
      expect(state.selection).toBe(2);
    });

    it('submits the selected row index and its text', () => {
      const state = new DialogInteraction(
        dialog({
          Body: 'Alpha\nBravo\nCharlie',
          FirstButton: 'Pick',
          ID: 7,
          SecondButton: 'Close',
          Style: DIALOG_STYLE.LIST,
        }),
      );
      state.moveSelection(1);
      expect(state.submitFirst()).toStrictEqual({ ID: 7, ListItem: 1, Response: 1, Text: 'Bravo' });
      state.moveSelection(1);
      expect(state.submitSecond()).toStrictEqual({ ID: 7, ListItem: 2, Response: 0, Text: 'Charlie' });
    });

    it('an empty list selects nothing and submits ListItem -1', () => {
      const state = new DialogInteraction(dialog({ Body: '', Style: DIALOG_STYLE.LIST }));
      expect(state.selection).toBe(-1);
      expect(state.submitFirst()).toStrictEqual({ ID: 1, ListItem: -1, Response: 1, Text: '' });
    });

    it('select() picks a row absolutely and clamps out-of-range clicks', () => {
      const state = new DialogInteraction(dialog({ Body: 'Alpha\nBravo\nCharlie', Style: DIALOG_STYLE.LIST }));
      state.select(2);
      expect(state.selection).toBe(2);
      state.select(99);
      expect(state.selection).toBe(2);
      state.select(-4);
      expect(state.selection).toBe(0);
    });
  });

  describe('PASSWORD (style 3)', () => {
    it('stores RAW text (masking is a view concern) and submits it', () => {
      const state = new DialogInteraction(
        dialog({ Body: 'Password:', FirstButton: 'Login', SecondButton: 'Quit', Style: DIALOG_STYLE.PASSWORD }),
      );
      state.setText('s3cret!');
      expect(state.text).toBe('s3cret!'); // the state machine never masks
      expect(state.submitFirst()).toStrictEqual({ ID: 1, ListItem: -1, Response: 1, Text: 's3cret!' });
    });
  });

  describe('TABLIST (style 4)', () => {
    it('keeps tab-separated display rows but submits only the first column', () => {
      const state = new DialogInteraction(
        dialog({
          Body: 'Alpha\t1\nBravo\t2\nCharlie\t3',
          FirstButton: 'OK',
          ID: 3,
          SecondButton: '',
          Style: DIALOG_STYLE.TABLIST,
        }),
      );
      expect(state.rows).toStrictEqual(['Alpha\t1', 'Bravo\t2', 'Charlie\t3']);
      expect(state.header).toBeNull();
      state.moveSelection(2);
      expect(state.selection).toBe(2);
      expect(state.submitFirst()).toStrictEqual({ ID: 3, ListItem: 2, Response: 1, Text: 'Charlie' });
    });
  });

  describe('TABLIST_HEADERS (style 5)', () => {
    it('keeps the first line as a non-selectable header; ListItem indexes data rows from 0', () => {
      const state = new DialogInteraction(
        dialog({
          Body: 'Name\tScore\nAlpha\t1\nBravo\t2\nCharlie\t3',
          FirstButton: 'Pick',
          ID: 9,
          SecondButton: 'Cancel',
          Style: DIALOG_STYLE.TABLIST_HEADERS,
        }),
      );
      expect(state.header).toBe('Name\tScore');
      expect(state.rows).toStrictEqual(['Alpha\t1', 'Bravo\t2', 'Charlie\t3']);
      expect(state.selection).toBe(0); // the first DATA row, not the header
      state.moveSelection(1);
      expect(state.submitFirst()).toStrictEqual({ ID: 9, ListItem: 1, Response: 1, Text: 'Bravo' });
      state.moveSelection(1);
      state.moveSelection(1); // wrap over the data rows only (3 rows)
      expect(state.selection).toBe(0);
    });
  });

  describe('style guards', () => {
    it('moveSelection is a no-op for non-list styles; setText is a no-op for non-input styles', () => {
      const box = new DialogInteraction(dialog({ Body: 'a\nb\nc', Style: DIALOG_STYLE.MSGBOX }));
      box.moveSelection(1);
      expect(box.selection).toBe(-1); // no list -> no selection
      box.setText('ignored');
      expect(box.text).toBe('');

      const list = new DialogInteraction(dialog({ Body: 'a\nb', Style: DIALOG_STYLE.LIST }));
      list.setText('ignored too');
      expect(list.text).toBe('');
      expect(list.submitFirst().ListItem).toBe(0);
    });
  });
});
