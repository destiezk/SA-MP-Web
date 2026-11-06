/**
 * The textdraw event contract: the exact payloads SA-MP servers put on the wire
 * for script-created HUD overlays — RPC 134 PlayerShowTextDraw, RPC 135
 * PlayerHideTextDraw, RPC 105 PlayerTextDrawSetString. Field names mirror the
 * frozen samp-web codecs (`samp-web/src/netcode/textdraw.ts`) one-to-one, so
 * the future session wiring relays decoded RPCs straight into
 * {@link ../textdraw-model!TextdrawStore} without remapping (structural
 * compatibility is asserted in textdraw-model.test.ts against the codec types).
 */

/**
 * `samp-web` `Colour` — straight RGBA bytes as `colourFromABGR` decodes them
 * (a pawn-side `0xAARRGGBB` colour therefore maps to its a/r/g/b components).
 */
export interface TextdrawColour {
  a: number;
  b: number;
  g: number;
  r: number;
}

/** `samp-web` `Vector2` ({ x, y } floats, verbatim off the wire). */
export interface TextdrawVec2 {
  x: number;
  y: number;
}

/** `samp-web` `Vector3` ({ x, y, z } floats, verbatim off the wire). */
export interface TextdrawVec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * The wire `Style` byte: which renderer a textdraw uses. 0-3 are the native
 * `CFont` styles in native order (gta-reversed `eFontStyle`: GOTHIC,
 * SUBTITLES, MENU, PRICEDOWN); open.mp names the four Beckett Regular / Aharoni
 * Bold / Bank Gothic / Pricedown and defaults a new textdraw to Aharoni Bold
 * (open.mp textdraw.hpp:40) with Beckett as the out-of-range fallback (:179).
 * RECOLLECTION, not in the tree: that SA-MP style n draws with CFont style n
 * (the open.mp SDK enum that would number the names is absent).
 */
export const TEXTDRAW_FONT = {
  /** @deprecated Old name of {@link TEXTDRAW_FONT.SUBTITLES}, kept for scripts/textdraw-demo.ts (outside this package). */
  BOLD: 1,
  /** Style 0 — native GOTHIC (open.mp "Beckett Regular"): the ornate caps face. */
  GOTHIC: 0,
  /** Style 2 — native MENU (open.mp "Bank Gothic"): the squared caps face. */
  MENU: 2,
  /** Style 5 — 3D model preview driven by Model/Rotation/Zoom/Color1/Color2. */
  MODEL_PREVIEW: 5,
  /** Style 3 — native PRICEDOWN: the GTA logo face. */
  PRICEDOWN: 3,
  /** Style 4 — sprite texture; `Text` carries the `txd:texture` reference. */
  SPRITE: 4,
  /** Style 1 — native SUBTITLES (open.mp "Aharoni Bold"): the default textdraw look. */
  SUBTITLES: 1,
} as const;

/**
 * The wire alignment code: the value open.mp shifts into the flags byte
 * (TextDraws/textdraw.hpp showForClient — NOT the pawn API's 1/2/3 minus one):
 * Default 0, Left 1, Right 2, Center 4. Values other than CENTER/RIGHT render
 * left (SA clamps junk codes the same way).
 */
export const TEXTDRAW_ALIGNMENT = {
  /** 4 — center: the position anchors the text's horizontal center (pawn 2). */
  CENTER: 4,
  /** 0 — unset (the pawn default): renders left-anchored. */
  DEFAULT: 0,
  /** 1 — left: the position anchors the text's left edge (pawn 1). */
  LEFT: 1,
  /** 2 — right: the position anchors the text's right edge (pawn 3). */
  RIGHT: 2,
} as const;

/**
 * RPC 134 PlayerShowTextDraw (creating/showing a textdraw; re-sent ids
 * replace). `Position` and `TextSize` live in SA's virtual 640×448 screen
 * space (see textdraw-geometry.ts); `LetterSize` is the (width, height) letter
 * factor pair; `Shadow`/`Outline` are sizes in 640×448-space pixels and both
 * paint in `BackgroundColour`.
 */
export interface TextdrawCreate {
  /** 3-bit alignment code shifted into flags (see {@link TEXTDRAW_ALIGNMENT}). */
  Alignment: number;
  BackgroundColour: TextdrawColour;
  BoxColour: TextdrawColour;
  Color1: number;
  Color2: number;
  LetterColour: TextdrawColour;
  LetterSize: TextdrawVec2;
  Model: number;
  Outline: number;
  PlayerTextDraw: boolean;
  Position: TextdrawVec2;
  /** Proportional font vs monospace (false = fixed-pitch columns). */
  Proportional: boolean;
  Rotation: TextdrawVec3;
  Selectable: boolean;
  Shadow: number;
  Style: number;
  Text: string;
  TextDrawID: number;
  TextSize: TextdrawVec2;
  UseBox: boolean;
  Zoom: number;
}

/** RPC 135 PlayerHideTextDraw. */
export type TextdrawHide = TextdrawKey;

/**
 * Identifies one textdraw pool slot — the common shape of the RPC 135/105
 * payloads (`PlayerTextDraw` picks the per-player pool, `TextDrawID` the slot
 * inside it; the raw wire id encodes both as one u16, offsets by the global
 * pool size 2048).
 */
export interface TextdrawKey {
  PlayerTextDraw: boolean;
  TextDrawID: number;
}

/** RPC 105 PlayerTextDrawSetString. */
export interface TextdrawSetString {
  PlayerTextDraw: boolean;
  Text: string;
  TextDrawID: number;
}
