import type { PlayerHideTextDraw, PlayerShowTextDraw, PlayerTextDrawSetString } from '@samp-web/netcode/textdraw.js';

import { describe, expect, it } from 'vitest';

import type { TextdrawCreate } from './types';

import { lineCountOf, NAMED_TEXT_COLORS, parseTextdrawRuns, TextdrawStore } from './textdraw-model';

/** A decoded-RPC-134-shaped textdraw (defaults mirror typical server HUD text). */
function create(overrides: Partial<TextdrawCreate> = {}): TextdrawCreate {
  return {
    Alignment: 0,
    BackgroundColour: { a: 0xff, b: 0, g: 0, r: 0 },
    BoxColour: { a: 0x7f, b: 0, g: 0, r: 0 },
    Color1: -1,
    Color2: -1,
    LetterColour: { a: 0xff, b: 0xff, g: 0xff, r: 0xff },
    LetterSize: { x: 0.5, y: 1 },
    Model: 0,
    Outline: 0,
    PlayerTextDraw: false,
    Position: { x: 50, y: 100 },
    Proportional: true,
    Rotation: { x: 0, y: 0, z: 0 },
    Selectable: false,
    Shadow: 0,
    Style: 1,
    Text: '~w~hi',
    TextDrawID: 1,
    TextSize: { x: 100, y: 20 },
    UseBox: false,
    Zoom: 1,
    ...overrides,
  };
}

/** A store on a manual clock. */
function harness(startMs = 0): { advance: (ms: number) => void; store: TextdrawStore } {
  let nowMs = startMs;
  const store = new TextdrawStore({ now: (): number => nowMs });

  return {
    advance(ms: number): void {
      nowMs += ms;
    },
    store,
  };
}

describe('parseTextdrawRuns', () => {
  describe('negative cases (malformed input passes through literally)', () => {
    it('keeps an unknown ~z~ code as literal text', () => {
      expect(parseTextdrawRuns('~z~x')).toEqual([{ color: null, kind: 'text', text: '~z~x' }]);
    });

    it('keeps a lone tilde as literal text', () => {
      expect(parseTextdrawRuns('a~b')).toEqual([{ color: null, kind: 'text', text: 'a~b' }]);
    });

    it('keeps an unterminated colour code (~r without the closing tilde)', () => {
      expect(parseTextdrawRuns('~r')).toEqual([{ color: null, kind: 'text', text: '~r' }]);
    });

    it('keeps non-hex, short and unterminated { } spans as literal text', () => {
      expect(parseTextdrawRuns('{zz}')).toEqual([{ color: null, kind: 'text', text: '{zz}' }]);
      expect(parseTextdrawRuns('{12}')).toEqual([{ color: null, kind: 'text', text: '{12}' }]);
      expect(parseTextdrawRuns('{ff0000')).toEqual([{ color: null, kind: 'text', text: '{ff0000' }]);
    });

    it('keeps a bare ~k~ without a following ~name~ span as literal text', () => {
      expect(parseTextdrawRuns('~k~ hi')).toEqual([{ color: null, kind: 'text', text: '~k~ hi' }]);
    });
  });

  describe('positive cases', () => {
    it('parses plain text into one run inheriting the letter colour', () => {
      expect(parseTextdrawRuns('hello')).toEqual([{ color: null, kind: 'text', text: 'hello' }]);
    });

    it('parses ~r~ ~g~ ~b~ ~w~ ~y~ ~p~ ~l~ into their palette colours', () => {
      expect(parseTextdrawRuns('~r~x')).toEqual([{ color: NAMED_TEXT_COLORS.r, kind: 'text', text: 'x' }]);
      expect(parseTextdrawRuns('~g~x')).toEqual([{ color: NAMED_TEXT_COLORS.g, kind: 'text', text: 'x' }]);
      expect(parseTextdrawRuns('~b~x')).toEqual([{ color: NAMED_TEXT_COLORS.b, kind: 'text', text: 'x' }]);
      expect(parseTextdrawRuns('~w~x')).toEqual([{ color: NAMED_TEXT_COLORS.w, kind: 'text', text: 'x' }]);
      expect(parseTextdrawRuns('~y~x')).toEqual([{ color: NAMED_TEXT_COLORS.y, kind: 'text', text: 'x' }]);
      expect(parseTextdrawRuns('~p~x')).toEqual([{ color: NAMED_TEXT_COLORS.p, kind: 'text', text: 'x' }]);
      expect(parseTextdrawRuns('~l~x')).toEqual([{ color: NAMED_TEXT_COLORS.l, kind: 'text', text: 'x' }]);
    });

    it('splits consecutive colour codes into one run each', () => {
      expect(parseTextdrawRuns('~r~red ~g~green')).toEqual([
        { color: NAMED_TEXT_COLORS.r, kind: 'text', text: 'red ' },
        { color: NAMED_TEXT_COLORS.g, kind: 'text', text: 'green' },
      ]);
    });

    it('maps {RRGGBB} spans to colours (case-insensitive) and back to named codes', () => {
      expect(parseTextdrawRuns('{00ff00}go ~r~stop')).toEqual([
        { color: 0x00ff00, kind: 'text', text: 'go ' },
        { color: NAMED_TEXT_COLORS.r, kind: 'text', text: 'stop' },
      ]);
      expect(parseTextdrawRuns('{FF0000}x')).toEqual([{ color: 0xff0000, kind: 'text', text: 'x' }]);
    });

    it('merges adjacent spans that end up the same colour', () => {
      expect(parseTextdrawRuns('~r~a~r~b')).toEqual([{ color: NAMED_TEXT_COLORS.r, kind: 'text', text: 'ab' }]);
      expect(parseTextdrawRuns('{123456}a{123456}b')).toEqual([{ color: 0x123456, kind: 'text', text: 'ab' }]);
    });

    it('parses ~n~ newlines with the colour persisting across the break', () => {
      expect(parseTextdrawRuns('~r~a~n~b')).toEqual([
        { color: NAMED_TEXT_COLORS.r, kind: 'text', text: 'a' },
        { kind: 'newline' },
        { color: NAMED_TEXT_COLORS.r, kind: 'text', text: 'b' },
      ]);
    });

    it('lightens the current colour per ~h~ (0x9c1634 -> 0xc47385)', () => {
      // r 156 -> 196, g 22 -> 115, b 52 -> 133 (40% of the way to white, rounded)
      expect(parseTextdrawRuns('~r~~h~x')).toEqual([{ color: 0xc47385, kind: 'text', text: 'x' }]);
      expect(parseTextdrawRuns('~r~~h~~h~x')).toEqual([{ color: 0xdcabb6, kind: 'text', text: 'x' }]);
    });

    it('lightens the base colour when no override is active', () => {
      expect(parseTextdrawRuns('~h~x', 0x646464)).toEqual([{ color: 0xa2a2a2, kind: 'text', text: 'x' }]);
    });

    it('leaves an unknown base colour untouched by ~h~', () => {
      expect(parseTextdrawRuns('~h~x')).toEqual([{ color: null, kind: 'text', text: 'x' }]);
    });

    it('parses ~k~~KEY_NAME~ into an opaque key token', () => {
      expect(parseTextdrawRuns('~k~~VEHICLE_ENTER_EXIT~ now')).toEqual([
        { kind: 'key', name: 'VEHICLE_ENTER_EXIT' },
        { color: null, kind: 'text', text: ' now' },
      ]);
    });

    it('parses the empty string into no runs (one empty line)', () => {
      expect(parseTextdrawRuns('')).toEqual([]);
      expect(lineCountOf(parseTextdrawRuns(''))).toBe(1);
    });
  });
});

describe('TextdrawStore', () => {
  describe('negative cases', () => {
    it('ignores hide for unknown ids', () => {
      const store = new TextdrawStore({ now: null });

      expect(() => store.hide({ PlayerTextDraw: false, TextDrawID: 404 })).not.toThrow();
      expect(store.snapshot()).toEqual([]);
    });

    it('refuses setString for unknown ids', () => {
      const store = new TextdrawStore({ now: null });

      expect(store.setString({ PlayerTextDraw: true, TextDrawID: 9 }, 'nope')).toBe(false);
    });

    it('refuses showFor for unknown ids', () => {
      const store = new TextdrawStore({ now: null });

      expect(store.showFor({ PlayerTextDraw: false, TextDrawID: 9 }, 1000)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('mirrors the frozen samp-web codec field sets (relay is a pass-through)', () => {
      const draw = create();
      // RPC 134: the openSA type fits the decoded payload and back.
      const wire: PlayerShowTextDraw = draw;
      const roundTrip: TextdrawCreate = wire;
      // RPC 135 / RPC 105 payload shapes come straight from the same fields.
      const hide: PlayerHideTextDraw = { PlayerTextDraw: draw.PlayerTextDraw, TextDrawID: draw.TextDrawID };
      const set: PlayerTextDrawSetString = { ...hide, Text: draw.Text };
      expect([roundTrip.Text, hide.TextDrawID, set.Text]).toEqual(['~w~hi', 1, '~w~hi']);
    });

    it('creates a shown textdraw with precomputed runs', () => {
      const store = new TextdrawStore({ now: null });

      store.create(create());

      const [view] = store.snapshot();
      expect(view.key).toBe('g1');
      expect(view.playerTextDraw).toBe(false);
      expect(view.textDrawId).toBe(1);
      expect(view.text).toBe('~w~hi');
      expect(view.runs).toEqual([{ color: NAMED_TEXT_COLORS.w, kind: 'text', text: 'hi' }]);
      expect(view.lineCount).toBe(1);
    });

    it('replaces the entry when an id is re-sent', () => {
      const store = new TextdrawStore({ now: null });
      store.create(create({ Text: '~r~first' }));

      store.create(create({ Text: '~g~second', TextDrawID: 1 }));

      expect(store.snapshot()).toHaveLength(1);
      expect(store.snapshot()[0].text).toBe('~g~second');
    });

    it('hides a shown textdraw', () => {
      const store = new TextdrawStore({ now: null });
      store.create(create());

      store.hide({ PlayerTextDraw: false, TextDrawID: 1 });

      expect(store.snapshot()).toEqual([]);
      expect(store.get({ PlayerTextDraw: false, TextDrawID: 1 })).toBeNull();
    });

    it('keeps the global and per-player pools in separate namespaces', () => {
      const store = new TextdrawStore({ now: null });
      store.create(create({ TextDrawID: 5 }));
      store.create(create({ PlayerTextDraw: true, TextDrawID: 5 }));

      store.hide({ PlayerTextDraw: true, TextDrawID: 5 });

      const [view] = store.snapshot();
      expect(view.key).toBe('g5');
    });

    it('replaces the string and re-parses runs while the create fields survive', () => {
      const store = new TextdrawStore({ now: null });
      store.create(create({ Text: '~w~HP: ~g~100' }));

      expect(store.setString({ PlayerTextDraw: false, TextDrawID: 1 }, 'HP: ~r~9')).toBe(true);

      const view = store.get({ PlayerTextDraw: false, TextDrawID: 1 })!;
      expect(view.text).toBe('HP: ~r~9');
      expect(view.runs).toEqual([
        // the store parses with the letter colour as the base, so un-embedded
        // text carries it concretely (0xffffff here — preserved, not re-sent)
        { color: 0xffffff, kind: 'text', text: 'HP: ' },
        { color: NAMED_TEXT_COLORS.r, kind: 'text', text: '9' },
      ]);
      expect(view.draw.LetterColour).toEqual({ a: 0xff, b: 0xff, g: 0xff, r: 0xff });
      expect(view.draw.Position).toEqual({ x: 50, y: 100 });
    });

    it('drops the previous string embeds on setString', () => {
      const store = new TextdrawStore({ now: null });
      store.create(create({ Text: '~r~old' }));

      store.setString({ PlayerTextDraw: false, TextDrawID: 1 }, 'plain');

      expect(store.snapshot()[0].runs).toEqual([{ color: 0xffffff, kind: 'text', text: 'plain' }]);
    });

    it('hides a timed textdraw exactly at the deadline (injected clock)', () => {
      const h = harness(1000);
      h.store.create(create({ TextDrawID: 7 }));
      expect(h.store.showFor({ PlayerTextDraw: false, TextDrawID: 7 }, 5000)).toBe(true);

      h.advance(4999);
      expect(h.store.snapshot()).toHaveLength(1);

      h.advance(1); // t = 6000 = 1000 + 5000: the deadline itself hides
      expect(h.store.snapshot()).toEqual([]);
    });

    it('cancels a pending timed hide when the id is re-created', () => {
      const h = harness(0);
      h.store.create(create());
      h.store.showFor({ PlayerTextDraw: false, TextDrawID: 1 }, 100);

      h.advance(200);
      h.store.create(create({ Text: '~g~again' }));

      expect(h.store.snapshot()).toHaveLength(1);
    });

    it('expires a zero-ms showFor on the next snapshot', () => {
      const h = harness(0);
      h.store.create(create());
      h.store.showFor({ PlayerTextDraw: false, TextDrawID: 1 }, 0);

      expect(h.store.snapshot()).toEqual([]);
    });

    it('snapshots globals before per-player draws, each pool by ascending id', () => {
      const store = new TextdrawStore({ now: null });
      store.create(create({ PlayerTextDraw: true, TextDrawID: 2 }));
      store.create(create({ TextDrawID: 7 }));
      store.create(create({ PlayerTextDraw: true, TextDrawID: 1 }));
      store.create(create({ TextDrawID: 3 }));

      expect(store.snapshot().map((view) => view.key)).toEqual(['g3', 'g7', 'p1', 'p2']);
    });

    it('dispose drops every pool', () => {
      const store = new TextdrawStore({ now: null });
      store.create(create({ TextDrawID: 1 }));
      store.create(create({ PlayerTextDraw: true, TextDrawID: 1 }));

      store.dispose();

      expect(store.snapshot()).toEqual([]);
    });
  });
});
