import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  CP1251_HIGH,
  CP1252_80_9F,
  fromWireString,
  TEXT_ENCODINGS,
  toCp1251Bytes,
  toWireString,
  unrepresentableChars,
  wireByteOf,
} from "./cp1251.js";

/** What the frozen decoder hands the session: one char per byte. */
function latin1(bytes: ArrayLike<number>): string {
  return String.fromCharCode(...Array.from(bytes));
}

describe("cp1251 negatives", () => {
  it("maps characters CP1251 cannot represent to '?' (one per code point)", () => {
    assert.equal(toWireString("日本語"), "???");
    assert.equal(toWireString("a😀b"), "a?b");
    assert.equal(toWireString("À"), "?"); // Latin-1 A-grave is not in CP1251
    assert.equal(toWireString("Ā"), "?");
    assert.equal(toWireString("\uD800"), "?"); // lone surrogate
    assert.deepEqual([...toCp1251Bytes("€x")], [0x88, 0x78]); // euro IS in CP1251
    assert.deepEqual([...toCp1251Bytes("ß")], [0x3f]);
  });

  it("does not decode a string twice (any char above 0xFF proves it is already decoded)", () => {
    const once = fromWireString(latin1([0xd0, 0xe5, 0xe3, 0xe8, 0xf1, 0xf2])); // "Регист"
    assert.equal(once, "Регист");
    assert.equal(fromWireString(once), once);
    assert.equal(fromWireString("Привет, mixed é text"), "Привет, mixed é text"); // untouched, not re-mapped
  });

  it("is idempotent on strings whose CP1251 decode stays <= 0xFF", () => {
    const wire = latin1([0xa0, 0xa4, 0xa6, 0xa7, 0xa9, 0xab, 0xac, 0xad, 0xae, 0xb0, 0xb1, 0xb5, 0xb6, 0xb7, 0xbb, 0x98]);
    const once = fromWireString(wire);
    assert.equal(once, wire);
    assert.equal(fromWireString(once), once);
  });

  it("handles empty and odd input", () => {
    assert.equal(fromWireString(""), "");
    assert.equal(toWireString(""), "");
    assert.equal(toCp1251Bytes("").length, 0);
    assert.equal(fromWireString("\u0000\u0001\n\t"), "\u0000\u0001\n\t");
    assert.equal(toWireString("\u0000\n\t"), "\u0000\n\t");
    assert.equal(toWireString("{FF0000}"), "{FF0000}");
    assert.equal(fromWireString("{FF0000}"), "{FF0000}");
  });

  it("leaves ASCII byte-identical in both directions", () => {
    let ascii = "";
    for (let c = 0; c < 0x80; c++) ascii += String.fromCharCode(c);
    assert.equal(fromWireString(ascii), ascii);
    assert.equal(toWireString(ascii), ascii);
    assert.deepEqual([...toCp1251Bytes(ascii)], Array.from({ length: 0x80 }, (_, i) => i));
  });
});

describe("text encoding negatives", () => {
  it("keeps ASCII byte-identical in every mode and direction", () => {
    const ascii = "{FFFFFF}Hello ~r~world 100%\n\t";
    for (const mode of TEXT_ENCODINGS) {
      assert.equal(fromWireString(ascii, mode), ascii);
      assert.equal(toWireString(ascii, mode), ascii);
    }
  });

  it("never re-decodes a string that already has a char above 0xFF (every mode)", () => {
    for (const mode of TEXT_ENCODINGS) {
      assert.equal(fromWireString("Русский\n" + latin1([0x45, 0xf1]), mode), "Русский\nE\u00f1");
      assert.equal(fromWireString("Español €", mode), "Español €");
    }
  });

  it("second auto pass over its own output is a no-op (CP1252 and CP1251 outcomes)", () => {
    for (const wire of [latin1([0x45, 0x73, 0x70, 0x61, 0xf1, 0x6f, 0x6c]), latin1([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]), "x" + latin1([0xb0, 0xab, 0xbb])]) {
      const once = fromWireString(wire, "auto");
      assert.equal(fromWireString(once, "auto"), once);
    }
  });

  it("documented limit: with no ASCII letter next to the high byte, auto stays CP1251", () => {
    assert.equal(fromWireString(latin1([0xe9]), "auto"), "й"); // lone 'é' reads as Cyrillic
    assert.equal(fromWireString(latin1([0xd1, 0xd1]), "auto"), "СС"); // 'ÑÑ'
    assert.equal(fromWireString(latin1([0xe0]) + " (1)", "auto"), "а (1)");
  });

  it("documented limit: a Russian word with a Latin homoglyph is flipped to CP1252", () => {
    assert.equal(fromWireString(latin1([0xf0, 0x72, 0x69, 0x76, 0x65, 0x74]), "auto"), "ðrivet"); // Cyrillic 'р' + 'rivet'
    assert.equal(fromWireString(latin1([0xf0, 0x72, 0x69, 0x76, 0x65, 0x74]), "windows-1251"), "рrivet"); // forcing fixes it
  });

  it("forced modes ignore the heuristic", () => {
    const espanol = latin1([0x45, 0x73, 0x70, 0x61, 0xf1, 0x6f, 0x6c]);
    assert.equal(fromWireString(espanol, "windows-1251"), "Espaсol");
    assert.equal(fromWireString(latin1([0xd0, 0xf3, 0xf1, 0xf1, 0xea, 0xe8, 0xe9]), "windows-1252"), "Ðóññêèé");
  });

  it("maps what the chosen outbound codec cannot represent to '?'", () => {
    assert.equal(toWireString("日本", "auto"), "??");
    assert.equal(toWireString("ă", "auto"), "?"); // not in CP1252
    assert.equal(toWireString("№", "auto"), "?"); // CP1251-only symbol, no Cyrillic letter present
    assert.equal(toWireString("é", "windows-1251"), "?");
    assert.equal(toWireString("Привет", "windows-1252"), "??????");
    assert.equal(toWireString("Привет é", "auto"), latin1([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]) + " ?"); // Cyrillic present -> CP1251, é lost
    assert.equal(toWireString("a😀b", "windows-1252"), "a?b");
    assert.equal(toWireString("\u0080\u0098", "windows-1252"), "??");
  });
});

describe("cp1251 positives", () => {
  it("covers all 128 high bytes and agrees with the platform windows-1251 decoder", () => {
    assert.equal(CP1251_HIGH.length, 128);
    const decoder = new TextDecoder("windows-1251");
    for (let b = 0x80; b <= 0xff; b++) {
      assert.equal(fromWireString(String.fromCharCode(b)), decoder.decode(Uint8Array.of(b)), `byte 0x${b.toString(16)}`);
    }
  });

  it("round-trips every byte 0x00-0xFF (decode then encode returns the same byte)", () => {
    for (let b = 0; b <= 0xff; b++) {
      const wire = String.fromCharCode(b);
      assert.deepEqual([...toCp1251Bytes(fromWireString(wire))], [b], `byte 0x${b.toString(16)}`);
      assert.equal(toWireString(fromWireString(wire)), wire);
    }
  });

  it("decodes and encodes the known Russian strings", () => {
    const cases: Array<[string, number[]]> = [
      ["Регистрация", [0xd0, 0xe5, 0xe3, 0xe8, 0xf1, 0xf2, 0xf0, 0xe0, 0xf6, 0xe8, 0xff]],
      ["Привет", [0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]],
      ["ёЁ", [0xb8, 0xa8]],
      ["№", [0xb9]],
    ];
    for (const [text, bytes] of cases) {
      assert.equal(fromWireString(latin1(bytes)), text);
      assert.deepEqual([...toCp1251Bytes(text)], bytes);
      assert.equal(toWireString(text), latin1(bytes));
    }
  });

  it("keeps {RRGGBB} colour codes intact around Cyrillic", () => {
    const wire = "{FF0000}" + latin1([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]) + "{FFFFFF}!";
    assert.equal(fromWireString(wire), "{FF0000}Привет{FFFFFF}!");
    assert.equal(toWireString("{FF0000}Привет{FFFFFF}!"), wire);
  });
});

/** Independent reference: what a Western / Russian font draws for each wire byte. */
function referenceDecode(label: "windows-1251" | "windows-1252", bytes: ArrayLike<number>): string {
  return new TextDecoder(label).decode(Uint8Array.from(Array.from(bytes)));
}

describe("text encoding positives", () => {
  it("CP1252 0x80-0x9F table and 0xA0-0xFF agree with the platform windows-1252 decoder for every byte", () => {
    assert.equal(CP1252_80_9F.length, 32);
    for (let b = 0x80; b <= 0xff; b++) {
      assert.equal(fromWireString(String.fromCharCode(b), "windows-1252"), referenceDecode("windows-1252", [b]), `byte 0x${b.toString(16)}`);
    }
  });

  it("round-trips every byte through forced CP1252 (decode then encode)", () => {
    for (let b = 0; b <= 0xff; b++) {
      const wire = String.fromCharCode(b);
      assert.equal(toWireString(fromWireString(wire, "windows-1252"), "windows-1252"), wire, `byte 0x${b.toString(16)}`);
    }
  });

  it("auto decodes the five garbled Stunt Earth language names as Western text", () => {
    const cases: Array<[string, number[]]> = [
      ["Español", [0x45, 0x73, 0x70, 0x61, 0xf1, 0x6f, 0x6c]],
      ["Português", [0x50, 0x6f, 0x72, 0x74, 0x75, 0x67, 0x75, 0xea, 0x73]],
      ["Français", [0x46, 0x72, 0x61, 0x6e, 0xe7, 0x61, 0x69, 0x73]],
      ["Türkçe", [0x54, 0xfc, 0x72, 0x6b, 0xe7, 0x65]],
      ["Românã", [0x52, 0x6f, 0x6d, 0xe2, 0x6e, 0xe3]], // 0xE3 is "ã" in CP1252; Romanian "ă" is not in the page
    ];
    for (const [text, bytes] of cases) {
      assert.equal(fromWireString(latin1(bytes), "auto"), text);
      assert.equal(referenceDecode("windows-1252", bytes), text);
      assert.deepEqual([...toCp1251Bytes(text, "auto")], bytes); // and back to the same bytes
    }
    assert.equal(fromWireString(latin1([0x45, 0x73, 0x70, 0x61, 0xf1, 0x6f, 0x6c]), "windows-1251"), "Espaсol"); // today's garble
  });

  it("auto keeps pure Russian as CP1251, including ASCII punctuation, digits and colour tags", () => {
    const rus = [0xd0, 0xf3, 0xf1, 0xf1, 0xea, 0xe8, 0xe9]; // Русский
    assert.equal(fromWireString(latin1(rus), "auto"), "Русский");
    assert.equal(fromWireString("{FFFFFF}" + latin1(rus) + "{FF0000} (RU) 97.63% ~r~!", "auto"), "{FFFFFF}Русский{FF0000} (RU) 97.63% ~r~!");
    assert.equal(fromWireString("ID:5 " + latin1(rus) + "_Vasya, VIP-" + latin1(rus), "auto"), "ID:5 Русский_Vasya, VIP-Русский");
  });

  it("auto decides per line: a Stunt Earth style language list keeps Русский and fixes Español", () => {
    const body = [
      "English (EN)",
      "Spanish - " + latin1([0x45, 0x73, 0x70, 0x61, 0xf1, 0x6f, 0x6c]) + " (ES) {FFA500}(100.00%)",
      "Russian - " + latin1([0xd0, 0xf3, 0xf1, 0xf1, 0xea, 0xe8, 0xe9]) + " (RU) {FFA500}(97.63%)",
      "French - " + latin1([0x46, 0x72, 0x61, 0x6e, 0xe7, 0x61, 0x69, 0x73]) + " (FR)",
    ];
    assert.equal(
      fromWireString(body.join("\n"), "auto"),
      ["English (EN)", "Spanish - Español (ES) {FFA500}(100.00%)", "Russian - Русский (RU) {FFA500}(97.63%)", "French - Français (FR)"].join("\n"),
    );
    assert.equal(fromWireString(body.join("\r\n"), "auto").split("\r\n")[1], "Spanish - Español (ES) {FFA500}(100.00%)");
  });

  it("auto detects all-caps and accent-initial words that sit next to ASCII letters", () => {
    assert.equal(fromWireString(latin1([0x45, 0x53, 0x50, 0x41, 0xd1, 0x41]), "auto"), "ESPAÑA");
    assert.equal(fromWireString(latin1([0xc9, 0x54, 0xc9]), "auto"), "ÉTÉ");
    assert.equal(fromWireString(latin1([0xdc, 0x62, 0x65, 0x72]), "auto"), "Über");
    assert.equal(fromWireString("Caf" + latin1([0xe9]) + " (1)", "auto"), "Café (1)");
  });

  it("forced CP1252 decodes the euro and curly quotes from 0x80-0x9F", () => {
    assert.equal(fromWireString(latin1([0x80, 0x93, 0x41, 0x94]), "windows-1252"), "€“A”");
    assert.equal(fromWireString(latin1([0x80]), "windows-1251"), "Ђ");
  });

  it("outbound auto: Cyrillic -> CP1251, otherwise CP1252; forced modes apply one codec", () => {
    assert.deepEqual([...toCp1251Bytes("Привет", "auto")], [0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);
    assert.deepEqual([...toCp1251Bytes("{FFFFFF}Привет!", "auto")].slice(0, 9), [0x7b, 0x46, 0x46, 0x46, 0x46, 0x46, 0x46, 0x7d, 0xcf]);
    assert.deepEqual([...toCp1251Bytes("Español", "auto")], [0x45, 0x73, 0x70, 0x61, 0xf1, 0x6f, 0x6c]);
    assert.deepEqual([...toCp1251Bytes("€“", "auto")], [0x80, 0x93]); // CP1252 euro, not CP1251's 0x88
    assert.deepEqual([...toCp1251Bytes("Español", "windows-1252")], [0x45, 0x73, 0x70, 0x61, 0xf1, 0x6f, 0x6c]);
    assert.deepEqual([...toCp1251Bytes("€", "windows-1251")], [0x88]);
  });

  it("auto round-trips a decoded server row back to the server's bytes (dialog list response)", () => {
    for (const bytes of [[0x45, 0x73, 0x70, 0x61, 0xf1, 0x6f, 0x6c], [0xd0, 0xf3, 0xf1, 0xf1, 0xea, 0xe8, 0xe9], [0x54, 0xfc, 0x72, 0x6b, 0xe7, 0x65]]) {
      const text = fromWireString(latin1(bytes), "auto");
      assert.deepEqual([...toCp1251Bytes(text, "auto")], bytes);
    }
  });
});

describe("typed input normalisation negatives (a combining mark with no precomposed form is lost, visibly)", () => {
  it("still sends '?' for a combining mark that has no code-page letter, and reports it", () => {
    const text = "ъ\u0301"; // hard sign + acute: no precomposed form exists
    assert.equal(toWireString(text, "windows-1251"), "\xfa?");
    assert.deepEqual(unrepresentableChars(text, "windows-1251"), ["\u0301"]);
    assert.equal(toWireString("a\u0300\u0301", "windows-1252"), "\xe0?"); // à + extra acute
  });

  it("leaves ASCII untouched and sends a lone combining mark as a question mark", () => {
    assert.equal(toWireString("plain ASCII 123", "auto"), "plain ASCII 123");
    assert.deepEqual([...toCp1251Bytes("\u0301")], [0x3f]); // lone mark
  });
});

describe("typed input normalisation positives (pasted decomposed text)", () => {
  it("composes й / ё typed or pasted as base letter + combining mark before encoding (macOS paste)", () => {
    assert.deepEqual([...toCp1251Bytes("\u0438\u0306 \u0435\u0308", "windows-1251")], [0xe9, 0x20, 0xb8]);
    assert.deepEqual([...toCp1251Bytes("\u0418\u0306\u0415\u0308", "auto")], [0xc9, 0xa8]);
    assert.deepEqual(unrepresentableChars("\u0438\u0306", "auto"), []);
  });

  it("composes decomposed Latin accents for CP1252 (e + U+0301, n + U+0303)", () => {
    assert.deepEqual([...toCp1251Bytes("cafe\u0301 man\u0303ana", "windows-1252")], [...Buffer.from("caf"), 0xe9, 0x20, ...Buffer.from("ma"), 0xf1, ...Buffer.from("ana")]);
    assert.equal(toWireString("Espan\u0303ol", "auto"), "Espa\xf1ol");
  });
});

describe("auto heuristic hardening negatives (the whole-line CP1252 rule stays where no Russian evidence exists)", () => {
  it("keeps flipping the whole line when it has no solid (3+ letter) pure-Cyrillic word", () => {
    assert.equal(fromWireString(latin1([...Buffer.from("Espa"), 0xf1, ...Buffer.from("ol "), 0xf1]), "auto"), "Español ñ"); // lone ñ follows the line
    assert.equal(fromWireString(latin1([0xf0, ...Buffer.from("rivet "), 0xef, 0xee]), "auto"), "ðrivet ïî"); // 2-letter "по" is not evidence
    assert.equal(fromWireString(latin1([0xf0, ...Buffer.from("rivet")]), "auto"), "ðrivet"); // documented limit, unchanged
  });

  it("does not take an all-caps accent triple for Russian evidence (no lowercase letter): the line stays Western", () => {
    const line = latin1([0x4b, 0xfc, ...Buffer.from("nstler "), 0xc4, 0xd6, 0xdc]);
    assert.equal(fromWireString(line, "auto"), "Künstler ÄÖÜ");
    assert.equal(fromWireString(latin1([0xc4, 0xd6, 0xdc]), "auto"), "ДЦЬ"); // alone it is ambiguous and stays Cyrillic (documented)
  });

  it("returns an already partially flipped line unchanged (second pass is a no-op)", () => {
    const once = fromWireString(latin1([0xc8, 0xe3, 0xf0, 0xee, 0xea, 0x20, 0x52, 0xe0, 0x76, 0xe5, 0x6e]), "auto");
    assert.equal(once, "Игрок Ràvån");
    assert.equal(fromWireString(once, "auto"), once);
    assert.equal(fromWireString(once, "windows-1252"), once);
  });

  it("does not report literal '?' or representable characters as lost", () => {
    assert.deepEqual(unrepresentableChars("what? ok", "auto"), []);
    assert.deepEqual(unrepresentableChars("Привет, мир", "windows-1251"), []);
    assert.deepEqual(unrepresentableChars("Español, Türkçe €", "windows-1252"), []);
    assert.deepEqual(unrepresentableChars("Español, Привет", "auto").length, 1); // CP1251 wins, ñ is lost
    assert.deepEqual(unrepresentableChars("", "auto"), []);
  });

  it("maps characters without a wire byte to '?' (0x3F) for glyph lookups", () => {
    assert.equal(wireByteOf("日"), 0x3f);
    assert.equal(wireByteOf("😀"), 0x3f);
    assert.equal(wireByteOf("Ā"), 0x3f);
    assert.equal(wireByteOf(""), 0x3f);
  });
});

describe("auto heuristic hardening positives", () => {
  it("keeps the Russian words and flips only the real homoglyph name (bytes 52 E0 76 E5 6E from the Absolute DM probe)", () => {
    const line = latin1([...Buffer.from("{FFFFFF}"), 0xc8, 0xe3, 0xf0, 0xee, 0xea, 0x20, 0x52, 0xe0, 0x76, 0xe5, 0x6e, 0x20, 0xea, 0xf3, 0xef, 0xe8, 0xeb, 0x20, 0xec, 0xee, 0xf2, 0xe2, 0xe5, 0xe9, 0xea, 0xe0]);
    assert.equal(fromWireString(line, "auto"), "{FFFFFF}Игрок Ràvån купил мотвейка");
    assert.equal(fromWireString(line, "windows-1251"), "{FFFFFF}Игрок Rаvеn купил мотвейка"); // forced 1251 shows the homoglyph spelling
  });

  it("decides inside one line: Western word and Russian word both correct (documented limit before)", () => {
    const line = latin1([...Buffer.from("Espa"), 0xf1, ...Buffer.from("ol "), 0xd0, 0xf3, 0xf1, 0xf1, 0xea, 0xe8, 0xe9]);
    assert.equal(fromWireString(line, "auto"), "Español Русский");
  });

  it("applies per row of a dialog body: a row with a homoglyph keeps its Cyrillic, other rows untouched", () => {
    const rows = [
      latin1([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x20, 0x52, 0xe0, 0x76, 0xe5, 0x6e, 0x21]),
      latin1([...Buffer.from("T"), 0xfc, ...Buffer.from("rk"), 0xe7, ...Buffer.from("e")]),
      latin1([0xd0, 0xf3, 0xf1, 0xf1, 0xea, 0xe8, 0xe9]),
    ];
    assert.equal(fromWireString(rows.join("\n"), "auto"), "Привет Ràvån!\nTürkçe\nРусский");
  });

  it("encodes and decodes the Ukrainian letters of a RUS/UA server (Ґ ґ Є є І і Ї ї)", () => {
    const bytes = [0xa5, 0xb4, 0xaa, 0xba, 0xb2, 0xb3, 0xaf, 0xbf];
    assert.equal(fromWireString(latin1(bytes), "auto"), "ҐґЄєІіЇї");
    assert.equal(fromWireString(latin1([0xcd, 0xb3, 0xea, 0xb3, 0xf2, 0xe0]), "auto"), "Нікіта");
    assert.deepEqual([...toCp1251Bytes("ҐґЄєІіЇї", "auto")], bytes);
    assert.deepEqual(unrepresentableChars("Нікіта Ґанок", "auto"), []);
  });

  it("reports the distinct lost characters per mode", () => {
    assert.deepEqual(unrepresentableChars("日本 😀 日", "windows-1251"), ["日", "本", "😀"]);
    assert.deepEqual(unrepresentableChars("Привет é", "auto"), ["é"]);
    assert.deepEqual(unrepresentableChars("Ñandú Привет", "windows-1252"), ["П", "р", "и", "в", "е", "т"]);
    assert.deepEqual(unrepresentableChars("ă", "auto"), ["ă"]);
  });

  it("gives the byte the native font table is indexed with", () => {
    assert.equal(wireByteOf("A"), 0x41);
    assert.equal(wireByteOf("é"), 0xe9);
    assert.equal(wireByteOf("П"), 0xcf);
    assert.equal(wireByteOf("ё"), 0xb8);
    assert.equal(wireByteOf("Я"), 0xdf);
    assert.equal(wireByteOf("€"), 0x88);
    for (let b = 0x80; b <= 0xff; b++) assert.equal(wireByteOf(CP1251_HIGH[b - 0x80]!), b); // every CP1251 char maps back to its own byte
  });
});

describe("minority-Cyrillic flip negatives (a Russian word with a Latin look-alike stays Russian)", () => {
  const wire = (...parts: Array<string | number[]>): string => parts.map((part) => (typeof part === "string" ? part : latin1(part))).join("");
  const PRIVET = [0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2];

  it("leaves 'дeла', 'oчень' and 'Kак' (one Latin letter, Cyrillic majority) as typed next to a solid Russian word", () => {
    assert.equal(fromWireString(wire(PRIVET, " ", [0xe4], "e", [0xeb, 0xe0]), "auto"), "Привет дeла");
    assert.equal(fromWireString(wire(PRIVET, " o", [0xf7, 0xe5, 0xed, 0xfc]), "auto"), "Привет oчень");
    assert.equal(fromWireString(wire("K", [0xe0, 0xea], " ", [0xe4, 0xe5, 0xeb, 0xe0], "?"), "auto"), "Kак дела?");
    assert.equal(fromWireString(wire(PRIVET, " ", [0xe8, 0xe3], "p", [0xfb]), "auto"), "Привет игpы");
  });

  it("is byte-exact for those words when the text is sent back (no '?' for the look-alike)", () => {
    const text = fromWireString(wire(PRIVET, " ", [0xe4], "e", [0xeb, 0xe0]), "auto");
    assert.equal(toWireString(text, "auto"), wire(PRIVET, " ", [0xe4], "e", [0xeb, 0xe0]));
  });

  it("still flips the whole line when there is no solid Russian word at all (old behaviour kept)", () => {
    assert.equal(fromWireString(wire([0xe4], "e", [0xeb, 0xe0]), "auto"), "äeëà");
    assert.equal(fromWireString(wire("Ça va ", [0xe9], "t", [0xe9]).replace("Ç", String.fromCharCode(0xc7)), "auto"), "Ça va été");
  });

  it("documents the remaining Swedish false positive: an all-accent word 'åäö' plus a mixed word reads as Russian", () => {
    const line = wire("Hej, hur m", [0xe5], "r du? Jag ", [0xe4], "r ", [0xe5, 0xe4, 0xf6]);
    assert.equal(fromWireString(line, "auto"), "Hej, hur mår du? Jag är едц"); // limit (old code decoded the whole line as CP1252)
  });
});

describe("minority-Cyrillic flip positives", () => {
  const wire = (...parts: Array<string | number[]>): string => parts.map((part) => (typeof part === "string" ? part : latin1(part))).join("");

  it("still flips Latin-majority homoglyph names (R+a+v+e+n with Cyrillic а/е) and ties", () => {
    const line = wire([0xc8, 0xe3, 0xf0, 0xee, 0xea, 0x20], "R", [0xe0], "v", [0xe5], "n ", [0xea, 0xf3, 0xef, 0xe8, 0xeb]);
    assert.equal(fromWireString(line, "auto"), "Игрок Ràvån купил");
    assert.equal(fromWireString(wire([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x20], "R", [0xe0]), "auto"), "Привет Rà"); // 1 Latin / 1 Cyrillic: tie flips
  });

  it("flips a look-alike name and keeps a look-alike Russian word in the same line", () => {
    const line = wire([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x20], "R", [0xe0], "v", [0xe5], "n ", [0xe4], "e", [0xeb, 0xe0]);
    assert.equal(fromWireString(line, "auto"), "Привет Ràvån дeла");
  });
});
