/**
 * Web font stacks for server text drawn in the SA font roles (textdraw styles, GameText). The named
 * faces approximate GOTHIC / SUBTITLES / MENU / PRICEDOWN and are system fonts, plus the bundled
 * Latin-only SixCaps for the HUD zone font. Every stack ends in Cyrillic-capable system families and a
 * generic one, so Russian/Ukrainian text keeps a consistent face even where the first-choice family is
 * missing (Linux) or Latin-only (SixCaps); no font files are added.
 */
const CYRILLIC_SERIF = '"Noto Serif", "DejaVu Serif", "Liberation Serif"';
const CYRILLIC_SANS = '"Helvetica Neue","Noto Sans", "DejaVu Sans", "Liberation Sans"';
const CYRILLIC_MONO = 'Menlo, Consolas, "Noto Sans Mono", "DejaVu Sans Mono", "Liberation Mono"';

export const GOTHIC_STACK = `Georgia, "Times New Roman", ${CYRILLIC_SERIF}, serif`;
export const SUBTITLES_STACK = `"Arial Black", "Segoe UI", Arial, ${CYRILLIC_SANS}, sans-serif`;
export const MENU_STACK = `"Arial Narrow", Arial, ${CYRILLIC_SANS}, sans-serif`;
export const PRICEDOWN_STACK = `Impact, "Arial Black", ${CYRILLIC_SANS}, sans-serif`;
export const MONOSPACE_STACK = `"Courier New", ${CYRILLIC_MONO}, monospace`;

/** The HUD zone font (bundled, Latin-only) first, then the PRICEDOWN stand-ins that carry Cyrillic. */
export function pricedownHudStack(zoneFont: string): string {
  return `'${zoneFont}', ${PRICEDOWN_STACK}`;
}
