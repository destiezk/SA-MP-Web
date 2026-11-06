/**
 * How the 1-byte chars of a GXT table are read.
 *
 * A GXT stores no encoding: every string is bytes that the game font maps to glyphs (`CFont` picks the glyph from
 * the byte alone, gta-reversed `Font.cpp` `FindSubFontCharacter`), so a localisation can park its alphabet in the
 * ASCII range. Two layouts exist in the installs this client meets:
 *
 * - `latin`: the western tables (`american`, `french`, `german`, `italian`, `spanish`). ASCII plus the font's accent
 *   slots at `0x80..0xB0` (see {@link WESTERN_ACCENTS}) and `_` as a non-breaking space.
 * - `cyrillic-1c`: the Russian (1C/Buka) build's table, shipped under the name `american.gxt`. Its Cyrillic letters sit
 *   on lookalike or arbitrary ASCII slots, so `LOC CAHTOC` means "ЛОС САНТОС". Read as ASCII it is gibberish.
 *
 * `~x~` tokens (colours, `~n~`, `~k~~PED_FIREWEAPON~` key names, `~1~` numbers) are control data and never decoded.
 */
export type GxtScript = 'cyrillic-1c' | 'latin';

/**
 * Western font slots, `0x80` first. Verified against the bytes of all four western tables (`0x9E` is the `é` of
 * "Little México", `0xAC` the `ü` of "Drücke", `0xAE` the `ñ` of "señorita", `0xAF` the `¿` of Spanish "¿te interesa?").
 * The Spanish `¡` is not up here: it sits on the ASCII slot `^` ({@link INVERTED_EXCLAMATION_SLOT}).
 */
const WESTERN_ACCENTS = 'ÀÁÂÄÆÇÈÉÊËÌÍÎÏÒÓÔÖÙÚÛÜßàáâäæçèéêëìíîïòóôöùúûüÑñ¿';

const WESTERN_FIRST = 0x80;

const INVERTED_EXCLAMATION_SLOT = '^';

const NON_BREAKING_SPACE = ' ';

/**
 * Russian 1C letter slots (uppercase ASCII bytes carry Cyrillic capitals; the text is all-caps).
 * `И`/`Й`, `Ш`/`Щ` and `З`/`Э` share one slot in the data ("ВОСТОЧНЫЙ" and "ХИМИЧЕСКИЙ" both end in `N`), so the
 * table reads each as its commoner letter; `Ё` is `Е`. `I` is the one letter left as a Latin `I`.
 */
const CYRILLIC_1C: Readonly<Record<string, string>> = {
  A: 'А',
  B: 'В',
  C: 'С',
  D: 'Д',
  E: 'Е',
  F: 'Г',
  G: 'Ж',
  H: 'Н',
  J: 'Ь',
  K: 'К',
  L: 'Л',
  M: 'М',
  N: 'И',
  O: 'О',
  P: 'Р',
  Q: 'Ц',
  R: 'Я',
  S: 'Ы',
  T: 'Т',
  U: 'Ю',
  V: 'Ф',
  W: 'Ш',
  X: 'Х',
  Y: 'У',
  Z: 'П',
};

/** Digit slots that carry a letter when a capital follows them ("4EPHOE" is "ЧЕРНОЕ", "AK47" stays a number). */
const CYRILLIC_1C_DIGITS: Readonly<Record<string, string>> = { 3: 'З', 4: 'Ч', 6: 'Б' };

/** Fewer letters than this is not enough to call a table's script. */
const MIN_LETTERS_FOR_SCRIPT = 500;

/** A localised table with this share of lowercase letters or less is the all-caps Russian layout. */
const MAX_LOWERCASE_SHARE = 0.05;

const TOKEN = /(~[^~]*~)/;

/** One raw (byte-per-char) GXT string as readable Unicode for the table's script; `~x~` tokens are kept verbatim. */
export function decodeGxtText(raw: string, script: GxtScript): string {
  return raw
    .split(TOKEN)
    .map((part, index) => (index % 2 === 1 ? part : script === 'latin' ? decodeLatin(part) : decodeCyrillic1c(part)))
    .join('');
}

/**
 * The script of a table from its raw strings: the western tables are mostly lowercase (89-92% in the install), the
 * Russian one almost never is (0.3%, and what lowercase it has is the `~z~`-style codes outside the text).
 */
export function detectGxtScript(rawStrings: Iterable<string>): GxtScript {
  let lower = 0;
  let upper = 0;
  for (const raw of rawStrings) {
    for (const part of raw.split(TOKEN)) {
      if (part.startsWith('~')) continue;
      for (let i = 0; i < part.length; i += 1) {
        const code = part.charCodeAt(i);
        if (code >= 97 && code <= 122) lower += 1;
        else if (code >= 65 && code <= 90) upper += 1;
      }
    }
  }
  const letters = lower + upper;

  return letters >= MIN_LETTERS_FOR_SCRIPT && lower / letters <= MAX_LOWERCASE_SHARE ? 'cyrillic-1c' : 'latin';
}

function decodeCyrillic1c(text: string): string {
  const letterDigit = letterDigits(text);
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    out += char === '_' ? NON_BREAKING_SPACE : letterDigit[i] ? CYRILLIC_1C_DIGITS[char] : (CYRILLIC_1C[char] ?? char);
  }

  return out;
}

function decodeLatin(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const code = text.charCodeAt(i);
    const accent = code >= WESTERN_FIRST ? WESTERN_ACCENTS[code - WESTERN_FIRST] : undefined;
    out += char === '_' ? NON_BREAKING_SPACE : char === INVERTED_EXCLAMATION_SLOT ? '¡' : (accent ?? char);
  }

  return out;
}

/**
 * Which `3`/`4`/`6` of `text` are letters: one directly before a capital or another letter-digit ("4EPHOE", "6SK",
 * the `3 3` of "X33EP"), or directly after a capital or letter-digit when no digit follows ("И3" is "ИЗ", "ЧЕРЕ3" is
 * "ЧЕРЕЗ"). A digit after a capital with a digit behind it stays a number ("AK47"), as does one next to a space.
 */
function letterDigits(text: string): boolean[] {
  const isLetterSlot = (index: number, flags: boolean[]): boolean => /[A-Z]/.test(text[index] ?? '') || flags[index];
  const flags: boolean[] = new Array<boolean>(text.length).fill(false);
  for (let i = text.length - 1; i >= 0; i -= 1) {
    flags[i] = text[i] in CYRILLIC_1C_DIGITS && isLetterSlot(i + 1, flags);
  }
  for (let i = 0; i < text.length; i += 1) {
    flags[i] ||= text[i] in CYRILLIC_1C_DIGITS && isLetterSlot(i - 1, flags) && !/\d/.test(text[i + 1] ?? '');
  }

  return flags;
}
