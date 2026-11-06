import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('shell.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Declarations of every rule whose selector list contains `selector` exactly (comma separated). */
function declarationsOf(selector: string): string[] {
  const blocks: string[] = [];
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1].split(',').map((entry) => entry.trim());
    if (selectors.includes(selector)) blocks.push(match[2]);
  }

  return blocks;
}

describe('shell.css keyboard focus and sizing guards', () => {
  describe('negative cases', () => {
    it('never removes an outline without a replacement (no `outline: none` / `outline: 0` anywhere)', () => {
      expect(css).not.toMatch(/outline\s*:\s*(none|0)\b/);
    });

    it.each(['.sa-menu__item', '.sa-capture', '.sa-fullscreen-btn'])(
      '%s has no :focus-visible rule that relies on a text colour change alone',
      (base) => {
        const rules = declarationsOf(`${base}:focus-visible`);
        expect(rules.length).toBeGreaterThan(0);
        expect(rules.some((rule) => /outline\s*:\s*var\(--sa-focus-ring\)/.test(rule))).toBe(true);
      },
    );

    it('does not size the panel with 100vh alone (mobile toolbar overflow)', () => {
      const panel = declarationsOf('.sa-panel').join(';');
      expect(panel).toContain('100dvh');
      expect(panel.indexOf('100vh')).toBeGreaterThanOrEqual(0);
      expect(panel.indexOf('100vh')).toBeLessThan(panel.indexOf('100dvh'));
    });

    it('does not use the 480-line loading bar proportions (6.25vh / 2.0833vh)', () => {
      expect(css).not.toContain('6.25vh');
      expect(css).not.toContain('2.0833vh');
    });
  });

  describe('positive cases', () => {
    it('defines a focus ring that is a real, non-trivial outline in the light-blue selected colour', () => {
      expect(css).toMatch(/--sa-focus-ring:\s*2px solid var\(--sa-menu-selected\)/);
    });

    it('places the loading bar by the native 448 grid: 30/448 up from the bottom, 10/448 tall, 50/640 from the left', () => {
      expect(declarationsOf('.sa-preloader').join(';')).toContain((30 / 4.48).toFixed(4) + 'vh');
      expect(declarationsOf('.sa-preloader').join(';')).toContain('7.8125vw');
      expect(declarationsOf('.sa-progress').join(';')).toContain((10 / 4.48).toFixed(4) + 'vh');
    });

    it('hangs the status line below the bar instead of stacking it under the bar box', () => {
      const status = declarationsOf('.sa-status').join(';');
      expect(status).toMatch(/position:\s*absolute/);
      expect(status).toMatch(/top:\s*100%/);
    });
  });
});
