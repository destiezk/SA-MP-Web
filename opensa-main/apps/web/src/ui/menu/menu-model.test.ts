import type { TrackedMenu } from '@samp-web/client/samp-session.js';

import { describe, expect, it } from 'vitest';

import {
  firstSelectableRow,
  isRowSelectable,
  isTypingTarget,
  menuKeyAction,
  NO_ROW,
  stepSelection,
} from './menu-model';

function menu(enabledRows: boolean[], over: Partial<TrackedMenu> = {}): TrackedMenu {
  return {
    enabled: true,
    headers: ['Item'],
    id: 1,
    position: { x: 100, y: 80 },
    rows: enabledRows.map((enabled, index) => ({ cells: [`Row ${index}`], enabled })),
    title: 'Shop',
    widths: [120],
    ...over,
  };
}

describe('isRowSelectable', () => {
  describe('negative cases', () => {
    it('rejects a disabled row', () => {
      expect(isRowSelectable(menu([true, false]), 1)).toBe(false);
    });

    it.each([-1, 2, 12, 255, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects the out-of-range row %s', (row) => {
      expect(isRowSelectable(menu([true, true]), row)).toBe(false);
    });

    it('rejects every row of a disabled menu', () => {
      expect(isRowSelectable(menu([true, true], { enabled: false }), 0)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('accepts an enabled in-range row', () => {
      expect(isRowSelectable(menu([false, true]), 1)).toBe(true);
    });
  });
});

describe('stepSelection / firstSelectableRow', () => {
  describe('negative cases', () => {
    it('returns NO_ROW for an empty menu, a fully disabled menu and a disabled menu', () => {
      expect(firstSelectableRow(menu([]))).toBe(NO_ROW);
      expect(firstSelectableRow(menu([false, false]))).toBe(NO_ROW);
      expect(stepSelection(menu([true, true], { enabled: false }), 0, 1)).toBe(NO_ROW);
    });
  });

  describe('positive cases', () => {
    it('starts on the first selectable row', () => {
      expect(firstSelectableRow(menu([false, true, true]))).toBe(1);
    });

    it('skips disabled rows and wraps in both directions', () => {
      const rows = menu([true, false, true]);
      expect(stepSelection(rows, 0, 1)).toBe(2);
      expect(stepSelection(rows, 2, 1)).toBe(0);
      expect(stepSelection(rows, 0, -1)).toBe(2);
      expect(stepSelection(rows, 2, -1)).toBe(0);
    });

    it('steps up from no selection onto the last selectable row', () => {
      expect(stepSelection(menu([true, true, false]), NO_ROW, -1)).toBe(1);
    });

    it('stays on the only selectable row', () => {
      expect(stepSelection(menu([false, true]), 1, 1)).toBe(1);
    });
  });
});

describe('menuKeyAction', () => {
  describe('negative cases', () => {
    it.each(['a', 'ArrowLeft', 'ArrowRight', ' ', 'Tab', 'Backspace', 'F2', 'w'])('does not map %s', (key) => {
      expect(menuKeyAction({ key })).toBeNull();
    });

    it('ignores Enter and Escape while the key repeats', () => {
      expect(menuKeyAction({ key: 'Enter', repeat: true })).toBeNull();
      expect(menuKeyAction({ key: 'Escape', repeat: true })).toBeNull();
    });

    it('ignores chords with a modifier', () => {
      expect(menuKeyAction({ ctrlKey: true, key: 'Enter' })).toBeNull();
      expect(menuKeyAction({ altKey: true, key: 'ArrowDown' })).toBeNull();
      expect(menuKeyAction({ key: 'Escape', metaKey: true })).toBeNull();
    });

    it.each(['INPUT', 'TEXTAREA', 'SELECT', 'input'])('leaves the keys of a focused %s alone', (tagName) => {
      expect(menuKeyAction({ key: 'Escape', target: { tagName } })).toBeNull();
      expect(isTypingTarget({ tagName })).toBe(true);
    });

    it('leaves a contenteditable alone', () => {
      expect(menuKeyAction({ key: 'Enter', target: { isContentEditable: true, tagName: 'DIV' } })).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('maps the four menu keys', () => {
      expect(menuKeyAction({ key: 'ArrowDown' })).toEqual({ delta: 1, type: 'move' });
      expect(menuKeyAction({ key: 'ArrowUp' })).toEqual({ delta: -1, type: 'move' });
      expect(menuKeyAction({ key: 'Enter' })).toEqual({ type: 'select' });
      expect(menuKeyAction({ key: 'Escape' })).toEqual({ type: 'exit' });
    });

    it('lets arrows repeat and accepts gameplay targets', () => {
      expect(menuKeyAction({ key: 'ArrowDown', repeat: true, target: { tagName: 'CANVAS' } })).toEqual({
        delta: 1,
        type: 'move',
      });
      expect(isTypingTarget(undefined)).toBe(false);
      expect(isTypingTarget({ tagName: 'BODY' })).toBe(false);
    });
  });
});
