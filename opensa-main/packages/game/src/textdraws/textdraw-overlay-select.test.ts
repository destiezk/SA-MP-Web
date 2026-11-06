// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { TextdrawCreate } from './types';

import { buildView, type TextdrawView } from './textdraw-model';
import { TextdrawOverlay, type TextdrawSelection } from './textdraw-overlay';

const NATIVE = { height: 448, width: 640 };
const HOVER = { a: 255, b: 0, g: 128, r: 255 };

/** The overlay is a mounted component: render it and collect its hit-area DOM nodes. */
function hitElements(draws: readonly TextdrawView[], sel: null | TextdrawSelection): HTMLElement[] {
  const { container } = render(createElement(TextdrawOverlay, { draws, selection: sel, viewport: NATIVE }));

  return [...container.querySelectorAll<HTMLElement>('[data-textdraw-hit]')];
}

function selection(overrides: Partial<TextdrawSelection> = {}): TextdrawSelection {
  return { hoverColour: HOVER, hoverKey: null, onClick: vi.fn(), onHover: vi.fn(), ...overrides };
}

function view(overrides: Partial<TextdrawCreate> = {}): TextdrawView {
  return buildView({
    Alignment: 1,
    BackgroundColour: { a: 0xff, b: 0, g: 0, r: 0 },
    BoxColour: { a: 0x80, b: 0, g: 0, r: 0 },
    Color1: -1,
    Color2: -1,
    LetterColour: { a: 0xff, b: 0xff, g: 0xff, r: 0xff },
    LetterSize: { x: 0.5, y: 1 },
    Model: 0,
    Outline: 0,
    PlayerTextDraw: false,
    Position: { x: 100, y: 100 },
    Proportional: true,
    Rotation: { x: 0, y: 0, z: 0 },
    Selectable: true,
    Shadow: 0,
    Style: 1,
    Text: 'Button',
    TextDrawID: 7,
    TextSize: { x: 200, y: 20 },
    UseBox: true,
    Zoom: 1,
    ...overrides,
  });
}

describe('TextdrawOverlay selection mode', () => {
  describe('negative cases', () => {
    it('renders no hit areas and keeps the layer passive without a selection', () => {
      expect(hitElements([view()], null)).toEqual([]);
      expect(renderToStaticMarkup(createElement(TextdrawOverlay, { draws: [view()], viewport: NATIVE }))).not.toContain(
        'pointer-events:auto',
      );
    });

    it('renders hit areas only for selectable textdraws', () => {
      const hits = hitElements([view({ Selectable: false, TextDrawID: 1 }), view({ TextDrawID: 2 })], selection());

      expect(hits.map((hit) => hit.dataset.textdrawHit)).toEqual(['g2']);
    });

    it('keeps the overlay root itself pointer-transparent in selection mode', () => {
      const markup = renderToStaticMarkup(
        createElement(TextdrawOverlay, { draws: [view()], selection: selection(), viewport: NATIVE }),
      );

      expect(markup.startsWith('<div style="inset:0;overflow:hidden;pointer-events:none;')).toBe(true);
    });

    it('does not recolour anything while nothing is hovered', () => {
      const markup = renderToStaticMarkup(
        createElement(TextdrawOverlay, { draws: [view()], selection: selection(), viewport: NATIVE }),
      );

      expect(markup).not.toContain('rgba(255, 128, 0');
    });
  });

  describe('positive cases', () => {
    it('gives each selectable textdraw a pointer-enabled hit area at its box rect', () => {
      const [hit] = hitElements([view()], selection());
      const style = hit.style;

      expect(style.pointerEvents).toBe('auto');
      expect(style.height).toBe('17px');
      expect(style.left).toBe('96px');
      expect(style.top).toBe('96px');
      expect(style.width).toBe('108px');
    });

    it('reports clicks with the view and hover enter/leave with its key', () => {
      const sel = selection();
      const target = view();
      const [hit] = hitElements([target], sel);

      fireEvent.click(hit);
      fireEvent.pointerEnter(hit);
      fireEvent.pointerLeave(hit);

      expect(sel.onClick).toHaveBeenCalledWith(target);
      expect(sel.onHover).toHaveBeenNthCalledWith(1, 'g7');
      expect(sel.onHover).toHaveBeenNthCalledWith(2, null);
    });

    it('draws the hovered textdraw in the hover colour', () => {
      const markup = renderToStaticMarkup(
        createElement(TextdrawOverlay, { draws: [view()], selection: selection({ hoverKey: 'g7' }), viewport: NATIVE }),
      );

      expect(markup).toContain('rgba(255, 128, 0, 1.000)');
    });
  });
});
