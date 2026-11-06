import { describe, expect, it } from 'vitest';

import type { FontsDat, NativeAtlas } from './native-font';

import type { NativeTextRequest } from './native-text-render';

import { advanceModeOf, createLazyNativeTextRenderer, flattenLines, type UrlCanvas } from './native-text-render';

/** A 512 px atlas (cell 32 x 40) with solid opaque ink blocks in the listed slots (values = ink width in px). */
function atlasWith(slots: Record<number, number>, size = 512): NativeAtlas {
  const pixels = new Uint8ClampedArray(size * size * 4);
  const cellW = size / 16;
  const cellH = size / 12.8;
  for (const [slotText, inkW] of Object.entries(slots)) {
    const slot = Number(slotText);
    const x0 = (slot % 16) * cellW;
    const y0 = Math.floor(slot / 16) * cellH;
    for (let y = y0; y < Math.min(size, y0 + cellH); y++) {
      for (let x = x0; x < x0 + inkW; x++) {
        pixels.set([255, 255, 255, 255], (y * size + x) * 4);
      }
    }
  }

  return { height: size, pixels, width: size };
}

function datWith(props: Record<number, number>, unprop = 20, spaceChar = 9): FontsDat {
  const prop = Array.from({ length: 208 }, (_, slot) => props[slot] ?? 10);
  const table = { prop, spaceChar, unprop };

  return { tables: [table, table] };
}

/** A controllable deferred for the lazy texture load. */
function deferred(): { promise: Promise<null | ((name: 'font1' | 'font2') => NativeAtlas)>; resolve: (v: null | ((name: 'font1' | 'font2') => NativeAtlas)) => void } {
  let resolve!: (v: null | ((name: 'font1' | 'font2') => NativeAtlas)) => void;
  const promise = new Promise<null | ((name: 'font1' | 'font2') => NativeAtlas)>((res) => {
    resolve = res;
  });

  return { promise, resolve };
}

/** A canvas fake: records the last bitmap and answers a fixed URL per distinct bitmap size + data hash. */
function fakeCanvasFactory(): { canvases: { height: number; width: number }[]; make: (width: number, height: number) => UrlCanvas } {
  const canvases: { height: number; width: number }[] = [];

  return {
    canvases,
    make(width, height) {
      canvases.push({ height, width });

      return {
        getContext: () => ({
          createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: () => undefined,
        }),
        toDataURL: () => `data:image/png;base64,FAKE${canvases.length}`,
      };
    },
  };
}

const A = 0x41 - 0x20; // 'A' in a plain font
const B = 0x42 - 0x20;

/** SUBTITLES-style request over the given lines (viewport = the 640x448 grid, px/unit 1). */
function request(lines: { runs: { color: null | number; kind: 'text'; text: string }[]; width: number }[], over: Partial<NativeTextRequest> = {}): NativeTextRequest {
  return {
    align: 'left',
    alpha: 1,
    colorRgb: 0xffffff,
    dropAlpha: 1,
    dropRgb: 0,
    edge: 0,
    letterX: 1,
    letterY: 2,
    lines,
    proportional: true,
    shadow: 0,
    style: 1,
    viewport: { height: 448, width: 640 },
    ...over,
  };
}

const line = (text: string, color: null | number = null): { runs: { color: null | number; kind: 'text'; text: string }[]; width: number } => ({
  runs: [{ color, kind: 'text', text }],
  width: text.length * 10,
});

describe('flattenLines', () => {
  it('merges adjacent same-colour runs and separates lines with newline runs (never mutating the inputs)', () => {
    const first = { color: null, kind: 'text' as const, text: 'DE' };
    const second = { color: null, kind: 'text' as const, text: 'RBY' };
    const red = { color: 0xff0000, kind: 'text' as const, text: '!' };
    const lines = [{ runs: [first, second, red], width: 6 }];
    const flat = flattenLines(lines);
    expect(flat).toEqual([
      { color: null, kind: 'text', text: 'DERBY' },
      { color: 0xff0000, kind: 'text', text: '!' },
    ]);
    expect(first.text).toBe('DE'); // the layout's run objects stay untouched
    expect(second.text).toBe('RBY');
  });

  it('inserts one newline run between lines and keeps key runs as-is', () => {
    const flat = flattenLines([
      { runs: [{ color: null, kind: 'text', text: 'ONE' }], width: 3 },
      { runs: [{ kind: 'key', name: 'VEHICLE_ENTER_EXIT' }], width: 1 },
    ]);
    expect(flat).toEqual([
      { color: null, kind: 'text', text: 'ONE' },
      { kind: 'newline' },
      { kind: 'key', name: 'VEHICLE_ENTER_EXIT' },
    ]);
  });
});

describe('advanceModeOf', () => {
  it('uses ink-all for the sub-font faces and ink-cyrillic otherwise', () => {
    expect(advanceModeOf(2)).toBe('ink-all');
    expect(advanceModeOf(3)).toBe('ink-all');
    expect(advanceModeOf(0)).toBe('ink-cyrillic');
    expect(advanceModeOf(1)).toBe('ink-cyrillic');
  });
});

describe('createLazyNativeTextRenderer', () => {
  it('answers null and does not load until the first render, then notifies exactly once when ready', async () => {
    const load = deferred();
    const canvases = fakeCanvasFactory();
    const renderer = createLazyNativeTextRenderer({
      dat: datWith({ [A]: 16, [B]: 8 }),
      loadTextures: () => load.promise,
      makeCanvas: canvases.make,
    });
    const events: number[] = [];
    renderer.subscribe(() => events.push(events.length));
    expect(renderer.render(request([line('AB')]))).toBeNull(); // idle: kicks the load, web font
    expect(renderer.render(request([line('AB')]))).toBeNull(); // loading: no second kick
    load.resolve(() => atlasWith({ [A]: 16, [B]: 8 }));
    await load.promise;
    await Promise.resolve(); // the .then chain settles before notify
    expect(events).toEqual([0]); // exactly one notification
    expect(renderer.render(request([line('AB')]))).not.toBeNull();
  });

  it('stays on the web font forever when the atlas cannot be loaded', async () => {
    const load = deferred();
    const renderer = createLazyNativeTextRenderer({
      dat: datWith({}),
      loadTextures: () => load.promise,
      makeCanvas: fakeCanvasFactory().make,
    });
    let notified = 0;
    renderer.subscribe(() => notified++);
    expect(renderer.render(request([line('A')]))).toBeNull();
    load.resolve(null);
    await load.promise;
    await Promise.resolve();
    expect(notified).toBe(1);
    expect(renderer.render(request([line('A')]))).toBeNull();
  });

  it('rejects a load error the same way (failed phase, no throw)', async () => {
    let reject!: (e: Error) => void;
    const promise = new Promise<null>(() => {
      // never resolves normally; rejection wired below
    });
    void reject;
    const renderer = createLazyNativeTextRenderer({
      dat: datWith({}),
      loadTextures: () => Promise.reject(new Error('offline')),
      makeCanvas: fakeCanvasFactory().make,
    });
    expect(renderer.render(request([line('A')]))).toBeNull();
    await Promise.resolve();
    await Promise.resolve();
    expect(renderer.render(request([line('A')]))).toBeNull();
    void promise;
  });

  it('caches by request identity: the same draw answers the same URL without a new canvas', async () => {
    const load = deferred();
    const canvases = fakeCanvasFactory();
    const renderer = createLazyNativeTextRenderer({
      dat: datWith({ [A]: 16 }),
      loadTextures: () => load.promise,
      makeCanvas: canvases.make,
    });
    load.resolve(() => atlasWith({ [A]: 16 }));
    renderer.render(request([line('A')])); // kick
    await load.promise;
    await Promise.resolve();
    const first = renderer.render(request([line('A')]));
    expect(first).not.toBeNull();
    expect(renderer.render(request([line('A')]))).toBe(first); // cache hit, same object
    const bigger = renderer.render(request([line('A')], { letterX: 2 }));
    expect(bigger).not.toBe(first); // different key → re-render
    expect(canvases.canvases.length).toBe(2);
  });

  it('falls back to the web font for a string the atlas cannot draw', async () => {
    const load = deferred();
    const renderer = createLazyNativeTextRenderer({
      dat: datWith({}),
      loadTextures: () => load.promise,
      makeCanvas: fakeCanvasFactory().make,
    });
    load.resolve(() => atlasWith({}));
    renderer.render(request([line('A')])); // kick
    await load.promise;
    await Promise.resolve();
    expect(renderer.render(request([line('日')]))).toBeNull(); // no glyph: web font
  });

  it('renders digits in the sub-font styles through the wrapped slot rows (regression: the old negative index)', async () => {
    const load = deferred();
    const renderer = createLazyNativeTextRenderer({
      // Pricedown digits live at slots 144-153 via the uint8 wrap of `letterId - 128`.
      dat: datWith(Object.fromEntries(Array.from({ length: 10 }, (_, d) => [144 + d, 20]))),
      loadTextures: () => load.promise,
      makeCanvas: fakeCanvasFactory().make,
    });
    load.resolve(() => atlasWith(Object.fromEntries(Array.from({ length: 10 }, (_, d) => [144 + d, 16]))));
    renderer.render(request([line('0')])); // kick
    await load.promise;
    await Promise.resolve();
    const glyphs = renderer.render(request([line('0123456789')], { style: 3 }));
    expect(glyphs).not.toBeNull();
    expect(glyphs!.width).toBeGreaterThan(100); // 10 digits x 20 units, not a collapsed sliver
  });

  it('bakes alignment into originX: a centred line has a positive origin offset', async () => {
    const load = deferred();
    const renderer = createLazyNativeTextRenderer({
      dat: datWith({ [A]: 16 }),
      loadTextures: () => load.promise,
      makeCanvas: fakeCanvasFactory().make,
    });
    load.resolve(() => atlasWith({ [A]: 16 }));
    renderer.render(request([line('AAAA')])); // kick
    await load.promise;
    await Promise.resolve();
    const left = renderer.render(request([line('AAAA')], { align: 'left' }))!;
    const centre = renderer.render(request([line('AAAA')], { align: 'center' }))!;
    expect(left.originX).toBeLessThan(centre.originX);
    expect(centre.originX).toBeGreaterThan(0);
  });
});
