// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { NativeTextGlyphs } from './native-text-render';
import type { TextdrawCreate } from './types';

import { solidSpriteResolver } from './solid-sprites';
import { TextdrawStore, type TextdrawView } from './textdraw-model';
import { TextdrawOverlay } from './textdraw-overlay';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** 640×448: the design grid is the viewport (scale 1). */
const NATIVE = { height: 448, width: 640 };

function draw(overrides: Partial<TextdrawCreate> = {}): TextdrawCreate {
  return {
    Alignment: 0,
    BackgroundColour: { a: 0xff, b: 0, g: 0, r: 0 },
    BoxColour: { a: 0x80, b: 0x10, g: 0x20, r: 0x30 },
    Color1: -1,
    Color2: -1,
    LetterColour: { a: 0xff, b: 0xff, g: 0xff, r: 0xff },
    LetterSize: { x: 0.5, y: 1 },
    Model: 0,
    Outline: 0,
    PlayerTextDraw: false,
    Position: { x: 100, y: 200 },
    Proportional: true,
    Rotation: { x: 0, y: 0, z: 0 },
    Selectable: false,
    Shadow: 0,
    Style: 1,
    Text: 'plain',
    TextDrawID: 1,
    TextSize: { x: 300, y: 50 },
    UseBox: false,
    Zoom: 1,
    ...overrides,
  };
}

function render(draws: readonly TextdrawView[], viewport = NATIVE): string {
  return renderToStaticMarkup(createElement(TextdrawOverlay, { draws, viewport }));
}
function renderFit(draws: readonly TextdrawView[], measure: (text: string) => number, viewport = NATIVE): string {
  return renderToStaticMarkup(createElement(TextdrawOverlay, { draws, textMeasurer: measure, viewport }));
}

describe('TextdrawOverlay', () => {
  describe('negative cases', () => {
    it('renders an empty layer for an empty snapshot', () => {
      const markup = render([]);

      expect(markup).toBe(
        '<div style="inset:0;overflow:hidden;pointer-events:none;position:absolute;user-select:none"></div>',
      );
    });

    it('keeps the dashed placeholder when the resolver returns null for a sprite', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Style: 4, Text: 'ld_dual:dualgun', TextSize: { x: 60, y: 30 } }));

      const markup = renderToStaticMarkup(
        createElement(TextdrawOverlay, {
          draws: store.snapshot(),
          spriteResolver: solidSpriteResolver,
          viewport: NATIVE,
        }),
      );

      expect(markup).toContain('dashed');
      expect(markup).toContain('ld_dual:dualgun');
    });

    it('keeps the "Model N" placeholder when the preview resolver returns null', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Model: 411, Style: 5, TextSize: { x: 60, y: 60 } }));

      const markup = renderToStaticMarkup(
        createElement(TextdrawOverlay, {
          draws: store.snapshot(),
          modelPreviewResolver: (): null => null,
          viewport: NATIVE,
        }),
      );

      expect(markup).toContain('>Model 411<');
    });

    it('does not feed a style-5 draw to the sprite resolver (or a sprite to the preview one)', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Model: 411, Style: 5, TextDrawID: 1, TextSize: { x: 60, y: 60 } }));
      store.create(draw({ Style: 4, Text: 'ld_dual:dualgun', TextDrawID: 2, TextSize: { x: 60, y: 30 } }));

      const markup = renderToStaticMarkup(
        createElement(TextdrawOverlay, {
          draws: store.snapshot(),
          modelPreviewResolver: (view): null | string => (view.draw.Style === 5 ? null : 'url(wrong-preview)'),
          spriteResolver: (view): null | string => (view.draw.Style === 4 ? null : 'url(wrong-sprite)'),
          viewport: NATIVE,
        }),
      );

      expect(markup).not.toContain('url(wrong-');
    });

    it('draws no shadow when an outline is set: the outline replaces it (CHud::DrawScriptText)', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Outline: 1, Shadow: 2 }));

      const markup = render(store.snapshot());

      expect(markup).toContain('-webkit-text-stroke-width');
      expect(markup).not.toContain('text-shadow');
    });

    it('does not use the bold sans stack for styles 0, 2 and 3 (only style 1 is bold)', () => {
      for (const style of [0, 2, 3]) {
        const store = new TextdrawStore({ now: null });
        store.create(draw({ Style: style }));

        const markup = render(store.snapshot());

        expect(markup).not.toContain('Arial Black"');
        expect(markup).not.toContain('font-weight:bold');
      }
    });

    it('does not stretch or fix-width lines without a measurer (deterministic default)', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Text: 'plain' }));

      const markup = render(store.snapshot());

      expect(markup).not.toContain('scaleX(');
      expect(markup).not.toMatch(/white-space:pre;width:[\d.]+px/);
    });

    it('left-aligns every fixed-width slot, so a centred textdraw whose web text is narrower than its native slot is not shifted right', () => {
      // RevolutionX race text (run 5, id 1126): CENTER alignment, three lines of native width 121 / 188 / 210 px at 1280 px.
      const store = new TextdrawStore({ now: null });
      store.create(
        draw({
          Alignment: 4,
          LetterSize: { x: 0.219, y: 0.899 },
          Position: { x: 570, y: 99 },
          Style: 2,
          Text: '[]Race (GR10)~n~Type /join to join!~n~Starting in 40 seconds',
          TextSize: { x: 0, y: 138 },
        }),
      );

      const markup = renderFit(store.snapshot(), (text) => text.length * 6, { height: 800, width: 1280 }); // web face narrower than native
      const slots = markup.match(/<span style="[^"]*width:[\d.]+px[^"]*">/g) ?? [];

      expect(slots).toHaveLength(3);
      for (const slot of slots) {
        expect(slot).toContain('text-align:left');
      }
      expect(markup).toContain('scaleX(1.'); // stretched up from the slot's left edge
    });

    it('draws nothing for a LetterSize.x 0 draw (the SA-MP invisible-text pattern) while a visible one still renders', () => {
      // PRICEDOWN "!" has an advance (m_propValues[208] reads m_spaceValue per the tFontData layout), so a
      // genuinely zero-width line needs LetterSize.x 0 — every line of that draw is empty, not just one.
      const store = new TextdrawStore({ now: null });
      store.create(draw({ LetterSize: { x: 0, y: 1 }, Style: 3, Text: 'invisible', TextDrawID: 1 }));
      store.create(draw({ Style: 1, Text: 'hi', TextDrawID: 2 }));

      const markup = render(store.snapshot());

      expect(markup).not.toContain('>invisible<');
      expect(markup).toContain('>hi<');
    });

    it('draws no box element for unboxed text', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Text: 'plain' }));

      expect(render(store.snapshot())).not.toContain('rgba(48, 32, 16');
    });

    it('skips textdraws anchored fully off-screen', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Position: { x: 700, y: 240 }, Text: 'offscreen' }));

      expect(render(store.snapshot())).not.toContain('offscreen');
    });

    it('does not call the native renderer during render (its first call is the warm-up effect, not a render pass)', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Text: 'plain' }));
      const native = vi.fn((): null => null);

      // Static rendering runs no effects, so a call here means the render pass
      // still reaches the renderer — whose lazy atlas kick emits app state
      // (fs-ensure progress) mid-render (the "Cannot update a component
      // (App)…" dev error the warm-up gate exists for).
      renderToStaticMarkup(
        createElement(TextdrawOverlay, {
          draws: store.snapshot(),
          nativeTextRenderer: native,
          viewport: NATIVE,
        }),
      );

      expect(native).not.toHaveBeenCalled();
    });
  });

  describe('positive cases', () => {
    it('renders text at the scaled design-grid position', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Position: { x: 320, y: 240 }, Text: 'hello' }));

      const markup = render(store.snapshot());

      expect(markup).toContain('hello');
      expect(markup).toContain('left:320px');
      expect(markup).toContain('top:240px');
      expect(markup).toContain('font-size:10px'); // LetterSize.y 1.0 × 10 design px × 1.0 scale
      expect(markup).toContain('line-height:9px'); // CFont::GetHeight: 9 per letter-height unit
    });

    it('renders colour runs as spans, newlines as breaks', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Text: '~r~red~n~line2' }));

      const markup = render(store.snapshot());

      expect(markup).toContain('<br'); // the ~n~
      expect(markup).toContain('red');
      expect(markup).toContain('line2');
      expect(markup).toContain('rgba(156, 22, 52, 1.000)'); // the ~r~ palette entry
    });

    it('keeps the letter colour on un-embedded text and the box rect separate', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Text: 'boxed', UseBox: true }));

      const markup = render(store.snapshot());

      expect(markup).toContain('rgba(48, 32, 16, 0.502)'); // BoxColour {30,20,16,0x80}
      expect(markup).toContain('rgba(255, 255, 255, 1.000)'); // LetterColour
    });

    it('renders a shadow from BackgroundColour at the wire size', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Shadow: 1 }));

      const markup = render(store.snapshot());

      expect(markup).toContain('text-shadow:1px 1px 0 rgba(0, 0, 0, 1.000)');
      expect(markup).not.toContain('-webkit-text-stroke');
    });

    it('renders an outline from BackgroundColour at the wire size', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Outline: 1 }));

      const markup = render(store.snapshot());

      expect(markup).toContain('-webkit-text-stroke-color:rgba(0, 0, 0, 1.000)');
      expect(markup).toContain('-webkit-text-stroke-width:1px');
    });

    it('maps native font styles 0-3 to their own stacks (GOTHIC serif, SUBTITLES bold, MENU narrow, PRICEDOWN heavy)', () => {
      const stackOf = (style: number): string => {
        const store = new TextdrawStore({ now: null });
        store.create(draw({ Style: style }));

        return render(store.snapshot());
      };

      expect(stackOf(0)).toContain('Georgia');
      expect(stackOf(1)).toContain('Arial Black');
      expect(stackOf(1)).toContain('font-weight:bold');
      expect(stackOf(2)).toContain('Arial Narrow');
      expect(stackOf(3)).toContain('Impact');
    });

    it('places the box at the GetTextRect rect behind the text (x-4, y-4, 4 px pad, 9 px line pitch)', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Position: { x: 100, y: 200 }, Text: 'boxed', TextSize: { x: 300, y: 50 }, UseBox: true }));

      const markup = render(store.snapshot());

      expect(markup).toContain('height:17px;left:96px;position:absolute;top:196px;width:208px');
      expect(markup).toContain('left:100px'); // the label itself is NOT shifted
      expect(markup).toContain('top:200px');
    });

    it('pins the anchor per alignment', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Alignment: 4, Text: 'centered' })); // wire center code (open.mp)

      expect(render(store.snapshot())).toContain('transform:translateX(-50%)');
    });

    it('maps ~k~ tokens to visible opaque placeholders', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Text: 'press ~k~~VEHICLE_ENTER_EXIT~' }));

      expect(render(store.snapshot())).toContain('[VEHICLE_ENTER_EXIT]');
    });

    it('renders a style-4 sprite as a placeholder frame carrying the txd:texture name', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Style: 4, Text: 'ld_dual:dualgun', TextSize: { x: 60, y: 30 } }));

      const markup = render(store.snapshot());

      expect(markup).toContain('ld_dual:dualgun');
      expect(markup).toContain('width:60px');
      expect(markup).toContain('height:30px');
    });

    it('uses the spriteResolver seam when it returns an image', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Style: 4, Text: 'ld_dual:dualgun', TextSize: { x: 60, y: 30 } }));
      const draws = store.snapshot();

      const markup = renderToStaticMarkup(
        createElement(TextdrawOverlay, {
          draws,
          spriteResolver: (): string => 'url(atlas.png#dualgun)',
          viewport: NATIVE,
        }),
      );

      expect(markup).toContain('background-image:url(atlas.png#dualgun)');
      expect(markup).not.toContain('ld_dual:dualgun'); // placeholder text replaced
    });

    it('renders a resolved flat sprite bare: tinted, sized, no dashed frame or text', () => {
      const store = new TextdrawStore({ now: null });
      store.create(
        draw({
          LetterColour: { a: 0x80, b: 0, g: 0, r: 0xff },
          Position: { x: 100, y: 50 },
          Style: 4,
          Text: 'ld_spac:white',
          TextSize: { x: 60, y: 30 },
        }),
      );

      const markup = renderToStaticMarkup(
        createElement(TextdrawOverlay, {
          draws: store.snapshot(),
          spriteResolver: solidSpriteResolver,
          viewport: NATIVE,
        }),
      );

      expect(markup).toContain('background-image:linear-gradient(rgba(255, 0, 0, 0.502), rgba(255, 0, 0, 0.502))');
      expect(markup).toContain('width:60px');
      expect(markup).toContain('height:30px');
      expect(markup).toContain('left:100px');
      expect(markup).toContain('top:50px');
      expect(markup).not.toContain('dashed');
      expect(markup).not.toContain('ld_spac:white');
    });

    it('renders a style-5 model preview placeholder with the model id only (no zoom debug text)', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Model: 411, Style: 5, TextSize: { x: 60, y: 60 }, Zoom: 1.5 }));

      const markup = render(store.snapshot());

      expect(markup).toContain('>Model 411<');
      expect(markup).not.toContain('zoom');
    });

    it('renders a style-5 frame bare when the preview resolver returns an image', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Model: 411, Style: 5, TextSize: { x: 60, y: 60 } }));

      const markup = renderToStaticMarkup(
        createElement(TextdrawOverlay, {
          draws: store.snapshot(),
          modelPreviewResolver: (view): string => `url(preview-${view.draw.Model}.png)`,
          viewport: NATIVE,
        }),
      );

      expect(markup).toContain('background-image:url(preview-411.png)');
      expect(markup).not.toContain('dashed');
      expect(markup).not.toContain('Model 411');
    });

    it('switches to the monospace stack for non-proportional textdraws', () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Proportional: false }));

      expect(render(store.snapshot())).toContain('Courier New');
    });

    it('warms the renderer in its effect, then arms items so the native bitmap renders', async () => {
      const store = new TextdrawStore({ now: null });
      store.create(draw({ Text: 'plain' }));
      const glyphs: NativeTextGlyphs = {
        height: 10,
        inkBottomPx: 9,
        lineHeightPx: 9,
        originX: 0,
        originY: 0,
        url: 'data:image/png;base64,',
        width: 20,
      };
      const native = vi.fn((): NativeTextGlyphs | null => glyphs);
      const container = document.createElement('div');
      document.body.append(container);

      try {
        await act(async () => {
          createRoot(container).render(
            createElement(TextdrawOverlay, {
              draws: store.snapshot(),
              nativeTextRenderer: native,
              viewport: NATIVE,
            }),
          );
          await Promise.resolve(); // flush the warm-up effect
        });

        expect(native).toHaveBeenCalled(); // the warm-up effect ran outside the render pass
        expect(container.querySelector('img')).not.toBeNull(); // armed items render the answered bitmap
      } finally {
        container.remove();
      }
    });
  });
});
