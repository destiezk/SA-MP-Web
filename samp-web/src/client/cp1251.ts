/**
 * Windows-1251 at the session boundary. The frozen netcode codecs move strings
 * as one char per byte (latin1 in, `c & 0xff` out), so a Russian server's
 * "Регистрация" arrives as "Ðåãèñòðàöèÿ" and typed Cyrillic is truncated. The
 * session re-decodes inbound strings with {@link fromWireString} and encodes
 * outbound text with {@link toWireString} (a latin1 "byte string" the frozen
 * encoder passes through verbatim). No dependencies; the table matches the
 * query-string one in `raknet/query.ts` (not imported: that file pulls node:dgram).
 *
 * Text encoding is a per-session choice ({@link TextEncoding}): a real SA-MP client
 * draws the wire byte through the game font, so 0xE9 is Cyrillic on a Russian setup
 * and Latin on a Western one. `windows-1251` / `windows-1252` force one codec both
 * ways; `auto` picks per string (heuristic documented on {@link fromWireString}).
 */

export type TextEncoding = "auto" | "windows-1251" | "windows-1252";
export const TEXT_ENCODINGS: readonly TextEncoding[] = ["auto", "windows-1251", "windows-1252"];

/** CP1251 0x80-0xFF -> Unicode (0x98 is undefined in CP1251 and passes through as U+0098). */
export const CP1251_HIGH =
  "ЂЃ‚ѓ„…†‡€‰Љ‹ЊЌЋЏ" +
  "ђ‘’“”•–—\u0098™љ›њќћџ" +
  " ЎўЈ¤Ґ¦§Ё©Є«¬­®Ї" +
  "°±Ііґµ¶·ё№є»јЅѕї" +
  "АБВГДЕЖЗИЙКЛМНОП" +
  "РСТУФХЦЧШЩЪЫЬЭЮЯ" +
  "абвгдежзийклмноп" +
  "рстуфхцчшщъыьэюя";

const UNICODE_TO_CP1251: ReadonlyMap<string, number> = new Map(
  Array.from(CP1251_HIGH, (ch, i): [string, number] => [ch, 0x80 + i]),
);

/** CP1252 0x80-0x9F -> Unicode (0xA0-0xFF are Latin-1 = identity). Undefined slots pass through as U+0081 etc., like TextDecoder. */
export const CP1252_80_9F =
  "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F" +
  "\u0090‘’“”•–—˜™š›œ\u009DžŸ";

const UNICODE_TO_CP1252_80_9F: ReadonlyMap<string, number> = new Map(
  Array.from(CP1252_80_9F, (ch, i): [string, number] => [ch, 0x80 + i]),
);

const WORD = /\p{L}+/gu;
const LATIN_LETTER = /\p{Script=Latin}/u;
const CYRILLIC_LETTER = /\p{Script=Cyrillic}/u;
const CYRILLIC_CHAR = /[\u0400-\u04ff]/u;

function decode1251(wire: string): string {
  let out = "";
  for (let i = 0; i < wire.length; i++) {
    const c = wire.charCodeAt(i);
    out += c < 0x80 ? wire[i] : CP1251_HIGH[c - 0x80];
  }
  return out;
}

function decode1252(wire: string): string {
  let out = "";
  for (let i = 0; i < wire.length; i++) {
    const c = wire.charCodeAt(i);
    out += c >= 0x80 && c < 0xa0 ? CP1252_80_9F[c - 0x80] : wire[i];
  }
  return out;
}

/** True when some letter-run holds both Latin and Cyrillic letters ("Espaсol"): essentially never legitimate. */
function hasMixedScriptWord(text: string): boolean {
  for (const [word] of text.matchAll(WORD)) {
    if (LATIN_LETTER.test(word) && CYRILLIC_LETTER.test(word)) return true;
  }
  return false;
}

/**
 * A pure-Cyrillic word of 3+ letters with a lowercase letter is Russian/Ukrainian: Western text has no
 * word of three accented letters in a row (all-caps "ÄÖÜ" has no lowercase and does not count).
 */
const STRONG_CYRILLIC_WORD = /^\p{Script=Cyrillic}{3,}$/u;
const LOWERCASE_LETTER = /\p{Ll}/u;

function hasStrongCyrillicWord(text: string): boolean {
  for (const [word] of text.matchAll(WORD)) {
    if (STRONG_CYRILLIC_WORD.test(word) && LOWERCASE_LETTER.test(word)) return true;
  }
  return false;
}

/**
 * Auto rule for one line. CP1251 unless that decode mixes scripts inside a word (never legitimate).
 * Then: no solid Cyrillic word elsewhere in the line -> the whole line is CP1252 (a Western line:
 * "Espaсol" -> "Español", lone accents like "ñ" in the same line follow). With a solid Cyrillic word
 * (3+ letters incl. a lowercase one) the line is Russian text around a homoglyph name
 * ("Игрок Rаvеn купил ..."): only the mixed words flip to CP1252 and the Russian stays Russian.
 * A mixed word flips only when its Cyrillic letters are not the majority ("Rаvеn" 2 of 5 and a
 * 1:1 tie flip; "дeла", "oчень", "Kак" keep their Cyrillic: a Russian word with a Latin look-alike).
 * Words are decoded 1:1 so match indices line up with the wire string.
 */
function decodeAuto(line: string): string {
  const cyrillic = decode1251(line);
  if (!hasMixedScriptWord(cyrillic)) return cyrillic;
  if (!hasStrongCyrillicWord(cyrillic)) return decode1252(line);
  return cyrillic.replace(WORD, (word, index: number) =>
    flipsToWestern(word) ? decode1252(line.slice(index, index + word.length)) : word,
  );
}

/** A mixed-script word is Western (CP1252) unless most of its letters are Cyrillic. */
function flipsToWestern(word: string): boolean {
  if (!LATIN_LETTER.test(word) || !CYRILLIC_LETTER.test(word)) return false;
  let latin = 0;
  let cyrillic = 0;
  for (const letter of word) {
    if (LATIN_LETTER.test(letter)) latin++;
    else if (CYRILLIC_LETTER.test(letter)) cyrillic++;
  }
  return cyrillic <= latin;
}

/**
 * Inbound: a string the frozen decoder produced (every char is a byte 0-255)
 * -> real Unicode text. Idempotent: any char above 0xFF proves the string was
 * already decoded and it is returned unchanged; ASCII is untouched.
 *
 * `windows-1251` (the default here) / `windows-1252` force one codec. `auto`
 * decodes per LINE (a dialog body is one string whose rows may come from
 * different language files: Stunt Earth sends "Русский" as CP1251 bytes next to
 * "Español" as CP1252 bytes, so one decision for the whole body would break one of
 * them): a line is CP1251 unless that decode has a letter-run mixing Latin and
 * Cyrillic letters, in which case the whole line is CP1252. Limits: a line with no
 * ASCII letter next to a high byte (a lone "é", "ñ", an all-accent word) decodes
 * as CP1251 (Cyrillic); a line whose only Cyrillic is a mixed-script word (Latin
 * homoglyph, "рrivet", the player name "Rаvеn" = bytes 52 E0 76 E5 6E) is read as
 * CP1252 ("Ràvån") - but when the same line also holds a solid Cyrillic word (3+ letters,
 * one lowercase) only the mixed words flip and the Russian stays Russian; CP1250/other pages
 * are not detected
 * (Romanian "ă" arrives as 0xE3 = "ã" in CP1252). Force a mode if that bites.
 * A second pass is a no-op for every outcome: CP1252 output <= 0xFF equals the
 * input bytes (the rule picks CP1252 again), CP1251 output <= 0xFF has no Cyrillic.
 */
export function fromWireString(wire: string, encoding: TextEncoding = "windows-1251"): string {
  let high = false;
  for (let i = 0; i < wire.length; i++) {
    const c = wire.charCodeAt(i);
    if (c > 0xff) return wire;
    if (c >= 0x80) high = true;
  }
  if (!high) return wire;
  if (encoding === "windows-1251") return decode1251(wire);
  if (encoding === "windows-1252") return decode1252(wire);
  return wire.replace(/[^\n]+/g, decodeAuto);
}

/** Unicode text -> latin1 byte string for one codec; unrepresentable code points become one "?". */
function encodeWith(text: string, high: (ch: string) => number | undefined): string {
  let out = "";
  for (const ch of text.normalize("NFC")) {
    const c = ch.charCodeAt(0);
    if (ch.length === 1 && c < 0x80) out += ch;
    else out += String.fromCharCode(high(ch) ?? 0x3f);
  }
  return out;
}

const encode1251 = (ch: string): number | undefined => UNICODE_TO_CP1251.get(ch);
const encode1252 = (ch: string): number | undefined => {
  const c = ch.charCodeAt(0);
  return ch.length === 1 && c >= 0xa0 && c <= 0xff ? c : UNICODE_TO_CP1252_80_9F.get(ch);
};

/**
 * Outbound: Unicode text -> a latin1 byte string, ready for the frozen encoder.
 * `auto` encodes per string: any Cyrillic char -> CP1251, otherwise CP1252 (so
 * "Español" goes out as the Western bytes). Characters the chosen codec cannot
 * represent become "?" (one per code point, so an emoji is a single "?"). Text is
 * NFC-normalised first: pasted decomposed text ("и" + U+0306, "e" + U+0301) would
 * otherwise lose its combining mark to "?". ASCII is untouched. Limit: a string without Cyrillic but with CP1251-only symbols
 * ("№") becomes "?" under auto.
 */
export function toWireString(text: string, encoding: TextEncoding = "windows-1251"): string {
  if (encoding === "auto") return encodeWith(text, CYRILLIC_CHAR.test(text) ? encode1251 : encode1252);
  return encodeWith(text, encoding === "windows-1252" ? encode1252 : encode1251);
}

/** Outbound bytes (for the hand-built RPC 50 body). */
export function toCp1251Bytes(text: string, encoding: TextEncoding = "windows-1251"): Uint8Array {
  const wire = toWireString(text, encoding);
  const bytes = new Uint8Array(wire.length);
  for (let i = 0; i < wire.length; i++) bytes[i] = wire.charCodeAt(i);
  return bytes;
}

/**
 * The characters of `text` that {@link toWireString} would turn into "?" (distinct, in order of first
 * appearance; a literal "?" is not reported). Same per-code-point decision as the encoder, so the UI
 * can tell the user what the server will really receive.
 */
export function unrepresentableChars(text: string, encoding: TextEncoding = "windows-1251"): string[] {
  const wire = toWireString(text, encoding);
  const lost = new Set<string>();
  let index = 0;
  for (const ch of text.normalize("NFC")) {
    if (wire[index++] === "?" && ch !== "?") lost.add(ch);
  }
  return [...lost];
}

/**
 * One character -> the wire byte the native client would index its font table with: Latin-1 as is,
 * Cyrillic through CP1251, the CP1252 0x80-0x9F symbols, else 0x3F ("?"). Used for glyph-width
 * lookups (FONTS.DAT is indexed by the byte, not by the Unicode code point).
 */
export function wireByteOf(char: string): number {
  const c = char.codePointAt(0) ?? 0x3f;
  if (c <= 0xff) return c;
  return UNICODE_TO_CP1251.get(char) ?? UNICODE_TO_CP1252_80_9F.get(char) ?? 0x3f;
}
