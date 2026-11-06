import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { buildZipEntryIndex, type PackedEntry } from './game-build/entry-index';

interface IndexedManifest {
  chunks: Record<string, { file: string }[]>;
  entries?: Record<string, PackedEntry>;
}

/** Adds a demand-loading index to existing packages; ZIPs are read one at a time and never changed. */
export function indexImportManifest(
  packedRoot: string,
  candidate?: IndexedManifest,
): { chunks: number; entries: number } {
  const manifestPath = join(packedRoot, 'manifest.json');
  const manifest = candidate ?? (JSON.parse(readFileSync(manifestPath, 'utf8')) as IndexedManifest);
  const chunks = [
    ...new Set(
      Object.values(manifest.chunks)
        .flat()
        .map((chunk) => chunk.file),
    ),
  ];
  const entries: Record<string, PackedEntry> = {};
  for (const chunk of chunks) {
    if (typeof chunk !== 'string' || basename(chunk) !== chunk || !chunk.endsWith('.zip'))
      throw new Error(`Invalid chunk filename: ${chunk}`);
    Object.assign(entries, buildZipEntryIndex(new Uint8Array(readFileSync(join(packedRoot, chunk))), chunk));
  }
  manifest.entries = entries;
  const temporary = `${manifestPath}.importing`;
  writeFileSync(temporary, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  renameSync(temporary, manifestPath);

  return { chunks: chunks.length, entries: Object.keys(entries).length };
}
