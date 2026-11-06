/** Shared fakes for the local-loader unit tests: an in-memory archive and a complete minimal GTA install. */
import type { InstallSource } from './build-vfs';
import type { LazyImgArchive } from './img-reader';

import { CJ_ASSETS } from './build-vfs';

/** Radar grid is 12×12 (mirrors `RADAR_TILE_COUNT` in the game package). */
export const RADAR_TILES = 144;

const PEDS_IDE = [
  'peds',
  '0, null, generic, PLAYER, STAT_PLAYER, player, 1FFF, 0, null, 0, 0, PED_TYPE_PLAYER, VOICE_PLY_AG, VOICE_PLY_AG',
  '66, bmypol1, bmypol1, CIVMALE, STAT_STREET_GUY, man, 1FFF, 0, null, 1,4, PED_TYPE_GEN, VOICE_GEN_BMYAP, VOICE_GEN_BMYAP',
  '290, special01, generic, CIVMALE, STAT_STREET_GUY, man, 1FFF, 0, null, 1,4, PED_TYPE_GEN, VOICE_GEN_BMYAP, VOICE_GEN_BMYAP',
  'end',
].join('\n');
const VEHICLES_IDE = [
  'cars',
  '400, admiral, admiral, car, ADMIRAL, ADMIRAL, null, normal, 10, 7, 0, -1, 1.0, 1.0, 0',
  '401, comet, comet, car, COMET, COMET, null, normal, 10, 7, 0, -1, 1.0, 1.0, 0',
  'end',
].join('\n');
const DEFAULT_IDE = ['weap', '346, colt45, colt45, colt45, 1, 30, 0', 'end'].join('\n');

export type FakeFiles = Record<string, string | Uint8Array>;

/** Names of a complete minimal gta3.img: the fixture ped/vehicles/weapon, `player.dff`, every radar tile, one col. */
export function baseGta3Names(): string[] {
  return [
    'admiral.dff',
    'admiral.txd',
    'bmypol1.dff',
    'bmypol1.txd',
    'colt45.dff',
    'colt45.txd',
    'comet.dff',
    'comet.txd',
    'la.col',
    'player.dff',
    ...Array.from({ length: RADAR_TILES }, (_, index) => `radar${String(index).padStart(2, '0')}.txd`),
  ];
}

/** The loose files a minimal valid install needs (see `REQUIRED_FILES`); callers extend/override per test. */
export function baseLoose(): FakeFiles {
  return {
    'anim/ped.ifp': 'ifp',
    'data/carcols.dat': '',
    'data/default.ide': DEFAULT_IDE,
    'data/gta.dat': '',
    'data/handling.cfg': '',
    'data/peds.ide': PEDS_IDE,
    'data/vehicles.ide': VEHICLES_IDE,
    'data/weapon.dat': '',
    'models/generic/vehicle.txd': 'txd',
    'models/hud.txd': 'txd',
  };
}

/** The player.img entries CJ's default outfit reads (everything in {@link CJ_ASSETS} except the native one). */
export function basePlayerNames(): string[] {
  return CJ_ASSETS.filter((asset) => asset.archive === 'player').map((asset) => asset.file);
}

/** An in-memory {@link LazyImgArchive}; entries are the given names (lowercased) with 1-byte payloads by default. */
export function fakeArchive(files: Record<string, Uint8Array> | string[]): LazyImgArchive {
  const map: Record<string, Uint8Array> = Array.isArray(files)
    ? Object.fromEntries(files.map((name) => [name.toLowerCase(), new Uint8Array([1])]))
    : files;

  return {
    has: (name) => name.toLowerCase() in map,
    names: Object.keys(map),
    read: (name) => Promise.resolve(map[name.toLowerCase()] ?? null),
    sizeOf: (name) => map[name.toLowerCase()]?.length ?? null,
  };
}

/** A complete minimal install; `overrides` replace loose files (`null` removes one) and archives. */
export function fakeInstall(
  overrides: {
    addon?: readonly LazyImgArchive[];
    cutscene?: LazyImgArchive | null;
    gta3?: LazyImgArchive;
    gtaInt?: LazyImgArchive | null;
    loose?: Record<string, null | string | Uint8Array>;
    player?: LazyImgArchive | null;
  } = {},
): InstallSource & { reads: string[] } {
  const loose: FakeFiles = { ...baseLoose() };
  for (const [path, value] of Object.entries(overrides.loose ?? {})) {
    if (value === null) {
      delete loose[path];
    } else {
      loose[path] = value;
    }
  }
  const reads: string[] = [];
  const bytesOf = (path: string): Uint8Array => {
    const value = loose[path];
    if (value === undefined) {
      throw new Error(`loose file not found: ${path}`);
    }
    reads.push(path);

    return typeof value === 'string' ? new TextEncoder().encode(value) : value;
  };

  return {
    addon: overrides.addon ?? [],
    cutscene: overrides.cutscene ?? null,
    gta3: overrides.gta3 ?? fakeArchive(baseGta3Names()),
    gtaInt: overrides.gtaInt === undefined ? fakeArchive(['int_room.dff']) : overrides.gtaInt,
    looseFiles: () => Promise.resolve(Object.keys(loose)),
    player: overrides.player === undefined ? fakeArchive(basePlayerNames()) : overrides.player,
    readLoose: (path) => Promise.resolve(bytesOf(path)),
    readLooseText: (path) => Promise.resolve(new TextDecoder().decode(bytesOf(path))),
    reads,
  };
}
