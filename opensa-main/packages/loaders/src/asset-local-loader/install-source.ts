/**
 * File System Access wiring for {@link InstallSource} (plan 053). Walks the user-picked raw GTA install once to
 * index every file handle, opens the IMG archives (`gta3`, `gta_int`, `player`, and the SA-MP addon's) as lazy
 * VER2 readers, and serves loose files on demand. Only files the client can use are exposed as loose (see
 * {@link isLocalLooseFile}); archives never enter the loose set — their bytes come through the lazy reader.
 * Chromium-only.
 */
import type { InstallSource } from './build-vfs';
import type { LazyImgArchive } from './img-reader';

import { fileHandleSource, openLazyVer2 } from './img-reader';

const GTA3 = 'models/gta3.img';
const GTA_INT = 'models/gta_int.img';
const PLAYER = 'models/player.img';
const CUTSCENE = 'models/cutscene.img';
/** SA-MP addon archives, in the precedence the dev pack uses (first wins). */
const ADDON_ARCHIVES = ['samp/samp.img', 'samp/custom.img', 'samp/sampcol.img'];
/** Loose folders the dev "Extended SA" pack ships (`isImportGtaSourceFile`); everything else is not game data. */
const LOOSE_ROOTS = new Set(['anim', 'data', 'models', 'player', 'text', 'vehicles']);
const ADDON_LOOSE = /^samp\/[^/]+\.(?:col|dff|ide|ifp|txd)$/;
const AUDIO_LOOSE = /^audio\/(?:config\/.+|sfx\/(?:feet|genrl|pain_a))$/;

/** Build an {@link InstallSource} over a picked install directory (opens the IMG archives lazily). */
export async function browserInstallSource(dir: FileSystemDirectoryHandle): Promise<InstallSource> {
  const handles = new Map<string, FileSystemFileHandle>();
  for await (const file of walkFiles(dir)) {
    handles.set(file.path, file.handle);
  }

  const gta3Handle = handles.get(GTA3);
  if (!gta3Handle) {
    throw new Error('models/gta3.img not found — pick the GTA San Andreas install folder');
  }
  const gta3 = await openLazyVer2(await fileHandleSource(gta3Handle)).catch((error: unknown) => {
    throw new Error(`models/gta3.img is unreadable: ${String(error)}`);
  });

  const issues: string[] = [];
  const openOptional = async (path: string): Promise<LazyImgArchive | null> => {
    const handle = handles.get(path);
    if (!handle) {
      return null;
    }
    try {
      return await openLazyVer2(await fileHandleSource(handle));
    } catch (error) {
      issues.push(`${path} could not be opened: ${String(error)}`);

      return null;
    }
  };
  const gtaInt = await openOptional(GTA_INT);
  const player = await openOptional(PLAYER);
  const cutscene = await openOptional(CUTSCENE);
  const addon: LazyImgArchive[] = [];
  for (const path of ADDON_ARCHIVES) {
    const archive = await openOptional(path);
    if (archive) {
      addon.push(archive);
    }
  }

  const loose = [...handles.keys()].filter(isLocalLooseFile);
  const readLoose = async (path: string): Promise<Uint8Array> => {
    const handle = handles.get(path);
    if (!handle) {
      throw new Error(`loose file not found: ${path}`);
    }

    return new Uint8Array(await (await handle.getFile()).arrayBuffer());
  };

  return {
    addon,
    cutscene,
    gta3,
    gtaInt,
    issues,
    looseFiles: () => Promise.resolve(loose),
    player,
    readLoose,
    readLooseText: async (path) => new TextDecoder().decode(await readLoose(path)),
  };
}

/**
 * Whether a lowercased relative path is a loose file the client can request. Mirrors the dev importer's
 * whitelist: `anim data models player text vehicles`, `audio/config/*`, the FEET/GENRL/PAIN_A banks, and the
 * addon's plain model/IDE files. Excluded on purpose: every `.img` (read lazily or unused — `anim/cuts.img` is
 * 270 MB of cutscenes), the radio (`audio/streams/`), other SFX banks, executables/plugins/movies/mods.
 */
export function isLocalLooseFile(path: string): boolean {
  if (path.endsWith('.ds_store') || path.endsWith('.img')) {
    return false;
  }
  if (path.startsWith('samp/')) {
    return ADDON_LOOSE.test(path);
  }
  if (path.startsWith('audio/')) {
    return AUDIO_LOOSE.test(path);
  }

  return LOOSE_ROOTS.has(path.split('/')[0]) && path.includes('/');
}

/** Recursively yield every file handle under `dir` with its lowercased, `/`-joined relative path. */
async function* walkFiles(
  dir: FileSystemDirectoryHandle,
  prefix = '',
): AsyncGenerator<{ handle: FileSystemFileHandle; path: string }> {
  for await (const entry of dir.values()) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.kind === 'file') {
      yield { handle: entry, path: path.toLowerCase() };
    } else {
      yield* walkFiles(entry, path);
    }
  }
}
