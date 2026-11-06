// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { TextdrawView } from './textdraw-model';
import type { TextdrawCreate } from './types';

import { buildView } from './textdraw-model';
import { TextdrawLayer, type TextdrawSource } from './textdraw-layer';
import { TextdrawOverlay } from './textdraw-overlay';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const VIEWPORT = { height: 448, width: 640 };

function draw(id: number, overrides: Partial<TextdrawCreate> = {}): TextdrawCreate {
  return {
    Alignment: 0,
    BackgroundColour: { a: 255, b: 0, g: 0, r: 0 },
    BoxColour: { a: 0, b: 0, g: 0, r: 0 },
    Color1: -1,
    Color2: -1,
    LetterColour: { a: 255, b: 255, g: 255, r: 255 },
    LetterSize: { x: 0.5, y: 1 },
    Model: 0,
    Outline: 0,
    PlayerTextDraw: false,
    Position: { x: 10 * id, y: 10 * id },
    Proportional: true,
    Rotation: { x: 0, y: 0, z: 0 },
    Selectable: false,
    Shadow: 0,
    Style: 4,
    Text: `txd:sprite${id}`,
    TextDrawID: id,
    TextSize: { x: 40, y: 20 },
    UseBox: false,
    Zoom: 1,
    ...overrides,
  };
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** A sprite resolver that counts how often each draw is rendered (the resolver runs inside the item render). */
function countingResolver(): { calls: Map<string, number>; resolver: (view: TextdrawView) => null | string } {
  const calls = new Map<string, number>();

  return {
    calls,
    resolver: (view) => {
      calls.set(view.key, (calls.get(view.key) ?? 0) + 1);

      return `url(data:${view.key})`;
    },
  };
}

function render(props: Partial<Parameters<typeof TextdrawOverlay>[0]> & { draws: readonly TextdrawView[] }): void {
  act(() => {
    root.render(createElement(TextdrawOverlay, { viewport: VIEWPORT, ...props }));
  });
}

describe('TextdrawOverlay item render skipping', () => {
  describe('negative cases', () => {
    it('without imagesVersion every item renders on every render (the pure-view contract is unchanged)', () => {
      const { calls, resolver } = countingResolver();
      const draws = [buildView(draw(1)), buildView(draw(2))];
      render({ draws, spriteResolver: resolver });
      render({ draws, spriteResolver: resolver });
      render({ draws, spriteResolver: resolver });
      expect(calls.get('g1')).toBe(3);
      expect(calls.get('g2')).toBe(3);
    });

    it('re-renders every item when the host bumps imagesVersion (an async image became ready)', () => {
      const { calls, resolver } = countingResolver();
      const draws = [buildView(draw(1)), buildView(draw(2))];
      render({ draws, imagesVersion: 0, spriteResolver: resolver });
      render({ draws, imagesVersion: 1, spriteResolver: resolver });
      expect(calls.get('g1')).toBe(2);
      expect(calls.get('g2')).toBe(2);
    });

    it('re-renders all items when the viewport size changes, and when the resolver is another function', () => {
      const first = countingResolver();
      const draws = [buildView(draw(1)), buildView(draw(2))];
      render({ draws, imagesVersion: 0, spriteResolver: first.resolver });
      render({ draws, imagesVersion: 0, spriteResolver: first.resolver, viewport: { height: 896, width: 1280 } });
      expect(first.calls.get('g1')).toBe(2);
      const second = countingResolver();
      render({ draws, imagesVersion: 0, spriteResolver: second.resolver, viewport: { height: 896, width: 1280 } });
      expect(second.calls.get('g1')).toBe(1);
      expect(second.calls.get('g2')).toBe(1);
    });

    it('a replaced view re-renders (new text appears) while its neighbours are skipped', () => {
      const { calls, resolver } = countingResolver();
      const text = buildView(draw(3, { Style: 1, Text: 'score 1' }));
      const draws = [buildView(draw(1)), buildView(draw(2)), text];
      render({ draws, imagesVersion: 0, spriteResolver: resolver });
      expect(host.textContent).toContain('score 1');
      render({ draws: [draws[0], draws[1], buildView(draw(3, { Style: 1, Text: 'score 2' }))], imagesVersion: 0, spriteResolver: resolver });
      expect(host.textContent).toContain('score 2');
      expect(host.textContent).not.toContain('score 1');
      expect(calls.get('g1')).toBe(1);
      expect(calls.get('g2')).toBe(1);
    });
  });

  describe('positive cases', () => {
    it('skips unchanged items when the parent re-renders with the same views, viewport size and seams', () => {
      const { calls, resolver } = countingResolver();
      const draws = [buildView(draw(1)), buildView(draw(2))];
      render({ draws, imagesVersion: 0, spriteResolver: resolver });
      render({ draws: [...draws], imagesVersion: 0, spriteResolver: resolver, viewport: { ...VIEWPORT } });
      render({ draws: [...draws], imagesVersion: 0, spriteResolver: resolver });
      expect(calls.get('g1')).toBe(1);
      expect(calls.get('g2')).toBe(1);
      expect(host.querySelectorAll('div[style*="background-image"]').length).toBe(2);
    });

    it('measures a text line once while the view is unchanged, however many renders follow', () => {
      let measured = 0;
      const textMeasurer = (text: string): number => {
        measured++;

        return text.length * 6;
      };
      const draws = [buildView(draw(1, { Style: 1, Text: 'Next' }))];
      render({ draws, imagesVersion: 0, textMeasurer });
      const first = measured;
      expect(first).toBeGreaterThan(0);
      render({ draws, imagesVersion: 0, textMeasurer });
      render({ draws, imagesVersion: 0, textMeasurer });
      expect(measured).toBe(first);
    });
  });
});

describe('TextdrawLayer render skipping', () => {
  function layerSource(): { emit: (event: Parameters<Parameters<TextdrawSource['onTextdraw']>[0]>[0]) => void; source: TextdrawSource } {
    let callback: Parameters<TextdrawSource['onTextdraw']>[0] = () => undefined;

    return {
      emit: (event) => act(() => callback(event)),
      source: {
        onTextdraw: (cb) => {
          callback = cb;

          return () => undefined;
        },
        status: () => ({ connection: 'online' }),
      },
    };
  }

  describe('negative cases', () => {
    it('an async resolver that finishes still repaints EVERY sprite (the notification bumps imagesVersion)', () => {
      const { emit, source } = layerSource();
      let ready = false;
      let notify: () => void = () => undefined;
      const calls = new Map<string, number>();
      const resolver = Object.assign(
        (view: TextdrawView): null | string => {
          calls.set(view.key, (calls.get(view.key) ?? 0) + 1);

          return ready ? `url(data:${view.key})` : null;
        },
        { subscribe: (cb: () => void) => { notify = cb; return () => undefined; } },
      );
      act(() => root.render(createElement(TextdrawLayer, { source, spriteResolver: resolver, viewport: VIEWPORT })));
      emit({ data: draw(1), type: 'show' });
      emit({ data: draw(2), type: 'show' });
      expect(host.querySelectorAll('div[style*="background-image"]').length).toBe(0);
      ready = true;
      act(() => notify());
      expect(host.querySelectorAll('div[style*="background-image"]').length).toBe(2);
    });
  });

  describe('positive cases', () => {
    it('one textdraw updating does not re-run the sprite resolver for the other textdraws', () => {
      const { emit, source } = layerSource();
      const { calls, resolver } = countingResolver();
      act(() => root.render(createElement(TextdrawLayer, { source, spriteResolver: resolver, viewport: VIEWPORT })));
      emit({ data: draw(1), type: 'show' });
      emit({ data: draw(2), type: 'show' });
      emit({ data: draw(3, { Style: 1, Text: 'tick 0' }), type: 'show' });
      const afterShow = { g1: calls.get('g1'), g2: calls.get('g2') };
      for (let i = 1; i <= 20; i++) {
        emit({ data: { ...draw(3), Text: `tick ${i}` } as TextdrawCreate, type: 'setString' });
      }
      expect(host.textContent).toContain('tick 20');
      expect({ g1: calls.get('g1'), g2: calls.get('g2') }).toEqual(afterShow);
    });
  });
});
