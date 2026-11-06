import type { PlayerShowTextDraw } from '@samp-web/netcode/textdraw.js';

import { describe, expect, it } from 'vitest';

import type { TextdrawCreate } from './types';

import { applyTextdrawEvent } from './textdraw-layer';
import { TextdrawStore } from './textdraw-model';

/** A decoded-RPC-134-shaped payload (the samp-web codec's own field set). */
function wire(overrides: Partial<PlayerShowTextDraw> = {}): PlayerShowTextDraw {
  return {
    Alignment: 2,
    BackgroundColour: { a: 0xff, b: 0, g: 0, r: 0 },
    BoxColour: { a: 0x80, b: 0, g: 0, r: 0 },
    Color1: -1,
    Color2: -1,
    LetterColour: { a: 0xff, b: 0x34, g: 0x16, r: 0x9c },
    LetterSize: { x: 0.5, y: 1 },
    Model: 0,
    Outline: 2,
    PlayerTextDraw: false,
    Position: { x: 500, y: 150 },
    Proportional: true,
    Rotation: { x: 0, y: 0, z: 0 },
    Selectable: false,
    Shadow: 1,
    Style: 2,
    Text: 'DERBY PROOF',
    TextDrawID: 12,
    TextSize: { x: 200, y: 20 },
    UseBox: false,
    Zoom: 1,
    ...overrides,
  };
}

describe('applyTextdrawEvent', () => {
  describe('negative cases', () => {
    it('drops hide events for ids the store never showed', () => {
      const store = new TextdrawStore({ now: null });

      applyTextdrawEvent(store, { data: { PlayerTextDraw: false, TextDrawID: 404 }, type: 'hide' });

      expect(store.snapshot()).toEqual([]);
    });

    it('drops setString events for ids the store never showed', () => {
      const store = new TextdrawStore({ now: null });

      applyTextdrawEvent(store, { data: { PlayerTextDraw: true, Text: 'x', TextDrawID: 9 }, type: 'setString' });

      expect(store.snapshot()).toEqual([]);
    });
  });

  describe('positive cases', () => {
    it('relays decoded payloads without remapping (wire types fit the renderer types both ways)', () => {
      // Compile-time oracle: the decoded samp-web payload IS a TextdrawCreate
      // and back — the session's verbatim relay needs no adapter.
      const decoded: PlayerShowTextDraw = wire();
      const asCreate: TextdrawCreate = decoded;
      const back: PlayerShowTextDraw = asCreate;

      expect(back.Text).toBe('DERBY PROOF');
    });

    it('wires the show/setString/hide triple onto the store like the RPC contract', () => {
      const store = new TextdrawStore({ now: null });
      const id = { PlayerTextDraw: false, TextDrawID: 12 };

      applyTextdrawEvent(store, { data: wire(), type: 'show' });
      expect(store.snapshot()).toHaveLength(1);
      expect(store.get(id)?.text).toBe('DERBY PROOF');
      expect(store.get(id)?.draw.Style).toBe(2);
      expect(store.get(id)?.draw.Position).toEqual({ x: 500, y: 150 });

      applyTextdrawEvent(store, { data: { ...id, Text: 'CHANGED 7' }, type: 'setString' });
      expect(store.get(id)?.text).toBe('CHANGED 7');
      expect(store.get(id)?.draw.TextDrawID).toBe(12); // create fields survive the re-string

      applyTextdrawEvent(store, { data: id, type: 'hide' });
      expect(store.snapshot()).toEqual([]);
    });

    it('replaces the entry when the same id is shown again', () => {
      const store = new TextdrawStore({ now: null });

      applyTextdrawEvent(store, { data: wire({ Text: 'first' }), type: 'show' });
      applyTextdrawEvent(store, { data: wire({ Style: 1, Text: 'second' }), type: 'show' });

      const views = store.snapshot();
      expect(views).toHaveLength(1);
      expect(views[0].text).toBe('second');
      expect(views[0].draw.Style).toBe(1);
    });

    it('keeps the global and per-player pools apart', () => {
      const store = new TextdrawStore({ now: null });

      applyTextdrawEvent(store, { data: wire({ TextDrawID: 5 }), type: 'show' });
      applyTextdrawEvent(store, { data: wire({ PlayerTextDraw: true, TextDrawID: 5 }), type: 'show' });
      applyTextdrawEvent(store, { data: { PlayerTextDraw: false, TextDrawID: 5 }, type: 'hide' });

      const [view] = store.snapshot();
      expect(view.key).toBe('p5');
    });
  });
});
