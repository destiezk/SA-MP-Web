import { inflateSync } from 'fflate';

import type { PackedEntry } from '../types';

export function decodeEntry(bytes: Uint8Array, entry: PackedEntry, name: string): Uint8Array {
  if (bytes.length !== entry.bytes) throw new Error(`Asset ${name} compressed size mismatch`);
  const decoded = entry.method === 8 ? inflateSync(bytes) : bytes;
  if (decoded.length !== entry.size) throw new Error(`Asset ${name} decoded size mismatch`);
  if (crc32(decoded) !== entry.crc) throw new Error(`Asset ${name} CRC mismatch`);

  return decoded;
}

export function entryCacheUrl(chunkUrl: string, name: string): string {
  return `${chunkUrl}?asset=${encodeURIComponent(name)}`;
}

export function validateContentRange(header: null | string, entry: PackedEntry, chunkBytes: number): void {
  // Cross-origin hosts must expose Content-Range to make it readable. Length + CRC are still checked.
  if (header !== null && header !== `bytes ${entry.offset}-${entry.offset + entry.bytes - 1}/${chunkBytes}`)
    throw new Error('Asset response has an unexpected Content-Range');
}

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;

  return value >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of bytes) value = CRC_TABLE[(value ^ byte) & 255] ^ (value >>> 8);

  return (value ^ 0xffffffff) >>> 0;
}
