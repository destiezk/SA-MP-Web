import { openArchive } from '@opensa/renderware/archive/img-archive';
import { unzipSync } from 'fflate';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import type { PackedAsset, SampProfileSource } from '../game-build/samp-profile';

export interface SampAddonSource extends SampProfileSource {
  readonly archives: readonly { bytes: number; entries: number; file: string }[];
  readonly duplicateArchiveNames: readonly { name: string; selected: string; skipped: string }[];
  originOf(name: string): null | string;
  sizeOf(name: string): null | number;
}

export function listSourceFiles(root: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...listSourceFiles(path));
    else if (entry.isFile()) files.push(path);
  }

  return files;
}

/** SA-MP additions never enter the native bare-name index. Fixed archive order, then loose files.
 * SAMP.ipl is intentionally excluded: servers create these models, no addon placements are activated.
 */
export function openSampAddonSource(root: string): SampAddonSource {
  const paths = statSync(root, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(root).sort() : [];
  const files = new Map<string, { get(): ArrayBuffer; origin: string; size: number }>();
  const duplicateArchiveNames: { name: string; selected: string; skipped: string }[] = [];
  const archives = ['samp.img', 'custom.img', 'sampcol.img'].flatMap((name) => {
    const diskName = paths.find((path) => path.toLowerCase() === name);
    if (!diskName) return [];
    const archive = openArchive(readFileSync(join(root, diskName)));
    for (const entry of archive.names) {
      const key = `samp/${entry}`;
      if (files.has(key))
        duplicateArchiveNames.push({ name: key, selected: files.get(key)!.origin, skipped: diskName });
      else files.set(key, { get: () => archive.get(entry)!, origin: diskName, size: archive.get(entry)!.byteLength });
    }

    return [{ bytes: statSync(join(root, diskName)).size, entries: archive.names.length, file: diskName }];
  });
  for (const name of paths.filter((path) => /\.(?:ide|txd|dff|col|ifp)$/i.test(path))) {
    const path = join(root, name);
    files.set(`samp/${name.toLowerCase()}`, {
      get: () => new Uint8Array(readFileSync(path)).buffer,
      origin: `loose:${name}`,
      size: statSync(path).size,
    });
  }

  return {
    archives,
    duplicateArchiveNames,
    get: (name) => files.get(name)?.get() ?? null,
    getText: (name) =>
      name.endsWith('.ide') && files.has(name) ? new TextDecoder().decode(files.get(name)!.get()) : null,
    names: [...files.keys()].sort(),
    originOf: (name) => files.get(name)?.origin ?? null,
    sizeOf: (name) => files.get(name)?.size ?? null,
  };
}

/** Match build-game archive precedence and loose player/vehicle aliases without loading unrelated files. */
export function openSampAssetSource(
  root: string,
): SampProfileSource & { originOf(name: string): null | string; sizeOf(name: string): null | number } {
  const modelDir = join(root, 'models');
  const archiveNames = readdirSync(modelDir)
    .filter((name) => name.toLowerCase().endsWith('.img'))
    .sort();
  const ordered = ['gta3.img', ...archiveNames.filter((name) => name.toLowerCase() !== 'gta3.img')];
  const archives = ordered.map((name) => ({ archive: openArchive(readFileSync(join(modelDir, name))), name }));
  const location = new Map<string, number>();
  archives.forEach(({ archive }, index) => {
    for (const name of archive.names) if (!location.has(name)) location.set(name, index);
  });
  const loose = new Map<string, string>();
  for (const path of listSourceFiles(root)) {
    const name = relative(root, path).split(sep).join('/').toLowerCase();
    if (name.endsWith('.img')) continue;
    loose.set(name, path);
    if (name.startsWith('player/') || name.startsWith('vehicles/')) {
      const bare = name.slice(name.lastIndexOf('/') + 1);
      if (!loose.has(bare)) loose.set(bare, path);
    }
  }
  const get = (name: string): ArrayBuffer | null => {
    const path = loose.get(name);
    if (path) return new Uint8Array(readFileSync(path)).buffer;
    const index = location.get(name);

    return index === undefined ? null : archives[index].archive.get(name);
  };
  const sizes = new Map<string, null | number>();

  return {
    get,
    getText: (name): null | string => {
      const path = loose.get(name);

      return path ? readFileSync(path, 'utf8') : null;
    },
    names: [...new Set([...location.keys(), ...loose.keys()])].sort(),
    originOf: (name): null | string =>
      loose.has(name) ? 'loose' : location.has(name) ? archives[location.get(name)!].name : null,
    sizeOf: (name): null | number => {
      if (!sizes.has(name))
        sizes.set(name, loose.has(name) ? statSync(loose.get(name)!).size : (get(name)?.byteLength ?? null));

      return sizes.get(name)!;
    },
  };
}

/** Inspect ZIP directories through fflate's filter; no model/texture decompression or asset extraction. */
export function packedAssetInventory(directory: string): Map<string, PackedAsset> {
  const manifestPath = join(directory, 'manifest.json');
  if (!statSync(manifestPath, { throwIfNoEntry: false })) return new Map();
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { chunks: Record<string, { file: string }[]> };
  const packed = new Map<string, PackedAsset>();
  for (const chunks of Object.values(manifest.chunks))
    for (const chunk of chunks) {
      unzipSync(new Uint8Array(readFileSync(join(directory, chunk.file))), {
        filter: (file) => {
          packed.set(file.name, { bytes: file.originalSize, chunk: chunk.file });

          return false;
        },
      });
    }

  return packed;
}
