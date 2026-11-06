import { gxtKeyHash } from './gxt';

/** Test helper: a minimal single-table (MAIN) 8-bit GXT, `04 00 08 00 TABL … TKEY … TDAT …`, from `key → bytes`. */
export function buildGxt(strings: Readonly<Record<string, string>>): ArrayBuffer {
  const keys = Object.keys(strings);
  const data: number[] = [];
  const offsets: number[] = [];
  for (const key of keys) {
    offsets.push(data.length);
    for (const char of strings[key]) data.push(char.charCodeAt(0) & 0xff);
    data.push(0);
  }
  const tablStart = 4;
  const mainStart = tablStart + 8 + 12;
  const tkeySize = keys.length * 8;
  const bytes = new Uint8Array(mainStart + 8 + tkeySize + 8 + data.length);
  const view = new DataView(bytes.buffer);
  bytes.set([4, 0, 8, 0], 0);
  bytes.set(Buffer.from('TABL'), tablStart);
  view.setUint32(tablStart + 4, 12, true);
  bytes.set(Buffer.from('MAIN'), tablStart + 8);
  view.setUint32(tablStart + 16, mainStart, true);
  bytes.set(Buffer.from('TKEY'), mainStart);
  view.setUint32(mainStart + 4, tkeySize, true);
  keys.forEach((key, index) => {
    view.setUint32(mainStart + 8 + index * 8, offsets[index], true);
    view.setUint32(mainStart + 12 + index * 8, gxtKeyHash(key), true);
  });
  const tdat = mainStart + 8 + tkeySize;
  bytes.set(Buffer.from('TDAT'), tdat);
  view.setUint32(tdat + 4, data.length, true);
  bytes.set(data, tdat + 8);

  return bytes.buffer;
}
