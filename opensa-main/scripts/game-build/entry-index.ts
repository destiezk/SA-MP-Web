/** ZIP central-directory metadata; reads headers only and never inflates or changes a package. */
export interface PackedEntry {
  bytes: number;
  chunk: string;
  crc: number;
  method: 0 | 8;
  offset: number;
  size: number;
}

export function buildZipEntryIndex(bytes: Uint8Array, chunk: string): Record<string, PackedEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  const earliest = Math.max(0, end - 65535);
  while (end >= earliest && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < earliest || end + 22 + view.getUint16(end + 20, true) !== bytes.length)
    throw new Error(`Invalid ZIP directory: ${chunk}`);
  const count = view.getUint16(end + 10, true);
  let cursor = view.getUint32(end + 16, true);
  const entries: Record<string, PackedEntry> = Object.create(null) as Record<string, PackedEntry>;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50)
      throw new Error(`Invalid ZIP entry directory: ${chunk}`);
    const method = view.getUint16(cursor + 10, true);
    const compressed = view.getUint32(cursor + 20, true);
    const size = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const local = view.getUint32(cursor + 42, true);
    if (
      (view.getUint16(cursor + 8, true) & 1) !== 0 ||
      (method !== 0 && method !== 8) ||
      local + 30 > cursor ||
      view.getUint32(local, true) !== 0x04034b50
    )
      throw new Error(`Unsupported ZIP entry: ${chunk}`);
    const name = new TextDecoder().decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    const offset = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (offset + compressed > cursor || cursor + 46 + nameLength + extraLength + commentLength > end)
      throw new Error(`Invalid ZIP entry range: ${chunk}/${name}`);
    if (name.endsWith('/')) throw new Error(`Directory ZIP entry is unsupported: ${name}`);
    if (Object.prototype.hasOwnProperty.call(entries, name)) throw new Error(`Duplicate ZIP entry: ${name}`);
    entries[name] = { bytes: compressed, chunk, crc: view.getUint32(cursor + 16, true), method, offset, size };
    cursor += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}
