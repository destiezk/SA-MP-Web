import type { TextdrawRun } from './textdraw-model';

/**
 * The game's own bitmap fonts (`models/fonts.txd` + `data/fonts.dat`) as a self-contained software renderer:
 * no DOM, no WebGL, no imports besides a type. A host injects the decoded atlases ({@link NativeTextureSource},
 * e.g. `SpriteTxd.raster('font1')`) and the parsed widths ({@link parseFontsDat}); the renderer rasterises a
 * string into an RGBA {@link NativeBitmap} that any canvas can blit ({@link drawNativeBitmap}).
 *
 * Geometry (gta-reversed `Font.cpp`): each atlas is a grid of 16 columns x 12.8 rows (13 rows, the last one
 * 0.8 cell tall); font2 is 1024 px (cell 64 x 80), font1 512 px (cell 32 x 40). A glyph quad is 32 x 20 units
 * x (scale.x, scale.y) and takes the WHOLE cell; the pen advances by the FONTS.DAT width of the slot
 * (`GetCharacterSize`), so the cell's right part overlaps the next glyph's empty margin. SA-MP `LetterSize` is
 * `scale.x = LetterSize.x`, `scale.y = LetterSize.y / 2` (`CHud::DrawScriptText`).
 *
 * EVIDENCE vs JUDGEMENT. Tree-verified (Font.cpp): `SetFontStyle` (style -> texture + table + sub-font),
 * `FindSubFontCharacter`, `GetCharacterSize` incl. the `'?'` quirk, `GetHeight`, the `PrintChar` UV constants
 * (12.8 rows, 0.0615 width). NOT in the tree (`PrintChar`/`ProcessCurrentString`/`RenderFontBuffer` are
 * `plugin::Call`s): the exact outline and shadow passes (here: shadow = one copy at (+s,+s); outline = 8 copies
 * at the edge radius, both in the drop colour) and whether Pricedown `!` (slot 208, "zeroed") draws slot 0
 * (here: yes, advance = the FONTS.DAT replacement-space value, which is what the `tFontData` layout reads at
 * index 208). The Unicode -> byte table below is read off THIS install's atlases (see {@link encodeChar}).
 */

/** `CFont` styles in native order (the SA-MP wire `Style` byte, 0-3). */
export const NATIVE_FONT_STYLE = { GOTHIC: 0, MENU: 2, PRICEDOWN: 3, SUBTITLES: 1 } as const;

export interface FontDatTable {
  /** 208 proportional advances, indexed by glyph slot. */
  prop: readonly number[];
  /** `[REPLACEMENT_SPACE_CHAR]`: the struct member right after the 208 props (slot 208 reads it). */
  spaceChar: number;
  unprop: number;
}

export interface FontsDat {
  tables: readonly FontDatTable[];
}

export interface FontSetup {
  /** FONTS.DAT table index (`m_FontTextureId`). */
  readonly subFont: 0 | 1 | 2;
  readonly table: 0 | 1;
  readonly texture: NativeTextureName;
}

/** The slice of a decoded raster the renderer needs (structurally a `RadarRaster`): RGBA, top-left origin. */
export interface NativeAtlas {
  height: number;
  pixels: Uint8ClampedArray;
  width: number;
}

/** An RGBA straight-alpha image. `originX/originY`: where the text anchor (pen start of the first line, in px) sits inside it. */
export interface NativeBitmap {
  data: Uint8ClampedArray;
  height: number;
  /** Px from the bitmap's top edge to the last line's ink bottom (outline/shadow reach included): the `PrintStringFromBottom` anchor. */
  inkBottomPx: number;
  lineHeightPx: number;
  originX: number;
  originY: number;
  /** Widest line in px (what the layout would call the text width). */
  textWidthPx: number;
  width: number;
}

export interface NativeFont {
  /** Advance of one glyph slot in unscaled FONTS.DAT units (before outline and scale). */
  advanceOfSlot(slot: number, proportional: boolean): number;
  readonly atlas: NativeAtlas;
  readonly setup: FontSetup;
}

/** Non-null `NativeRun`s: our own text run shape or the textdraw model's, including `~n~` and key tokens. */
export type NativeRun = TextdrawRun;

export interface NativeTextOptions {
  align?: 'center' | 'left' | 'right';
  /** 0..1 multiplier on the fill alpha (default 1). */
  alpha?: number;
  /** 0xRRGGBB fill (default white). A run's own colour wins. */
  color?: number;
  dropAlpha?: number;
  /** 0xRRGGBB drop colour for outline and shadow (default black). */
  dropColor?: number;
  /** Outline radius in design units (`SetEdge`); also widens each advance, as `GetCharacterSize` does. */
  edge?: number;
  proportional?: boolean;
  /** Screen px per design unit (default 1 each). */
  pxPerUnitX?: number;
  pxPerUnitY?: number;
  /** `CFont` scale.x (= SA-MP LetterSize.x). */
  scaleX: number;
  /** `CFont` scale.y (= SA-MP LetterSize.y / 2). */
  scaleY: number;
  /** Shadow offset in design units (`SetDropShadowPosition`); ignored when `edge > 0`, like `DrawScriptText`. */
  shadow?: number;
  style: number;
}

export type NativeTextureName = 'font1' | 'font2';

/** Injected texture access; null = not available (the caller keeps its web-font fallback). */
export type NativeTextureSource = (name: NativeTextureName) => NativeAtlas | null;

export const GLYPH_COLUMNS = 16;
/** Rows are `width / 12.8` px tall; 13 of them (208 slots). */
export const GLYPH_ROWS = 13;
export const GLYPH_SLOTS = GLYPH_COLUMNS * GLYPH_ROWS;
export const GLYPH_QUAD_WIDTH_UNITS = 32;
export const GLYPH_QUAD_HEIGHT_UNITS = 20;
/** The last row (slots 192-207, bytes >= 0xC0 in the PrintChar source) is only 0.8 of a cell tall. */
const SHORT_ROW_START_SLOT = 192;
const SHORT_ROW_HEIGHT_UNITS = 16;
/** `CFont::GetHeight`: `scale.y * 32 / 2 + 2 * scale.y`. */
export const LINE_PITCH_UNITS_PER_SCALE_Y = 18;

// ---------------------------------------------------------------------------------------------------------------
// FONTS.DAT

type DatMode = '' | 'prop' | 'space' | 'unprop';

// ---------------------------------------------------------------------------------------------------------------
// Style -> texture / table / sub-font; byte -> slot

interface MutableTable {
  prop: number[];
  spaceChar: number;
  unprop: number;
}

/** `CFont::FindSubFontCharacter` (Font.cpp:766-791). */
export function findSubFontCharacter(letterId: number, subFont: number): number {
  if (subFont === 1) {
    switch (letterId) {
      case 1:
        return 208;
      case 4:
        return 93;
      case 7:
        return 206;
      case 8:
      case 9:
        return letterId + 86;
      case 14:
        return 207;
      case 26:
        return 154;
    }
  }
  if (letterId === 6) return 10;
  // `letterId - 128` is a uint8 in C: 16..25 wrap to 144..153 (the digit rows of the sub-fonts).
  if (letterId >= 16 && letterId <= 25) return (letterId - 128) & 0xff;
  if (letterId === 31) return 91;
  if (letterId >= 33 && letterId <= 58) return letterId + 122;
  if (letterId === 62) return 32;
  if (letterId >= 65 && letterId <= 90) return letterId + 90;
  if (letterId >= 96 && letterId <= 118) return letterId + 85;
  if (letterId >= 119 && letterId <= 140) return letterId + 62;
  if (letterId >= 141 && letterId <= 142) return 204;
  if (letterId === 143) return 205;

  return letterId;
}

/** `CFont::SetFontStyle` (Font.cpp:481-494). Styles outside 0-3 behave like SUBTITLES (SA-MP's default face). */
export function fontSetupOf(style: number): FontSetup {
  switch (style) {
    case NATIVE_FONT_STYLE.GOTHIC:
      return { subFont: 0, table: 0, texture: 'font2' };
    case NATIVE_FONT_STYLE.MENU:
      return { subFont: 2, table: 0, texture: 'font2' };
    case NATIVE_FONT_STYLE.PRICEDOWN:
      return { subFont: 1, table: 1, texture: 'font1' };
    default:
      return { subFont: 0, table: 1, texture: 'font1' };
  }
}

/**
 * The glyph slot drawn for a wire byte, or null when nothing is drawn (space, or a slot outside the atlas).
 * Differs from {@link widthSlotOfByte} only where the width rule substitutes: `_` keeps its own (blank) slot 63
 * (SA-MP scripts use `"_"` for an empty box text), Pricedown `!` (slot 208) draws slot 0.
 */
export function glyphSlotOfByte(byte: number, subFont: number): null | number {
  const letterId = (byte - 0x20) & 0xff;
  if (letterId === 0) {
    return null;
  }
  let slot: number;
  if (subFont !== 0) {
    slot = findSubFontCharacter(letterId, subFont);
    if (slot === 208) {
      slot = 0;
    }
  } else if (letterId === 145) {
    slot = 0x40;
  } else {
    slot = letterId > 155 ? -1 : letterId;
  }

  return slot >= 0 && slot < GLYPH_SLOTS ? slot : null;
}

const DAT_SECTION_MODE: Readonly<Record<string, DatMode>> = {
  '[PROP]': 'prop',
  '[REPLACEMENT_SPACE_CHAR]': 'space',
  '[UNPROP]': 'unprop',
};

/** Parse `data/fonts.dat` (`CFont::LoadFontValues`). Throws on a structurally wrong file (negative-first). */
export function parseFontsDat(text: string): FontsDat {
  const tables: MutableTable[] = [];
  let current: MutableTable | null = null;
  let mode: DatMode = '';
  let total = -1;
  let expectTotal = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    if (line === '') {
      continue;
    }
    if (line.startsWith('[')) {
      mode = DAT_SECTION_MODE[line] ?? '';
      expectTotal = line === '[TOTAL_FONTS]';
      if (line === '[FONT_ID]') {
        current = { prop: [], spaceChar: Number.NaN, unprop: Number.NaN };
        tables.push(current);
      }
    } else if (expectTotal) {
      total = Number(line);
      expectTotal = false;
    } else if (current !== null && /^[\d\s]+$/.test(line)) {
      applyDatNumbers(current, mode, line.split(/\s+/).map(Number));
    }
  }
  if (tables.length === 0 || (total >= 0 && total !== tables.length)) {
    throw new Error(`fonts.dat: expected ${total} fonts, found ${tables.length}`);
  }
  for (const table of tables) {
    if (table.prop.length !== GLYPH_SLOTS || !Number.isFinite(table.unprop) || !Number.isFinite(table.spaceChar)) {
      throw new Error(`fonts.dat: font table incomplete (${table.prop.length} props)`);
    }
  }

  return { tables };
}

/**
 * The width slot of a wire byte (`GetCharacterSize`, Font.cpp:731-752): the `'?'` test runs on the shifted id
 * (hits `_`), sub-fonts go through {@link findSubFontCharacter}, plain fonts send 145 to `@` and anything above
 * 155 to slot 0. The result may be 208/209 (reads `spaceChar` / `unprop`) or larger (reads 0).
 */
export function widthSlotOfByte(byte: number, subFont: number): number {
  let letterId = (byte - 0x20) & 0xff;
  if (letterId === 0x3f) {
    letterId = 0;
  }
  if (subFont !== 0) {
    return findSubFontCharacter(letterId, subFont);
  }
  if (letterId === 145) {
    return 0x40;
  }

  return letterId > 155 ? 0 : letterId;
}

function applyDatNumbers(table: MutableTable, mode: DatMode, numbers: readonly number[]): void {
  if (mode === 'prop') {
    table.prop.push(...numbers);
  } else if (mode === 'unprop') {
    table.unprop = numbers[0] ?? Number.NaN;
  } else if (mode === 'space') {
    table.spaceChar = numbers[0] ?? Number.NaN;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Unicode -> wire byte for THIS install's atlases

/**
 * What the atlases of this install hold at slots 0x60-0x8F (= wire bytes 0x80-0xAF), in slot order, read off
 * font1/font2 (samp-web/docs/NATIVE_EVIDENCE.md#native-fonts-2026-10-23): the Cyrillic letters WITHOUT a Latin look-alike glyph, plus
 * В Т М Н (twice). The western accented letters that normally live there (stock bytes 0x80-0xAF) are NOT in the
 * atlas, so `é ü ñ ç` cannot be drawn natively. Consistent with the engine's own sub-font map: byte 0x97 (letterId
 * 119) -> slot 181 = б, bytes 0xAD/0xAE -> slot 204 = Н, 0xAF -> 205 = М.
 */
export const EXTENDED_CYRILLIC = 'БФГДЖИЙЛЗЦЩВПЧШТЪЫЬЭЮЯМбфгджийлзцщвпчштъыьэюяНнм';

/** Cyrillic letters drawn with the same-shaped Latin glyph (the atlas has no separate glyph for them). */
const LOOKALIKE: Readonly<Record<string, string>> = {
  А: 'A',
  а: 'a',
  Е: 'E',
  е: 'e',
  Ё: 'E',
  ё: 'e',
  і: 'i',
  К: 'K',
  к: 'k',
  І: 'I', // eslint-disable-line
  О: 'O',
  о: 'o',
  Р: 'P',
  р: 'p',
  С: 'C',
  с: 'c',
  У: 'Y',
  у: 'y',
  Х: 'X',
  х: 'x',
};

export interface EncodedChar {
  /** True when the glyph is a stand-in (look-alike Latin for Cyrillic, base letter for an accented Latin one). */
  approximate: boolean;
  byte: number;
}

export interface NativeFontDeps {
  /**
   * Where advances come from. 'dat': FONTS.DAT everywhere (faithful to the engine, but this install's
   * FONTS.DAT is the stock western one: its Cyrillic slots are sized as western accents, e.g. wide `ц` at 10).
   * 'ink-cyrillic' (default): replace those Cyrillic slots with the glyph's measured ink extent.
   * 'ink-all': additionally, in the MENU/PRICEDOWN sub-fonts, never advance less than the ink (this install's
   * font1 Pricedown art is wider than its FONTS.DAT widths, so glyphs overlap with 'dat').
   */
  advance?: 'dat' | 'ink-all' | 'ink-cyrillic';
  dat: FontsDat;
  textures: NativeTextureSource;
}

interface Line {
  glyphs: PlacedGlyph[];
  width: number; // design units
}

// ---------------------------------------------------------------------------------------------------------------
// Font object

interface PlacedGlyph {
  colour: number;
  slot: number;
  x: number; // pen position in design units, relative to the line start
}

/** Build the font of one style, or null when its atlas is missing/unusable. */
export function createNativeFont(style: number, deps: NativeFontDeps): NativeFont | null {
  const setup = fontSetupOf(style);
  const atlas = deps.textures(setup.texture);
  const table = deps.dat.tables[setup.table];
  if (atlas === null || table === undefined || !isUsableAtlas(atlas)) {
    return null;
  }
  const mode = deps.advance ?? 'ink-cyrillic';
  const ink = mode === 'dat' ? null : measureInkAdvances(atlas);

  return {
    advanceOfSlot(slot: number, proportional: boolean): number {
      if (!proportional) {
        return table.unprop;
      }
      if (slot === 208) {
        return table.spaceChar;
      }
      if (slot === 209) {
        return table.unprop;
      }
      const measured = ink?.[slot] ?? 0;
      const dat = table.prop[slot] ?? 0;
      if (measured > 0 && isCyrillicSlot(slot)) {
        return measured;
      }

      return mode === 'ink-all' && setup.subFont !== 0 && slot !== 0 ? Math.max(dat, measured) : dat;
    },
    atlas,
    setup,
  };
}

/**
 * Unicode char -> the wire byte whose slot draws it in this install's font, or null when the atlas has no
 * glyph. Printable ASCII is the identity; Cyrillic goes through {@link EXTENDED_CYRILLIC} (own glyph) or
 * {@link LOOKALIKE}; accented Latin (the western CP1252 range) falls back to the base letter (approximate).
 * Callers that need fidelity can route strings with null results to their web-font path ({@link nativeCanDraw}).
 */
export function encodeChar(char: string): EncodedChar | null {
  const code = char.codePointAt(0) ?? 0;
  if (code >= 0x20 && code <= 0x7e) {
    return { approximate: false, byte: code };
  }
  const extended = EXTENDED_CYRILLIC.indexOf(char);
  if (extended >= 0 && char.length === 1) {
    return { approximate: false, byte: 0x80 + extended };
  }
  const look = LOOKALIKE[char];
  if (look !== undefined) {
    return { approximate: true, byte: look.charCodeAt(0) };
  }
  const base = char.normalize('NFD').charAt(0);
  if (base !== char && base.charCodeAt(0) >= 0x21 && base.charCodeAt(0) <= 0x7e) {
    return { approximate: true, byte: base.charCodeAt(0) };
  }

  return null;
}

/**
 * Per-slot advance from the glyph's right ink edge in FONTS.DAT units + 2 (the mean `width - inkRight` of the
 * Latin slots of both atlases is 1.3-2.1; JUDGEMENT), 0 for empty cells. A column counts when it has a few px of alpha > 128.
 */
export function measureInkAdvances(atlas: NativeAtlas): number[] {
  const { h, w } = cellOf(atlas);
  const out: number[] = [];
  for (let slot = 0; slot < GLYPH_SLOTS; slot++) {
    const x0 = Math.round((slot % GLYPH_COLUMNS) * w);
    const y0 = Math.round(Math.floor(slot / GLYPH_COLUMNS) * h);
    let maxX = -1;
    for (let x = x0; x < Math.min(atlas.width, Math.round(x0 + w)); x++) {
      let opaque = 0;
      for (let y = y0; y < Math.min(atlas.height, Math.round(y0 + h)); y++) {
        if ((atlas.pixels[(y * atlas.width + x) * 4 + 3] ?? 0) > 128) {
          opaque++;
        }
      }
      // A column needs a few opaque px: single stray px (dots, bleed) are not part of the glyph.
      if (opaque >= Math.max(2, Math.round(h / 20)) && x - x0 > maxX) {
        maxX = x - x0;
      }
    }
    out.push(maxX < 0 ? 0 : Math.round(((maxX + 1) * GLYPH_QUAD_WIDTH_UNITS) / w + 2));
  }

  return out;
}

/** True when every char of `text` has a native glyph (approximations count). Newlines and tabs are not text. */
export function nativeCanDraw(text: string): boolean {
  for (const char of text) {
    if (char !== '\n' && encodeChar(char) === null) {
      return false;
    }
  }

  return true;
}

/** Cell size in atlas px: 16 columns, `width / 12.8` rows. */
function cellOf(atlas: NativeAtlas): { h: number; w: number } {
  return { h: atlas.width / 12.8, w: atlas.width / GLYPH_COLUMNS };
}

// ---------------------------------------------------------------------------------------------------------------
// Layout

/** Slots whose FONTS.DAT width describes a western accent, not the Cyrillic glyph this install put there. */
function isCyrillicSlot(slot: number): boolean {
  return (slot >= 96 && slot <= 143) || (slot >= 181 && slot <= 205);
}

function isUsableAtlas(atlas: NativeAtlas): boolean {
  return atlas.width >= GLYPH_COLUMNS && atlas.height > 0 && atlas.pixels.length >= atlas.width * atlas.height * 4;
}

const WHITE = 0xffffff;

/** Split runs into lines of glyphs + the pen width, using the font's advances. Key tokens measure as `[NAME]`. */
export function layoutNativeText(
  font: NativeFont,
  runs: readonly NativeRun[],
  options: Pick<NativeTextOptions, 'color' | 'edge' | 'proportional' | 'scaleX'>,
): Line[] {
  const proportional = options.proportional ?? true;
  const edge = Math.max(options.edge ?? 0, 0);
  const lines: Line[] = [{ glyphs: [], width: 0 }];
  let line = lines[0];
  const add = (text: string, colour: number): void => {
    for (const char of text) {
      if (char === '\n') {
        line = { glyphs: [], width: 0 };
        lines.push(line);
        continue;
      }
      const encoded = encodeChar(char) ?? { approximate: true, byte: 0x3f };
      const glyph = glyphSlotOfByte(encoded.byte, font.setup.subFont);
      const advance =
        (font.advanceOfSlot(widthSlotOfByte(encoded.byte, font.setup.subFont), proportional) + edge) * options.scaleX;
      if (glyph !== null) {
        line.glyphs.push({ colour, slot: glyph, x: line.width });
      }
      line.width += advance;
    }
  };
  for (const run of runs) {
    if (run.kind === 'newline') {
      line = { glyphs: [], width: 0 };
      lines.push(line);
    } else if (run.kind === 'key') {
      add(`[${run.name}]`, options.color ?? WHITE);
    } else {
      add(run.text, run.color ?? options.color ?? WHITE);
    }
  }

  return lines;
}

/** Width of the widest line in design units (the native-width analogue of `nativeTextWidth`). */
export function measureNativeText(
  font: NativeFont,
  runs: readonly NativeRun[],
  options: Pick<NativeTextOptions, 'edge' | 'proportional' | 'scaleX'>,
): number {
  return layoutNativeText(font, runs, options).reduce((widest, l) => Math.max(widest, l.width), 0);
}

/** A plain string as runs (`\n` splits lines). */
export function plainRuns(text: string, color: null | number = null): NativeRun[] {
  return [{ color, kind: 'text', text }];
}

// ---------------------------------------------------------------------------------------------------------------
// Rasteriser

/**
 * Render runs into a bitmap. Output px = design units x `pxPerUnit`. Glyphs are sampled bilinearly from their
 * own cell only (no bleed from the neighbours), composited "over" in straight alpha: shadow/outline passes in the
 * drop colour first, then the fill. A degenerate request (non-finite/non-positive scale, empty text) yields a
 * 1x1 transparent bitmap rather than throwing, like the overlay's other guards.
 */
export function renderNativeText(
  font: NativeFont,
  runs: readonly NativeRun[],
  options: NativeTextOptions,
): NativeBitmap {
  const pxX = positive(options.pxPerUnitX, 1);
  const pxY = positive(options.pxPerUnitY, 1);
  const scaleX = positive(options.scaleX, 0);
  const scaleY = positive(options.scaleY, 0);
  const empty: NativeBitmap = {
    data: new Uint8ClampedArray(4),
    height: 1,
    inkBottomPx: 0,
    lineHeightPx: 0,
    originX: 0,
    originY: 0,
    textWidthPx: 0,
    width: 1,
  };
  if (scaleX === 0 || scaleY === 0) {
    return empty;
  }
  const edge = Math.max(options.edge ?? 0, 0);
  const shadow = edge > 0 ? 0 : Math.max(options.shadow ?? 0, 0);
  const lines = layoutNativeText(font, runs, {
    color: options.color,
    edge,
    proportional: options.proportional,
    scaleX,
  });
  const widest = lines.reduce((m, l) => Math.max(m, l.width), 0);
  if (widest === 0 && lines.every((l) => l.glyphs.length === 0)) {
    return empty;
  }
  const align = options.align ?? 'left';
  const linePitchPx = LINE_PITCH_UNITS_PER_SCALE_Y * scaleY * pxY;
  const quadHPx = GLYPH_QUAD_HEIGHT_UNITS * scaleY * pxY;
  const quadWPx = GLYPH_QUAD_WIDTH_UNITS * scaleX * pxX;
  // Pen start of a line relative to the anchor (design units).
  const startOf = (line: Line): number => (align === 'center' ? -line.width / 2 : align === 'right' ? -line.width : 0);
  const reachX = Math.max(edge, shadow) * scaleX * pxX;
  const reachY = Math.max(edge, shadow) * scaleY * pxY;
  const padL = Math.ceil(reachX) + 1;
  const padT = Math.ceil(reachY) + 1;
  const leftmost = Math.min(...lines.map((l) => startOf(l)));
  const rightmost = Math.max(...lines.map((l) => startOf(l) + Math.max(l.width, quadWPx / pxX)));
  const originX = padL + Math.ceil(-leftmost * pxX);
  const width = Math.max(1, originX + Math.ceil(rightmost * pxX) + Math.ceil(reachX) + 2);
  const height = Math.max(1, Math.ceil(padT + (lines.length - 1) * linePitchPx + quadHPx + reachY + 2));
  const inkBottomPx = padT + (lines.length - 1) * linePitchPx + quadHPx + reachY;
  const data = new Uint8ClampedArray(width * height * 4);
  const { h: cellH, w: cellW } = cellOf(font.atlas);

  const stamp = (offsetXpx: number, offsetYpx: number, drop: null | { alpha: number; rgb: number }): void => {
    lines.forEach((line, lineIndex) => {
      for (const glyph of line.glyphs) {
        const rgb = drop === null ? glyph.colour : drop.rgb;
        const alpha = drop === null ? (options.alpha ?? 1) : drop.alpha;
        const left = originX + (startOf(line) + glyph.x) * pxX + offsetXpx;
        const top = padT + lineIndex * linePitchPx + offsetYpx;
        const short = glyph.slot >= SHORT_ROW_START_SLOT;
        blitGlyph({
          alpha,
          atlas: font.atlas,
          cellH,
          cellW,
          destH: short ? SHORT_ROW_HEIGHT_UNITS * scaleY * pxY : quadHPx,
          destW: quadWPx,
          dst: data,
          dstW: width,
          left,
          rgb,
          short,
          slot: glyph.slot,
          top,
        });
      }
    });
  };

  const dropRgb = options.dropColor ?? 0x000000;
  const drop = { alpha: options.dropAlpha ?? 1, rgb: dropRgb };
  if (edge > 0) {
    for (const [dx, dy] of EIGHT_WAYS) {
      stamp(dx * edge * scaleX * pxX, dy * edge * scaleY * pxY, drop);
    }
  } else if (shadow > 0) {
    stamp(shadow * scaleX * pxX, shadow * scaleY * pxY, drop);
  }
  stamp(0, 0, null);

  return {
    data,
    height,
    inkBottomPx,
    lineHeightPx: linePitchPx,
    originX,
    originY: padT,
    textWidthPx: widest * pxX,
    width,
  };
}

const EIGHT_WAYS: readonly (readonly [number, number])[] = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
];

export interface BlitCanvasLike {
  getContext(kind: '2d'): null | {
    createImageData(w: number, h: number): ImageDataLike;
    putImageData(d: unknown, x: number, y: number): void;
  };
}

export interface Canvas2DLike {
  drawImage(image: unknown, dx: number, dy: number): void;
}

export interface ImageDataLike {
  data: Uint8ClampedArray;
}

interface BlitArgs {
  alpha: number;
  atlas: NativeAtlas;
  cellH: number;
  cellW: number;
  destH: number;
  destW: number;
  dst: Uint8ClampedArray;
  dstW: number;
  left: number;
  rgb: number;
  short: boolean;
  slot: number;
  top: number;
}

// ---------------------------------------------------------------------------------------------------------------
// Canvas hand-off (structural, so tests inject fakes)

/**
 * Blit a bitmap with its anchor at (`anchorX`, `anchorY`): a scratch canvas from `makeCanvas` (an
 * OffscreenCanvas or `document.createElement('canvas')`), `putImageData`, then `drawImage` (so the target's own
 * compositing and transform apply). Returns false when no 2D context could be made.
 */
export function drawNativeBitmap(
  target: Canvas2DLike,
  makeCanvas: (width: number, height: number) => BlitCanvasLike,
  bitmap: NativeBitmap,
  anchorX: number,
  anchorY: number,
): boolean {
  const scratch = makeCanvas(bitmap.width, bitmap.height);
  const context = scratch.getContext('2d');
  if (context === null) {
    return false;
  }
  const image = context.createImageData(bitmap.width, bitmap.height);
  image.data.set(bitmap.data);
  context.putImageData(image, 0, 0);
  target.drawImage(scratch, anchorX - bitmap.originX, anchorY - bitmap.originY);

  return true;
}

function blitGlyph(a: BlitArgs): void {
  const { atlas, dst, dstW } = a;
  const dstH = dst.length / 4 / dstW;
  const cellX = (a.slot % GLYPH_COLUMNS) * a.cellW;
  const cellY = Math.floor(a.slot / GLYPH_COLUMNS) * a.cellH;
  // Source rect: the whole cell (the last row is only 0.8 tall; clamp to the texture).
  const srcH = Math.min(a.short ? a.cellH * 0.8 : a.cellH, atlas.height - cellY);
  const x0 = Math.max(0, Math.floor(a.left));
  const x1 = Math.min(dstW, Math.ceil(a.left + a.destW));
  const y0 = Math.max(0, Math.floor(a.top));
  const y1 = Math.min(dstH, Math.ceil(a.top + a.destH));
  const r = (a.rgb >> 16) & 0xff;
  const g = (a.rgb >> 8) & 0xff;
  const b = a.rgb & 0xff;
  for (let y = y0; y < y1; y++) {
    const v = ((y + 0.5 - a.top) / a.destH) * srcH;
    for (let x = x0; x < x1; x++) {
      const u = ((x + 0.5 - a.left) / a.destW) * a.cellW;
      const coverage = sampleAlpha(atlas, cellX, cellY, a.cellW, srcH, u, v) * a.alpha;
      if (coverage <= 0) {
        continue;
      }
      const i = (y * dstW + x) * 4;
      const da = (dst[i + 3] ?? 0) / 255;
      const outA = coverage + da * (1 - coverage);
      dst[i] = (r * coverage + (dst[i] ?? 0) * da * (1 - coverage)) / outA;
      dst[i + 1] = (g * coverage + (dst[i + 1] ?? 0) * da * (1 - coverage)) / outA;
      dst[i + 2] = (b * coverage + (dst[i + 2] ?? 0) * da * (1 - coverage)) / outA;
      dst[i + 3] = outA * 255;
    }
  }
}

function positive(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Bilinear alpha (0..1) at cell-relative (u, v) px, clamped to the cell. */
function sampleAlpha(
  atlas: NativeAtlas,
  cellX: number,
  cellY: number,
  cellW: number,
  cellH: number,
  u: number,
  v: number,
): number {
  const fu = Math.min(Math.max(u - 0.5, 0), cellW - 1);
  const fv = Math.min(Math.max(v - 0.5, 0), cellH - 1);
  const ix = Math.floor(fu);
  const iy = Math.floor(fv);
  const tx = fu - ix;
  const ty = fv - iy;
  const at = (px: number, py: number): number => {
    const x = Math.min(Math.round(cellX + Math.min(px, Math.floor(cellW) - 1)), atlas.width - 1);
    const y = Math.min(Math.round(cellY + Math.min(py, Math.floor(cellH) - 1)), atlas.height - 1);

    return (atlas.pixels[(y * atlas.width + x) * 4 + 3] ?? 0) / 255;
  };
  const top = at(ix, iy) * (1 - tx) + at(ix + 1, iy) * tx;
  const bottom = at(ix, iy + 1) * (1 - tx) + at(ix + 1, iy + 1) * tx;

  return top * (1 - ty) + bottom * ty;
}
