import type { SendGameText } from '@samp-web/netcode/index.js';

import { parseTextdrawRuns, type TextdrawRun } from '../../textdraws/textdraw-model';

/**
 * SA-MP GameText (RPC 73 SendGameText) — the script's timed on-screen
 * announcement. `Style` 0-6 picks one of SA's seven big-message slots
 * (`CHud::m_BigMessage[eMessageStyle]`, gta-reversed `Enums/eHud.h`): a slot
 * holds ONE message, so a new text in the same style replaces the previous
 * one at once (vanilla `CMessages::AddBigMessage` semantics), and different
 * styles coexist. `Time` is the display duration in ms; `Text` carries the
 * `~r~`/`{RRGGBB}`/`~n~` embeds the textdraw parser already understands.
 *
 * Pure state: zero React, zero DOM, zero timers. The HUD relays the event
 * into {@link GameTextStore.show} and redraws from {@link GameTextStore.visible};
 * expiry is evaluated lazily against the injected clock.
 */

/** The valid style range — SA has exactly seven big-message slots. */
export const GAME_TEXT_STYLE_COUNT = 7;

/** SA's HUD design grid (`RsGlobal` 640×448 — the space `SCREEN_SCALE_*` maps from). */
export const GAME_TEXT_GRID = { height: 448, width: 640 } as const;

/** `HudColour` entries the slots draw with (gta-reversed `HudColours.cpp`). */
const HUD_LIGHT_GRAY = 0xe1e1e1; // (225, 225, 225) — WASTED / odd-job 2
const HUD_GOLD = 0x906210; // (144, 98, 16) — mission title / odd-job
const HUD_LIGHT_BLUE = 0xaccbf1; // (172, 203, 241) — slot 6

/** One slot's vanilla look, in SA's 640×448 design grid. */
export interface GameTextPlacement {
  /** Horizontal anchor: text centred on `x`, or right-aligned to it. */
  align: 'center' | 'right';
  /** Letter colour (0xRRGGBB) — the HudColour entry the slot draws with. */
  color: number;
  /** Drop-edge width in design px (`CFont::SetEdge`). */
  edge: number;
  /**
   * How the slot enters: `fade` ramps alpha in (slot 2 — the WASTED look),
   * `slide` scrolls in from the right (slot 5 — odd-job 2), `none` pops.
   */
  entrance: 'fade' | 'none' | 'slide';
  /** Which SA font renders it (`FONT_GOTHIC` / `FONT_MENU` / `FONT_PRICEDOWN`). */
  font: 'gothic' | 'menu' | 'pricedown';
  /** `CFont::SetScale` Y — one line ≈ 16 design px at 1.0 (approximation). */
  scale: number;
  /** Centre-wrap width in design px (`CFont::SetCentreSize`); null = never wraps. */
  wrapWidth: null | number;
  /** Reference point in the design grid. */
  x: number;
  y: number;
  /** Whether `y` is the text's bottom (`PrintStringFromBottom`) or its top (`PrintString`). */
  yAnchor: 'bottom' | 'top';
}

/**
 * Vanilla placement per style — gta-reversed `Hud.cpp`:
 *
 * - 0 `STYLE_MIDDLE`: the "MISSION PASSED!"-type success/failed message
 *   (`DrawSuccessFailedMessage`, 0x58C6A0 — NOT reversed, a `plugin::Call`
 *   stub). ASSUMPTION: styled like slot 2 (big gothic, centred mid-screen),
 *   which is the same renderer family the game uses for it.
 * - 1 `STYLE_BOTTOM_RIGHT`: mission title — `DrawMissionTitle`: PRICEDOWN,
 *   scale 1.0×1.3, right-aligned 20 px from the right edge, bottom 115 px
 *   above the screen bottom, gold, edge 2.
 * - 2 `STYLE_WHITE_MIDDLE`: WASTED/BUSTED — `DrawBustedWastedMessage`:
 *   GOTHIC, scale 2.1, centred, bottom at height/2 − 30, light gray, edge 3,
 *   alpha ramps in.
 * - 3 `STYLE_MIDDLE_SMALLER`: odd-job — `DrawOddJobMessage`: MENU, scale
 *   0.6×1.35, centred, top at y 155, gold, edge 2, wraps at 500.
 * - 4 `STYLE_MIDDLE_SMALLER_HIGHER`: same as 3 but bottom at y 140 (higher)
 *   and wraps at 350.
 * - 5 `STYLE_WHITE_MIDDLE_SMALLER`: odd-job 2 — MENU, scale 0.6×1.35,
 *   centred, top at y 217, light gray, edge 2, wraps at 500, slides in from
 *   the right (`OddJob2XOffset`).
 * - 6 `STYLE_LIGHT_BLUE_TOP`: PRICEDOWN, scale 1.0×1.8, centred, top at
 *   y 60, light blue, edge 2, wraps at 500.
 */
const PLACEMENTS: readonly GameTextPlacement[] = [
  {
    align: 'center',
    color: HUD_LIGHT_GRAY,
    edge: 3,
    entrance: 'fade',
    font: 'gothic',
    scale: 2.1,
    wrapWidth: null,
    x: GAME_TEXT_GRID.width / 2,
    y: GAME_TEXT_GRID.height / 2 - 30,
    yAnchor: 'bottom',
  },
  {
    align: 'right',
    color: HUD_GOLD,
    edge: 2,
    entrance: 'none',
    font: 'pricedown',
    scale: 1.3,
    wrapWidth: null,
    x: GAME_TEXT_GRID.width - 20,
    y: GAME_TEXT_GRID.height - 115,
    yAnchor: 'bottom',
  },
  {
    align: 'center',
    color: HUD_LIGHT_GRAY,
    edge: 3,
    entrance: 'fade',
    font: 'gothic',
    scale: 2.1,
    wrapWidth: null,
    x: GAME_TEXT_GRID.width / 2,
    y: GAME_TEXT_GRID.height / 2 - 30,
    yAnchor: 'bottom',
  },
  {
    align: 'center',
    color: HUD_GOLD,
    edge: 2,
    entrance: 'none',
    font: 'menu',
    scale: 1.35,
    wrapWidth: 500,
    x: GAME_TEXT_GRID.width / 2,
    y: 155,
    yAnchor: 'top',
  },
  {
    align: 'center',
    color: HUD_GOLD,
    edge: 2,
    entrance: 'none',
    font: 'menu',
    scale: 1.35,
    wrapWidth: 350,
    x: GAME_TEXT_GRID.width / 2,
    y: 140,
    yAnchor: 'bottom',
  },
  {
    align: 'center',
    color: HUD_LIGHT_GRAY,
    edge: 2,
    entrance: 'slide',
    font: 'menu',
    scale: 1.35,
    wrapWidth: 500,
    x: GAME_TEXT_GRID.width / 2,
    y: 217,
    yAnchor: 'top',
  },
  {
    align: 'center',
    color: HUD_LIGHT_BLUE,
    edge: 2,
    entrance: 'none',
    font: 'pricedown',
    scale: 1.8,
    wrapWidth: 500,
    x: GAME_TEXT_GRID.width / 2,
    y: 60,
    yAnchor: 'top',
  },
];

/** One live game text — everything the overlay renders, precomputed. */
export interface GameTextEntry {
  /** Wall-clock ms (store clock) at which the entry drops out. */
  expiresAt: number;
  /** The slot's vanilla look. */
  placement: GameTextPlacement;
  /** Parsed colour runs (base = the slot colour, so plain text carries it). */
  runs: TextdrawRun[];
  /** When the text was shown (the overlay's entrance animations key off it). */
  shownAt: number;
  style: number;
  /** The wire text verbatim. */
  text: string;
}

/** Everything the store needs from the host app. */
export interface GameTextStoreDeps {
  /** Wall clock in ms; defaults to `performance.now`. Tests inject a manual clock. */
  now?: (() => number) | null;
}

/**
 * Pure game-text state keyed by style slot. RPC 73 relayed → {@link show};
 * the HUD redraws from {@link visible}. Not a game-loop `System`: expiry is
 * lazy, evaluated against the injected clock when the entries are read.
 */
export class GameTextStore {
  private readonly entries = new Map<number, GameTextEntry>();
  private readonly now: () => number;

  constructor(deps: GameTextStoreDeps = {}) {
    this.now = deps.now ?? ((): number => performance.now());
  }

  /** Disconnect teardown: drop every slot. */
  clear(): void {
    this.entries.clear();
  }

  /** Ms from `nowMs` until the soonest live entry expires (the HUD's next redraw timer); null when empty. */
  msUntilNextExpiry(nowMs: number = this.now()): null | number {
    const live = this.visible(nowMs);

    return live.length === 0 ? null : Math.min(...live.map((entry) => entry.expiresAt)) - nowMs;
  }

  /**
   * RPC 73 relayed: replaces whatever the style slot held (vanilla — one
   * message per slot). An empty text or a non-positive `Time` clears the slot
   * instead (the classic `GameTextForPlayer(p, " ", 1, style)` hide trick
   * still shows a blank for 1 ms, which reads the same). Styles outside 0-6
   * are dropped → false.
   */
  show(event: SendGameText, nowMs: number = this.now()): boolean {
    const placement = gameTextPlacement(event.Style);
    if (placement === null) {
      return false;
    }
    if (event.Text === '' || event.Time <= 0) {
      this.entries.delete(event.Style);

      return true;
    }
    this.entries.set(event.Style, {
      expiresAt: nowMs + event.Time,
      placement,
      runs: parseTextdrawRuns(event.Text, placement.color),
      shownAt: nowMs,
      style: event.Style,
      text: event.Text,
    });

    return true;
  }

  /**
   * Every live entry, ascending style (stable order — the overlay keys rows
   * off the style). Entries whose time elapsed are expired here, lazily.
   */
  visible(nowMs: number = this.now()): GameTextEntry[] {
    for (const [style, entry] of this.entries) {
      if (entry.expiresAt <= nowMs) {
        this.entries.delete(style);
      }
    }

    return [...this.entries.values()].sort((a, b) => a.style - b.style);
  }
}

/** The vanilla look of a style slot; null for anything outside 0-6. */
export function gameTextPlacement(style: number): GameTextPlacement | null {
  return Number.isInteger(style) ? (PLACEMENTS[style] ?? null) : null;
}
