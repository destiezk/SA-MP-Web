/**
 * The local loader's catalog (plan 053, step 8): maps every VFS name a client may ask for to where its bytes
 * live in the user's raw GTA install — an entry of a lazily-read IMG archive or a loose file. Nothing is
 * selected up front and nothing is read here: the catalog is names + sizes only, bytes are read on demand
 * (`ensure`). It reproduces the dev "Extended SA" pack's naming (`scripts/build-game.ts`):
 * - bare lowercase names from `gta3.img`, then `gta_int.img`, then `models/cutscene.img` for names the earlier
 *   archives lack (`resolveSource` order; cutscene.img holds e.g. the `cs*.txd` some server objects depend on);
 * - loose files under their lowercased relative path; loose `player/` + `vehicles/` files also get a bare-name
 *   alias that overrides the IMG entry (a modder's loose `vehicles/admiral.dff` wins);
 * - the SA-MP addon (`SAMP/SAMP.img` → `custom.img` → `sampcol.img`, first wins) under `samp/<name>`, with loose
 *   `samp/*` files overriding;
 * - CJ's default outfit under `cj/<file>` ({@link CJ_ASSETS}), `PLAYER.IMG` kept out of the bare namespace.
 */
import { looseGroup } from '@opensa/game-build/partition';

import type { GroupName } from '../types';
import type { LazyImgArchive } from './img-reader';

export type Catalog = ReadonlyMap<string, CatalogEntry>;

/** Where one VFS name's bytes come from. */
export type CatalogEntry =
  | { archive: LazyImgArchive; entry: string; kind: 'img'; size: number }
  | { kind: 'loose'; path: string };

/** A raw GTA install folder, abstracted for the conversion (FSA-backed in production, faked in tests). */
export interface InstallSource {
  /** SA-MP addon archives in precedence order (`samp.img`, `custom.img`, `sampcol.img`); only those present. */
  readonly addon: readonly LazyImgArchive[];
  /** Opened `models/cutscene.img` (lowest-priority bare names), or null when absent. */
  readonly cutscene: LazyImgArchive | null;
  /** Opened `gta3.img` (required) — lazy entry reads. */
  readonly gta3: LazyImgArchive;
  /** Opened `gta_int.img`, or null when absent. */
  readonly gtaInt: LazyImgArchive | null;
  /** Non-fatal problems met while opening the install (e.g. an addon archive that is not VER2). */
  readonly issues?: readonly string[];
  /** Loose file paths, lowercased + `/`-joined relative, already filtered to what the client can use. */
  looseFiles(): Promise<string[]>;
  /** Opened `models/player.img` (CJ clothing), or null when absent. */
  readonly player: LazyImgArchive | null;
  /** Raw bytes of a loose file. */
  readLoose(path: string): Promise<Uint8Array>;
  /** UTF-8 text of a loose file (IDE/IPL). */
  readLooseText(path: string): Promise<string>;
}

/**
 * CJ's fixed default outfit. Mirrors `CJ_DEFAULT_ASSETS` in the game package (guarded by a drift test) — the
 * loaders package cannot import `@opensa/game`.
 */
export const CJ_ASSETS = [
  { archive: 'native', file: 'player.dff', name: 'cj/player.dff' },
  { archive: 'player', file: 'vest.dff', name: 'cj/vest.dff' },
  { archive: 'player', file: 'head.dff', name: 'cj/head.dff' },
  { archive: 'player', file: 'hands.dff', name: 'cj/hands.dff' },
  { archive: 'player', file: 'jeans.dff', name: 'cj/jeans.dff' },
  { archive: 'player', file: 'sneaker.dff', name: 'cj/sneaker.dff' },
  { archive: 'player', file: 'torso.txd', name: 'cj/torso.txd' },
  { archive: 'player', file: 'vest.txd', name: 'cj/vest.txd' },
  { archive: 'player', file: 'head.txd', name: 'cj/head.txd' },
  { archive: 'player', file: 'jeansdenim.txd', name: 'cj/jeansdenim.txd' },
  { archive: 'player', file: 'sneakerbincblk.txd', name: 'cj/sneakerbincblk.txd' },
] as const;

/** Build the name → source catalog of everything the install can serve. Reads no file bytes. */
export function buildCatalog(source: InstallSource, loose: readonly string[]): Catalog {
  const catalog = new Map<string, CatalogEntry>();
  const addImg = (name: string, archive: LazyImgArchive, entry: string, overwrite = false): void => {
    if (overwrite || !catalog.has(name)) {
      catalog.set(name, { archive, entry, kind: 'img', size: archive.sizeOf(entry) ?? 0 });
    }
  };

  for (const name of source.gta3.names) {
    addImg(name, source.gta3, name);
  }
  for (const name of source.gtaInt?.names ?? []) {
    addImg(name, source.gtaInt!, name); // gta3 wins, like `resolveSource`
  }
  for (const name of source.cutscene?.names ?? []) {
    addImg(name, source.cutscene!, name);
  }
  for (const archive of source.addon) {
    for (const name of archive.names) {
      addImg(`samp/${name}`, archive, name); // first archive wins
    }
  }
  for (const asset of CJ_ASSETS) {
    const archive = asset.archive === 'native' ? nativeArchive(source, asset.file) : source.player;
    if (archive?.has(asset.file)) {
      addImg(asset.name, archive, asset.file);
    }
  }

  const aliased = new Set<string>();
  for (const path of loose) {
    catalog.set(path, { kind: 'loose', path });
    if (path.startsWith('player/') || path.startsWith('vehicles/')) {
      const bare = path.slice(path.lastIndexOf('/') + 1);
      if (!aliased.has(bare)) {
        aliased.add(bare);
        catalog.set(bare, { kind: 'loose', path }); // bare alias overrides the IMG entry
      }
    }
  }

  return catalog;
}

/** The group a catalog name is reported under in the synthesised manifest (labels only — nothing is bucketed). */
export function groupOfName(name: string): GroupName {
  return name.endsWith('.col') ? 'models' : looseGroup(name);
}

/** Read one catalog entry's bytes; throws a precise error when the install no longer has it. */
export async function readCatalogEntry(source: InstallSource, name: string, entry: CatalogEntry): Promise<Uint8Array> {
  if (entry.kind === 'loose') {
    return source.readLoose(entry.path);
  }
  const bytes = await entry.archive.read(entry.entry);
  if (!bytes) {
    throw new Error(`archive entry vanished: ${entry.entry} (asset ${name})`);
  }

  return bytes;
}

function nativeArchive(source: InstallSource, file: string): LazyImgArchive | null {
  if (source.gta3.has(file)) {
    return source.gta3;
  }

  return source.gtaInt?.has(file) ? source.gtaInt : null;
}
