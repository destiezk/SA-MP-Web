import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { TextdrawView } from './textdraw-model';

import { solidOrHiddenSpriteResolver } from './solid-sprites';
import { HIDDEN_IMAGE } from './sprite-resolver';
import { modelView, spriteView } from './test-draws';
import { type ModelPreviewResolver, type SpriteResolver, TextdrawOverlay } from './textdraw-overlay';

const NATIVE = { height: 448, width: 640 };

function render(view: TextdrawView, resolvers: { model?: ModelPreviewResolver; sprite?: SpriteResolver } = {}): string {
  return renderToStaticMarkup(
    createElement(TextdrawOverlay, {
      draws: [view],
      modelPreviewResolver: resolvers.model ?? null,
      spriteResolver: resolvers.sprite ?? null,
      viewport: NATIVE,
    }),
  );
}

describe('overlay images (style 4 / 5 with an async resolver)', () => {
  describe('negative cases', () => {
    it('never prints the txd:texture name when the resolver says "nothing yet" (raw Stunt Earth Back/Next sprite)', () => {
      const view = spriteView('ld_plan:tvbase', { a: 255, b: 0, g: 0, r: 0 });
      const markup = render(view, { sprite: () => HIDDEN_IMAGE });

      expect(markup).not.toContain('ld_plan');
      expect(markup).not.toContain('tvbase');
      expect(markup).not.toContain('dashed');
      expect(markup).toContain('background-image:none');
    });

    it('never prints "Model N" while a preview is pending, but keeps the tile backdrop', () => {
      const view = modelView({ BackgroundColour: { a: 150, b: 59, g: 59, r: 59 }, Model: 21 });
      const markup = render(view, { model: () => HIDDEN_IMAGE });

      expect(markup).not.toContain('Model 21');
      expect(markup).not.toContain('dashed');
      expect(markup).toContain('background-color:rgba(59, 59, 59, 0.588)');
    });

    it('keeps the dev placeholder only when NO resolver is passed (null)', () => {
      expect(render(spriteView('ld_pool:ball'))).toContain('ld_pool:ball');
    });

    it('does not paint a backdrop colour behind sprites', () => {
      const view = spriteView('ld_pool:ball');

      expect(render(view, { sprite: () => HIDDEN_IMAGE })).not.toContain('background-color');
    });

    it('the layer default hides unknown sprites instead of showing their name', () => {
      const markup = render(spriteView('LD_BEAT:up'), { sprite: solidOrHiddenSpriteResolver });

      expect(markup).not.toContain('LD_BEAT');
      expect(markup).toContain('background-image:none');
    });
  });

  describe('positive cases', () => {
    it('draws a resolved sprite image stretched over the TextSize frame', () => {
      const view = spriteView('ld_beat:down');
      const markup = render(view, { sprite: () => 'url("data:image/png;base64,AAAA")' });

      expect(markup).toContain('background-image:url(&quot;data:image/png;base64,AAAA&quot;)');
      expect(markup).toContain('background-size:100% 100%');
      expect(markup).toContain('width:50px');
    });

    it('puts a resolved model preview over the BackgroundColour backdrop (transparent preview bg stays transparent)', () => {
      const tile = modelView({ BackgroundColour: { a: 0, b: 225, g: 105, r: 65 }, Model: 560 });
      const markup = render(tile, { model: () => 'url(p.png)' });

      expect(markup).toContain('background-image:url(p.png)');
      expect(markup).toContain('background-color:rgba(65, 105, 225, 0.000)');
    });

    it('keeps the flat sprite fast path for the layer default', () => {
      const markup = render(spriteView('LD_SPAC:white', { a: 255, b: 0, g: 0, r: 255 }), {
        sprite: solidOrHiddenSpriteResolver,
      });

      expect(markup).toContain('linear-gradient(rgba(255, 0, 0, 1.000), rgba(255, 0, 0, 1.000))');
    });
  });
});
