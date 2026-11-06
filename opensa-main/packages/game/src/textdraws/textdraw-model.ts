import type { TextdrawColour, TextdrawCreate, TextdrawKey } from './types';

import { embeddedColorAt } from './color-embedding';

/**
 * The GTA gametext palette for `~x~` colour embeds. Red/blue/yellow are
 * extractions of the game's own values (samp-util color.inc); green/purple/
 * white/black have no public extraction and approximate the same muted family
 * (white is the SA HUD white). Tunable — nothing else hardcodes these.
 */
export const NAMED_TEXT_COLORS: Readonly<Record<string, number>> = {
  b: 0x2b346e, // blue (extracted)
  g: 0x3b9c46, // green (approximation)
  l: 0x101010, // black (approximation)
  p: 0x6e349c, // purple (approximation)
  r: 0x9c1634, // red (extracted)
  w: 0xe1e1e1, // white (SA HUD white)
  y: 0xc4a656, // yellow (extracted)
};

/** How far one `~h~` (lighter) pulls the current colour toward white. */
const LIGHTEN_FACTOR = 0.4;

/** `~k~` key-name tokens: `~k~~VEHICLE_ENTER_EXIT~` → the bound key's label. */
const KEY_CODE = 'k';
/** `~n~`: newline inside one textdraw. */
const NEWLINE_CODE = 'n';
/** `~h~`: lighten the current colour (repeatable). */
const LIGHTEN_CODE = 'h';

/** Matches `~x~` (any single inner char) at the head of the remaining text. */
const TILDE_CODE = /^~(.)~/;
/** Matches the `~NAME~` span that must follow a `~k~` token. */
const KEY_SPAN = /^~([^~]*)~/;

/**
 * One styled span of parsed textdraw text. `color` is a 0xRRGGBB override of
 * the textdraw's letter colour (`null` = inherit it).
 */
export type TextdrawRun =
  | { color: null | number; kind: 'text'; text: string }
  | { kind: 'key'; name: string }
  | { kind: 'newline' };

/** Everything the store needs from the host app. */
export interface TextdrawStoreDeps {
  /**
   * Wall clock in ms for timed hides ({@link TextdrawStore.showFor});
   * defaults to `performance.now`. Tests inject a manual clock.
   */
  now?: (() => number) | null;
}

/** A textdraw as the renderer sees it — everything precomputed, view-only. */
export interface TextdrawView {
  /** The latest create payload verbatim (its Text stays in sync via setString). */
  draw: TextdrawCreate;
  /** Stable React key ({@link textdrawKeyOf}). */
  key: string;
  /** Line count of {@link runs} (box height math). */
  lineCount: number;
  playerTextDraw: boolean;
  /**
   * Parsed colour runs of {@link text}. The store parses with the letter
   * colour as the base, so un-embedded text carries it as a concrete 0xRRGGBB
   * (`null` only appears when parsing without a base — then it means "inherit
   * the letter colour", and a bare `~h~` cannot lighten it).
   */
  runs: TextdrawRun[];
  /** The latest wire text (create's, or the last RPC 105 SetString). */
  text: string;
  textDrawId: number;
}

/**
 * Pure textdraw state — zero React, zero DOM, zero key listeners. The session
 * wiring relays decoded RPCs straight in: RPC 134 PlayerShowTextDraw →
 * {@link create}, RPC 135 PlayerHideTextDraw → {@link hide}, RPC 105
 * PlayerTextDrawSetString → {@link setString}(payload, payload.Text). The
 * renderer (textdraw-overlay.tsx) redraws from {@link snapshot} after each
 * relay. Not a game-loop `System`: the only time-dependent behaviour (timed
 * hides) expires lazily inside {@link snapshot} against the injected clock.
 */
export class TextdrawStore {
  private readonly entries = new Map<string, { hideAt: null | number; view: TextdrawView }>();
  private readonly now: () => number;

  constructor(deps: TextdrawStoreDeps = {}) {
    this.now = deps.now ?? ((): number => performance.now());
  }

  /**
   * RPC 134 PlayerShowTextDraw relayed (also the re-show of a hidden id):
   * replaces any previous entry and cancels its pending timed hide.
   */
  create(draw: TextdrawCreate): void {
    this.entries.set(textdrawKeyOf(draw), { hideAt: null, view: buildView(draw) });
  }

  /** Disconnect teardown: drop every textdraw (global and per-player pools). */
  dispose(): void {
    this.entries.clear();
  }

  /** The current view of a pool slot (null when not shown). */
  get(id: TextdrawKey): null | TextdrawView {
    this.expireDue();

    return this.entries.get(textdrawKeyOf(id))?.view ?? null;
  }

  /** RPC 135 PlayerHideTextDraw relayed (unknown ids are a no-op). */
  hide(id: TextdrawKey): void {
    this.entries.delete(textdrawKeyOf(id));
  }

  /**
   * RPC 105 PlayerTextDrawSetString relayed: replaces the text and re-parses
   * the colour runs (the letter colour and every other create field survive;
   * embeds in the NEW string take effect, the old string's embeds do not).
   * Unknown ids are a no-op → false.
   */
  setString(id: TextdrawKey, text: string): boolean {
    const entry = this.entries.get(textdrawKeyOf(id));
    if (entry === undefined) {
      return false;
    }
    entry.view = { ...entry.view, ...buildView({ ...entry.view.draw, Text: text }) };

    return true;
  }

  /**
   * Show an existing textdraw for `ms` (the classic timed announcement:
   * `create` it, then `showFor(id, ms)` — the next {@link snapshot} at or
   * after the deadline drops it, exactly like a script's hide timer).
   * Re-sending replaces the deadline; unknown ids → false.
   */
  showFor(id: TextdrawKey, ms: number): boolean {
    const entry = this.entries.get(textdrawKeyOf(id));
    if (entry === undefined) {
      return false;
    }
    entry.hideAt = this.now() + ms;

    return true;
  }

  /**
   * Every currently shown textdraw, globals first then per-player, each pool
   * by ascending id (stable order — the renderer can key rows off it). Hides
   * whose deadline passed are expired here, lazily, against the store clock.
   */
  snapshot(): TextdrawView[] {
    this.expireDue();

    return [...this.entries.values()]
      .map((entry) => entry.view)
      .sort((a, b) => Number(a.playerTextDraw) - Number(b.playerTextDraw) || a.textDrawId - b.textDrawId);
  }

  private expireDue(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.hideAt !== null && entry.hideAt <= now) {
        this.entries.delete(key);
      }
    }
  }
}

export function buildView(draw: TextdrawCreate): TextdrawView {
  const runs = parseTextdrawRuns(draw.Text, rgbOf(draw.LetterColour));

  return {
    draw,
    key: textdrawKeyOf(draw),
    lineCount: lineCountOf(runs),
    playerTextDraw: draw.PlayerTextDraw,
    runs,
    text: draw.Text,
    textDrawId: draw.TextDrawID,
  };
}

/** How many lines the parsed runs span (`~n~` count + 1; at least 1). */
export function lineCountOf(runs: readonly TextdrawRun[]): number {
  return runs.reduce((count, run) => (run.kind === 'newline' ? count + 1 : count), 1);
}

/**
 * Parse textdraw text into styled runs: `~r~ ~g~ ~b~ ~w~ ~y~ ~p~ ~l~` colour
 * embeds, `~h~` lighten (repeatable), `{RRGGBB}` hex spans, `~n~` newlines and
 * `~k~~KEY_NAME~` special-key tokens (kept opaque — the wiring round maps key
 * names to the local key bindings). Malformed input is passed through
 * literally (an unknown `~z~`, a lone `~`, a short/non-hex `{12ab}`, an
 * unterminated `{ff0000`), so no server text is ever silently dropped.
 */
export function parseTextdrawRuns(text: string, baseColor: null | number = null): TextdrawRun[] {
  const runs: TextdrawRun[] = [];
  let current = baseColor;

  const append = (chunk: string): void => {
    if (chunk === '') {
      return;
    }
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === 'text' && last.color === current) {
      last.text += chunk; // merge adjacent spans of the same colour

      return;
    }
    runs.push({ color: current, kind: 'text', text: chunk });
  };

  let rest = text;
  while (rest !== '') {
    const head = rest[0];
    if (head === '{') {
      const hex = embeddedColorAt(rest);
      if (hex !== null) {
        current = hex;
        rest = rest.slice(8);

        continue;
      }
      append('{');
      rest = rest.slice(1);

      continue;
    }
    if (head === '~') {
      const code = TILDE_CODE.exec(rest);
      if (code !== null) {
        const letter = code[1];
        if (letter === NEWLINE_CODE) {
          runs.push({ kind: 'newline' });
          rest = rest.slice(code[0].length);

          continue;
        }
        if (letter === KEY_CODE) {
          const key = KEY_SPAN.exec(rest.slice(code[0].length));
          if (key !== null) {
            runs.push({ kind: 'key', name: key[1] });
            rest = rest.slice(code[0].length + key[0].length);

            continue;
          }
          append(code[0]); // a bare ~k~ with no key name: literal
          rest = rest.slice(code[0].length);

          continue;
        }
        if (letter === LIGHTEN_CODE) {
          if (current !== null) {
            current = lighten(current);
          } // else: nothing known to lighten yet — stays on the letter colour
          rest = rest.slice(code[0].length);

          continue;
        }
        const named = NAMED_TEXT_COLORS[letter];
        if (named !== undefined) {
          current = named;
          rest = rest.slice(code[0].length);

          continue;
        }
        append(code[0]); // unknown code: literal, never dropped
        rest = rest.slice(code[0].length);

        continue;
      }
      append('~'); // unterminated code (trailing "~r"): literal tilde
      rest = rest.slice(1);

      continue;
    }
    const next = rest.indexOf('~');
    const brace = rest.indexOf('{');
    const plainEnd = [next, brace].filter((index) => index > 0).reduce((a, b) => Math.min(a, b), rest.length);
    append(rest.slice(0, plainEnd));
    rest = rest.slice(plainEnd);
  }

  return runs;
}

/** 0xRRGGBB of a wire colour (alpha is carried separately by the renderer). */
export function rgbOf(color: TextdrawColour): number {
  return ((color.r << 16) | (color.g << 8) | color.b) >>> 0;
}

/** The stable identity of a pool slot: `g12` (global) / `p3` (per-player). */
export function textdrawKeyOf(id: TextdrawKey): string {
  return `${id.PlayerTextDraw ? 'p' : 'g'}${id.TextDrawID}`;
}

/** `~r~`-style lighten: pull every channel toward white by {@link LIGHTEN_FACTOR}. */
function lighten(color: number): number {
  const r = (color >>> 16) & 0xff;
  const g = (color >>> 8) & 0xff;
  const b = color & 0xff;

  return (
    ((Math.round(r + (255 - r) * LIGHTEN_FACTOR) << 16) |
      (Math.round(g + (255 - g) * LIGHTEN_FACTOR) << 8) |
      Math.round(b + (255 - b) * LIGHTEN_FACTOR)) >>>
    0
  );
}
