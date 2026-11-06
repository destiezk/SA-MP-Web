import type { FontsConfig } from '@opensa/game/interfaces/config.interface';
import type {
  NativeTextGlyphs,
  NativeTextRenderFn,
  NativeTextRequest,
} from '@opensa/game/textdraws/native-text-render';

import { GameTextStore } from '@opensa/game/plugins/mp/game-text';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { GameTextOverlay } from './game-text-overlay';

const FONTS: FontsConfig['hud'] = { clock: 'ClockFace', zone: 'ZoneFace' };

function render(store: GameTextStore): string {
  return renderToStaticMarkup(createElement(GameTextOverlay, { entries: store.visible(0), fonts: FONTS }));
}

function shown(style: number, text: string): GameTextStore {
  const store = new GameTextStore({ now: null });
  store.show({ Style: style, Text: text, Time: 1000 }, 0);

  return store;
}

describe('GameTextOverlay', () => {
  describe('negative cases', () => {
    it('renders nothing for an empty snapshot', () => {
      expect(render(new GameTextStore({ now: null }))).toBe('');
    });

    it('renders nothing once the entries expired', () => {
      const store = shown(3, 'gone');
      const markup = renderToStaticMarkup(
        createElement(GameTextOverlay, { entries: store.visible(1000), fonts: FONTS }),
      );
      expect(markup).toBe('');
    });
  });

  describe('positive cases', () => {
    it('anchors style 1 bottom-right in the gold Pricedown (zone) font', () => {
      const markup = render(shown(1, 'Mission Title'));
      expect(markup).toContain('Mission Title');
      expect(markup).toContain('right:3.125%'); // 20 design px from the right edge
      expect(markup).toContain('bottom:25.670%'); // 115 design px above the bottom
      expect(markup).toContain('#906210');
      expect(markup).toContain('ZoneFace');
      expect(markup).toContain('text-align:right');
    });

    it('centres style 2 mid-screen in the big gothic face', () => {
      const markup = render(shown(2, 'WASTED'));
      expect(markup).toContain('left:50.000%');
      expect(markup).toContain('translateX(-50%)');
      expect(markup).toContain('bottom:56.696%'); // bottom at height/2 − 30
      expect(markup).toContain('font-size:7.5vh'); // scale 2.1 × 16 / 448
      expect(markup).toContain('Georgia');
      expect(markup).toContain('#e1e1e1');
    });

    it('places style 6 at the top in light blue with a wrap width', () => {
      const markup = render(shown(6, 'Top banner'));
      expect(markup).toContain('top:13.393%');
      expect(markup).toContain('#accbf1');
      expect(markup).toContain('max-width:78.125%'); // 500 / 640
      expect(markup).toContain('white-space:pre-wrap');
    });

    it('renders colour runs as spans and ~n~ as a break', () => {
      const markup = render(shown(3, 'plain ~r~red~n~next'));
      expect(markup).toContain('#9c1634'); // the ~r~ palette entry
      expect(markup).toContain('<br');
      expect(markup).toContain('next');
    });

    it('draws every live slot at once', () => {
      const store = new GameTextStore({ now: null });
      store.show({ Style: 1, Text: 'one', Time: 1000 }, 0);
      store.show({ Style: 6, Text: 'six', Time: 1000 }, 0);
      const markup = render(store);
      expect(markup).toContain('one');
      expect(markup).toContain('six');
    });
  });
});

describe('GameTextOverlay native-width slots', () => {
  const VIEW = { height: 800, width: 1280 };
  const wide = (text: string): number => text.length * 30;
  const renderFit = (store: GameTextStore, measure: ((text: string) => number) | null = wide): string =>
    renderToStaticMarkup(
      createElement(GameTextOverlay, { entries: store.visible(0), fonts: FONTS, measure, viewport: VIEW }),
    );
  const widthsOf = (markup: string): number[] =>
    [
      ...markup.matchAll(/display:inline-block;text-align:left;vertical-align:top;white-space:pre;width:([\d.]+)px/g),
    ].map((m) => Number(m[1]));

  describe('negative cases', () => {
    it('keeps the natural web-face markup when no viewport is supplied (no slots, no stretch)', () => {
      const markup = render(shown(3, 'Type /join'));
      expect(markup).not.toContain('inline-block');
      expect(markup).not.toContain('scaleX');
    });

    it('never lets the observed slot-1 "[Derby] Type /Event to join! Starting in 37 seconds" run past the left screen edge', () => {
      const [width] = widthsOf(renderFit(shown(1, '[Derby] Type /Event to join! Starting in 37 seconds')));
      expect(width).toBeLessThanOrEqual(1280 - 2 * 20 - 16); // right-anchored 20 design px (40 px) from the right, 8 design px kept at the left
    });

    it('does not stretch (no scaleX) without a measurer, but still fixes the slot widths', () => {
      const markup = renderFit(shown(3, 'Type /join to join!'), null);
      expect(markup).not.toContain('scaleX');
      expect(widthsOf(markup)).toHaveLength(1);
    });

    it('drops the web wrap width and max-width in slot mode: lines are broken by the native wrap only', () => {
      const markup = renderFit(shown(4, 'Race (GR3) is about to start type /join to join the race'));
      expect(markup).not.toContain('max-width');
      expect(markup).not.toContain('pre-wrap');
    });
  });

  describe('positive cases', () => {
    it('sets the observed race text as three native-width slots separated by line breaks, squeezed from the wide web face', () => {
      const markup = renderFit(
        shown(3, '~b~[]Race ~y~(GR3)~n~~w~Type ~r~/join ~w~to join!~n~~b~Starting in ~r~54 ~b~seconds'),
      );
      // Slots with the corrected sub-font digit advances (FONTS.DAT slots 144-153): the digit-bearing
      // lines measure wider than they did when the digits collapsed to 0 width.
      expect(widthsOf(markup).map(Math.round)).toEqual([378, 539, 667]);
      expect(markup.match(/<br\/>/g)).toHaveLength(2);
      expect(markup).toContain('scaleX(0.');
    });

    it('left-aligns every slot, so a web text narrower than its native slot is stretched from the slot edge and not offset by centring first', () => {
      const markup = renderFit(shown(3, '~n~Type /join to join!~n~Starting in 54 seconds'));
      const slots = markup.match(/<span style="[^"]*width:[\d.]+px[^"]*">/g) ?? [];
      expect(slots.length).toBeGreaterThan(1);
      for (const slot of slots) {
        expect(slot).toContain('text-align:left');
      }
    });

    it('right-anchors a slot-1 text and keeps its slot inside the viewport', () => {
      const markup = renderFit(shown(1, 'Mission Title'));
      expect(markup).toContain('right:3.125%');
      expect(widthsOf(markup)[0]).toBeLessThan(1280 / 2);
    });
  });
});

describe('GameTextOverlay native atlas branch', () => {
  const VIEW = { height: 800, width: 1280 };
  const GLYPHS: NativeTextGlyphs = {
    height: 80,
    inkBottomPx: 60,
    lineHeightPx: 40,
    originX: 11,
    originY: 4,
    url: 'data:image/png;base64,AA',
    width: 300,
  };

  /** A controllable renderer: records every request, answers the given glyphs. */
  function fakeRenderer(answer: NativeTextGlyphs | null): {
    render: NativeTextRenderFn;
    requests: NativeTextRequest[];
  } {
    const requests: NativeTextRequest[] = [];

    return { render: (request) => (requests.push(request), answer), requests };
  }

  const renderNative = (
    store: GameTextStore,
    answer: NativeTextGlyphs | null,
  ): { markup: string; requests: NativeTextRequest[] } => {
    const fake = fakeRenderer(answer);
    const markup = renderToStaticMarkup(
      createElement(GameTextOverlay, {
        entries: store.visible(0),
        fonts: FONTS,
        nativeTextRenderer: fake.render,
        viewport: VIEW,
      }),
    );

    return { markup, requests: fake.requests };
  };

  describe('negative cases', () => {
    it('keeps the web-font slots when the renderer cannot draw the entry (null answer)', () => {
      const { markup, requests } = renderNative(shown(3, 'plain'), null);
      expect(requests).toHaveLength(1);
      expect(markup).not.toContain('<img');
      expect(markup).toContain('inline-block'); // the web slot spans
    });

    it('never stretches the bitmap: the native branch has no room cap and overflows like the client', () => {
      const { markup } = renderNative(shown(1, 'x'), GLYPHS);
      expect(markup).not.toContain('scaleX');
    });
  });

  describe('positive cases', () => {
    it('renders a centred top style (6) as one bitmap with the native metrics in the request', () => {
      const { markup, requests } = renderNative(shown(6, 'Top banner'), GLYPHS);
      expect(requests).toEqual([
        expect.objectContaining({
          align: 'center',
          colorRgb: 0xaccbf1,
          dropRgb: 0,
          edge: 2,
          letterX: 1,
          letterY: 1.8,
          shadow: 0,
          style: 3, // PRICEDOWN per the GameText style-6 native call
        }),
      ]);
      expect(markup).toContain('<img');
      expect(markup).toContain('src="data:image/png;base64,AA"');
      expect(markup).toContain('left:50.000%'); // the centre anchor at x 320 (no translateX: the bitmap self-positions)
      expect(markup).toContain('top:13.393%'); // y 60 of 448
      expect(markup).toContain('left:-11px'); // the bitmap's alignment + outline margin
      expect(markup).toContain('top:-4px'); // the bitmap's top margin above the ink
    });

    it('anchors a bottom-right style (1) by its ink bottom and right text edge', () => {
      const { markup, requests } = renderNative(shown(1, 'Mission Title'), GLYPHS);
      expect(requests[0]).toMatchObject({ align: 'right', letterX: 1, letterY: 1.3, style: 3 });
      expect(markup).toContain('right:3.125%'); // x 620: the ink's right edge anchors there
      expect(markup).toContain('bottom:25.670%'); // y 115 above the bottom
      // The ink bottom sits ON the anchor: top = inkBottomPx − height = −20.
      expect(markup).toContain('top:-20px');
    });
  });
});
