import type { SpriteResolver } from './textdraw-overlay';
import type { TextdrawColour } from './types';

/**
 * Style-4 sprites that are genuinely one flat opaque colour in the shipped
 * game archives (every texel of mip 0 identical, alpha 255 — verified by
 * decoding models/txd/LD_*.txd; see textdraw-sprites-2026-10-23 (historical report, removed)).
 * Keys are lowercase `txd:texture`. NOTE `ld_bum:blkdot`, `ld_drv:blkdot` and
 * `ld_plan:blkdot` are WHITE despite the name; only `black` is black.
 * Anything not listed here is NOT assumed flat and keeps the placeholder.
 */
const SOLID_SPRITE_BASE: ReadonlyMap<string, TextdrawColour> = new Map([
  ['ld_bum:blkdot', { a: 255, b: 255, g: 255, r: 255 }],
  ['ld_drv:blkdot', { a: 255, b: 255, g: 255, r: 255 }],
  ['ld_dual:black', { a: 255, b: 0, g: 0, r: 0 }],
  ['ld_dual:white', { a: 255, b: 255, g: 255, r: 255 }],
  ['ld_plan:blkdot', { a: 255, b: 255, g: 255, r: 255 }],
  ['ld_spac:black', { a: 255, b: 0, g: 0, r: 0 }],
  ['ld_spac:white', { a: 255, b: 255, g: 255, r: 255 }],
]);

/**
 * The on-screen colour of a flat sprite: the texture colour modulated by the
 * textdraw's `LetterColour` (SA-MP's TextDrawColor tints sprites; the alpha
 * byte is the sprite opacity). Null when the sprite is not a known flat one.
 */
export function solidSpriteColour(spriteText: string, tint: TextdrawColour): null | TextdrawColour {
  const base = SOLID_SPRITE_BASE.get(spriteKey(spriteText));
  if (base === undefined) {
    return null;
  }

  return {
    a: modulate(base.a, tint.a),
    b: modulate(base.b, tint.b),
    g: modulate(base.g, tint.g),
    r: modulate(base.r, tint.r),
  };
}

/** Multiply one 0..255 channel by a 0..255 tint channel, rounded. */
function modulate(base: number, tint: number): number {
  return Math.round((base * tint) / 255);
}

/** `txd:texture` normalised for lookup (TXD names are case-insensitive). */
function spriteKey(text: string): string {
  return text.trim().toLowerCase();
}

/**
 * {@link SpriteResolver} for the flat sprites above: a one-colour gradient
 * (the seam returns a CSS `background-image`, and a gradient is the image form
 * of a solid colour). Unknown sprites return null — no invented art.
 */
export const solidSpriteResolver: SpriteResolver = (view) => {
  const colour = solidSpriteColour(view.text, view.draw.LetterColour);
  if (colour === null) {
    return null;
  }
  const css = `rgba(${colour.r}, ${colour.g}, ${colour.b}, ${(colour.a / 255).toFixed(3)})`;

  return `linear-gradient(${css}, ${css})`;
};

/**
 * {@link solidSpriteResolver} that draws nothing (`'none'`) instead of asking
 * for the dev placeholder: the layer default when no TXD-backed resolver is
 * wired, so a raw `txd:texture` name never appears on screen.
 */
export const solidOrHiddenSpriteResolver: SpriteResolver = (view) => solidSpriteResolver(view) ?? 'none';
