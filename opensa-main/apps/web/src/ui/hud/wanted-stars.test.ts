import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { WANTED_LEVEL_MAX, WantedStars } from './wanted-stars';

function litCount(markup: string): number {
  return markup.split('color:#e1e1e1').length - 1;
}

function render(level: number): string {
  return renderToStaticMarkup(
    createElement(WantedStars, { level, style: { position: 'absolute', right: 16, top: 100 } }),
  );
}

describe('WantedStars', () => {
  describe('negative cases', () => {
    it('renders nothing at level 0 or below', () => {
      expect(render(0)).toBe('');
      expect(render(-2)).toBe('');
    });

    it('clamps levels above six to six lit stars', () => {
      const markup = render(9);
      expect(litCount(markup)).toBe(WANTED_LEVEL_MAX);
      expect(markup.split('★').length - 1).toBe(WANTED_LEVEL_MAX);
    });
  });

  describe('positive cases', () => {
    it('lights the earned stars and dims the rest, six slots in total', () => {
      const markup = render(3);
      expect(markup.split('★').length - 1).toBe(WANTED_LEVEL_MAX);
      expect(litCount(markup)).toBe(3);
      expect(markup.split('rgba(0, 0, 0, 0.45)').length - 1).toBe(3);
    });

    it('takes its placement from the style prop', () => {
      const markup = render(1);
      expect(markup).toContain('right:16px');
      expect(markup).toContain('top:100px');
      expect(markup).toContain('position:absolute');
    });

    it('takes a placement class so the HUD can anchor it in native units', () => {
      const markup = renderToStaticMarkup(
        createElement(WantedStars, { className: 'sa-hud-stars', level: 2, style: {} }),
      );
      expect(markup).toContain('class="sa-hud-stars"');
    });

    it('exposes the current wanted level for accessible and geometric HUD checks', () => {
      expect(render(3)).toContain('aria-label="Wanted level 3"');
      expect(render(3)).toContain('data-testid="wanted-stars"');
      expect(render(3)).toContain('data-level="3"');
    });
  });
});
