// @vitest-environment jsdom
import type { TextdrawEvent } from '@samp-web/client/samp-session.js';

import { createElement, StrictMode, useState } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TextdrawSource } from './textdraw-layer';

import { createModelPreviewResolver } from './model-preview';
import { createSpriteResolver, type SpriteTxd } from './sprite-resolver';
import { viewOf } from './test-draws';
import { TextdrawLayer } from './textdraw-layer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

function sourceWith(...events: TextdrawEvent[]): TextdrawSource {
  return {
    onTextdraw: (cb) => {
      queueMicrotask(() => events.forEach(cb));

      return () => undefined;
    },
    status: () => ({ connection: 'online' }),
  };
}

const show = (overrides: Parameters<typeof viewOf>[0]): TextdrawEvent => ({
  data: viewOf(overrides).draw,
  type: 'show',
});

describe('TextdrawLayer with async resolvers (React)', () => {
  let errors: unknown[][];
  let restore: () => void = () => undefined;
  let host: HTMLDivElement;

  beforeEach(() => {
    errors = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });
    restore = (): void => spy.mockRestore();
    host = document.createElement('div');
    document.body.append(host);
  });

  afterEach(() => {
    restore();
    host.remove();
  });

  const reactErrors = (): string[] =>
    errors
      .map((args) => args.map((arg) => (typeof arg === 'string' ? arg : '')).join(' '))
      .filter((text) => /Cannot update a component|while rendering/.test(text));

  describe('negative cases', () => {
    it('does not run a TXD loader (whose asset layer reports progress to the app) during render', async () => {
      let reportProgress: (n: number) => void = () => undefined;
      const loadTxd = vi.fn((): Promise<null | SpriteTxd> => {
        reportProgress(Math.random()); // what fs.ensure's status callback does synchronously

        return new Promise(() => undefined);
      });
      const sprite = createSpriteResolver({ encode: () => null, loadTxd });
      function App() {
        const [, setProgress] = useState(0);
        reportProgress = setProgress;

        return createElement(TextdrawLayer, {
          source: sourceWith(show({ Style: 4, Text: 'ld_pool:ball' })),
          spriteResolver: sprite,
          viewport: { height: 448, width: 640 },
        });
      }
      const root = createRoot(host);
      await act(async () => {
        root.render(createElement(StrictMode, null, createElement(App)));
        await flush();
      });

      expect(reactErrors()).toEqual([]);
      expect(loadTxd).toHaveBeenCalledTimes(1); // still loads, just not inside render
      root.unmount();
    });

    it('does not load models or call the renderer during render either', async () => {
      let reportProgress: (n: number) => void = () => undefined;
      const loadModel = vi.fn(() => {
        reportProgress(Math.random());

        return Promise.resolve(null);
      });
      const preview = createModelPreviewResolver({
        createRenderer: () => ({ dispose: () => undefined, render: () => null }),
        loadModel,
      });
      function App() {
        const [, setProgress] = useState(0);
        reportProgress = setProgress;

        return createElement(TextdrawLayer, {
          modelPreviewResolver: preview,
          source: sourceWith(show({ Model: 7, Style: 5, TextSize: { x: 44, y: 41 } })),
          viewport: { height: 448, width: 640 },
        });
      }
      const root = createRoot(host);
      await act(async () => {
        root.render(createElement(StrictMode, null, createElement(App)));
        await new Promise((resolve) => setTimeout(resolve, 60));
      });

      expect(reactErrors()).toEqual([]);
      root.unmount();
      preview.dispose();
    });
  });

  describe('positive cases', () => {
    it('re-renders once the async sprite finishes loading and then draws the image', async () => {
      const pixel = { height: 1, pixels: new Uint8ClampedArray([9, 9, 9, 255]), width: 1 };
      const sprite = createSpriteResolver({
        encode: () => 'data:image/png;base64,QUJD',
        loadTxd: () => Promise.resolve({ raster: () => pixel }),
      });
      const root = createRoot(host);
      await act(async () => {
        root.render(
          createElement(TextdrawLayer, {
            source: sourceWith(show({ Style: 4, Text: 'ld_pool:ball' })),
            spriteResolver: sprite,
            viewport: { height: 448, width: 640 },
          }),
        );
        await flush();
      });
      for (let i = 0; i < 3; i += 1) {
        await act(async () => {
          await flush();
        });
      }

      expect(host.innerHTML).toContain('data:image/png;base64,QUJD');
      expect(host.innerHTML).not.toContain('ld_pool');
      expect(reactErrors()).toEqual([]);
      root.unmount();
    });
  });
});
