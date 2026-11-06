import type { AssetFileSystem } from '@opensa/renderware';

import { unzipSync } from 'fflate';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { packedAssetInventory } from './samp-asset-source';

/** ZIP metadata indexes all names; only requested files are inflated. One compressed chunk is retained. */
export function openPackedProbeFs(directory: string): AssetFileSystem & {
  stats(): { indexedFiles: number; inflatedBytes: number; inflatedFiles: number; retainedCompressedBytes: number };
} {
  const index = packedAssetInventory(directory);
  if (index.size === 0) throw new Error(`No packed assets indexed in ${directory}`);
  const files = new Map<string, ArrayBuffer>();
  let chunkName = '';
  let chunkBytes = new Uint8Array();
  let inflatedBytes = 0;
  const get = (name: string): ArrayBuffer | null => {
    const key = name.toLowerCase();
    const cached = files.get(key);
    if (cached) return cached;
    const location = index.get(key);
    if (!location) return null;
    if (location.chunk !== chunkName) {
      chunkName = location.chunk;
      chunkBytes = new Uint8Array(readFileSync(join(directory, chunkName)));
    }
    const unpacked = unzipSync(chunkBytes, { filter: (file) => file.name.toLowerCase() === key });
    const bytes = unpacked[key] ?? Object.entries(unpacked).find(([entry]) => entry.toLowerCase() === key)?.[1];
    if (!bytes) throw new Error(`Indexed asset ${key} missing from ${chunkName}`);
    const buffer = new Uint8Array(bytes).buffer;
    inflatedBytes += buffer.byteLength;
    files.set(key, buffer);

    return buffer;
  };

  return {
    get,
    getText: (name): null | string => {
      const bytes = get(name);

      return bytes === null ? null : new TextDecoder().decode(bytes);
    },
    has: (name): boolean => index.has(name.toLowerCase()),
    names: [...index.keys()],
    stats: () => ({
      indexedFiles: index.size,
      inflatedBytes,
      inflatedFiles: files.size,
      retainedCompressedBytes: chunkBytes.byteLength,
    }),
  };
}
