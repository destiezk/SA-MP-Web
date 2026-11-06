import type { GroupName } from '@opensa/loaders/types';
import type { ImgArchive } from '@opensa/renderware/archive/img-archive';

import {
  type Entry,
  ideRefs,
  looseGroup,
  type ModelRef,
  partitionEntries,
  placedModels,
} from '@opensa/game-build/partition';
import { openArchive } from '@opensa/renderware/archive/img-archive';
import { parseBinaryIpl } from '@opensa/renderware/parsers/text/ipl-binary.parser';
import { parseIpl } from '@opensa/renderware/parsers/text/ipl.parser';
import { parsePedDefs } from '@opensa/renderware/parsers/text/ped-defs.parser';
import { parseVehicleDefs } from '@opensa/renderware/parsers/text/vehicle-defs.parser';
/**
 * Game build (plan 048). Packs `game-src/<game>/` into content-hashed fflate chunks under
 * `static/games/<version>/` (one `manifest.json` lists them; `static/games` is gitignored, `static/viewer`
 * is committed):
 *  - data     — the contents of the loose `data/` folder (ide/ipl/dat/cfg/zon); NO dff/txd/col.
 *  - models   — exterior map geometry + every `.col`; original-extend adds native SA-MP dependencies.
 *  - textures — exterior map textures; original-extend also includes all ordinary skins/vehicles/interiors.
 *  - audio    — the loose `audio/` folder (SFX paks + CONFIG tables; FEET/GENRL/PAIN_A only).
 *  - others   — everything else: `.ipl`/`.ifp`/`.dat` from gta3.img + loose anim/text (ifp/gxt).
 * Each group is split into ~50MB chunks (see `game-build/chunk.ts`) so a dropped download re-fetches
 * one chunk, not the whole group. Model bytes come from gta3.img, falling back to gta_int.img for the
 * few props it lacks (override pattern). Usage: `tsx scripts/build-game.ts --game original`.
 */
import { type Zippable, zipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

import type { GameConfig } from '../apps/web/src/game-config';

import { GAME_CONFIG } from '../apps/web/src/game-config';
import { parseWeaponModels } from '../packages/game/src/adapters/gta-sa-radar-assets';
import { RADAR_TILE_COUNT } from '../packages/game/src/radar/projection';
import { chunkByHash } from './game-build/chunk';
import {
  ADDITIVE_PACKAGES,
  type AdditivePackage,
  type AdditivePlan,
  planAdditivePackage,
} from './game-build/additive-package-profile';
import { planCjAssets } from './game-build/cj-profile';
import { planHeldWeaponAssets } from './game-build/held-weapon-profile';
import { planSampAddonAssets } from './game-build/samp-addon-profile';
import {
  planSampAssets,
  planSampNativeObjectAssets,
  sampAssetSupplement,
  type SampProfileSource,
} from './game-build/samp-profile';
import { indexImportManifest } from './import-gta-index';
import { isImportGtaSourceFile } from './import-gta-source';
import { openSampAddonSource } from './lib/samp-asset-source';

const ROOT = process.cwd();

/** Fixed zip timestamp (must be in the DOS 1980-2099 range) — keeps chunk bytes, hence the content
 *  hash / filename, stable across builds so the browser cache survives a version bump. */
const ZIP_MTIME = new Date('1985-01-01T00:00:00Z');

/**
 * Per-group caching policy, written onto every chunk in the manifest (`cached`). `true` ⇒ the client
 * persists it in Cache Storage; `false` ⇒ it is re-fetched on every load (never cached). `data` is kept
 * `false` so it doubles as a liveness probe: deleting the data zip on the server (a build revoke) makes
 * clients 404 on it and wipe their whole cache. See `asset-fetch-loader.ts`.
 */
const CACHED: Record<GroupName, boolean> = { audio: true, data: false, models: true, others: true, textures: true };

/** One written chunk, recorded in the manifest. */
interface ChunkInfo {
  bytes: number;
  cached: boolean;
  entries: number;
  file: string;
  hash: string;
}

/** A file's bytes loaded for packing: its zip key + payload + size (for chunking). */
interface LoadedEntry {
  bytes: Uint8Array;
  name: string;
  size: number;
}

type GameManifest = {
  chunks: Record<GroupName, ChunkInfo[]>;
  game: string;
  version: string;
};

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);

  return index >= 0 ? process.argv[index + 1] : undefined;
}

/** Build a zip's bytes — `.txd` stored (DXT is already compressed), everything else deflated. */
function buildZip(entries: readonly LoadedEntry[]): Uint8Array {
  const data: Zippable = {};
  for (const entry of entries) {
    data[entry.name] = [entry.bytes, { level: entry.name.endsWith('.txd') ? 0 : 6, mtime: ZIP_MTIME }];
  }

  return zipSync(data);
}

/** Fixed legacy partition anchors preserve base chunk hashes. These are NOT the SA-MP coverage
 * policy: original-extend adds the complete samp-native-v1 profile as separate dependency chunks below.
 * Other game variants retain their existing configured character/vehicles without gaining SA-MP data. */
const BASE_CHUNK_PED_ANCHORS = ['male01', 'hmyri', 'wmyst', 'ballas1', 'army'];

function dynamicRefs(
  dataDir: string,
  mainCharacter: string | undefined,
  vehicles: readonly string[],
): { models: string[]; txds: string[] } {
  const models: string[] = [];
  const txds: string[] = [];

  const char = mainCharacter?.trim().toLowerCase();
  if (char) {
    const def = parsePedDefs(readIde(dataDir, 'peds.ide')).get(char);
    if (def) {
      models.push(def.model.toLowerCase());
      txds.push(def.txd.toLowerCase());
    }
  }
  for (const name of BASE_CHUNK_PED_ANCHORS) {
    const def = parsePedDefs(readIde(dataDir, 'peds.ide')).get(name);
    if (def) {
      models.push(def.model.toLowerCase());
      txds.push(def.txd.toLowerCase());
    }
  }

  if (vehicles.length > 0) {
    const defs = parseVehicleDefs(readIde(dataDir, 'vehicles.ide'));
    for (const name of vehicles) {
      const def = defs.get(name);
      if (def) {
        models.push(def.model.toLowerCase());
        txds.push(def.txd.toLowerCase());
      }
    }
  }

  return { models, txds };
}

/** id → {model, txd} (lowercased) from every IDE under the variant's data folder. */
function ideIdMap(dataDir: string): Map<number, ModelRef> {
  const map = new Map<number, ModelRef>();
  for (const file of walk(dataDir).filter((p) => p.toLowerCase().endsWith('.ide'))) {
    for (const [id, ref] of ideRefs(readFileSync(file, 'utf8'))) {
      map.set(id, ref);
    }
  }

  return map;
}

function main(): void {
  const game = argValue('--game');
  if (!game) {
    throw new Error('usage: tsx scripts/build-game.ts --game <name>');
  }
  const sourceArg = argValue('--source');
  const src = resolve(ROOT, sourceArg ?? join('game-src', game));
  if (!statSync(src, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Game source not found: ${src}`);
  }

  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string };
  const version = `${game}-${pkg.version}`;
  const outDir = join(ROOT, 'static', 'games', version);
  mkdirSync(outDir, { recursive: true });
  const additiveArg = argValue('--additive-package');
  if (additiveArg !== undefined && !(ADDITIVE_PACKAGES as readonly string[]).includes(additiveArg))
    throw new Error(`--additive-package must be one of: ${ADDITIVE_PACKAGES.join(', ')}`);
  const additivePackage = additiveArg as AdditivePackage | undefined;
  const dryRun = process.argv.includes('--dry-run');
  if (dryRun && !additivePackage) throw new Error('--dry-run requires --additive-package');
  const heldWeaponsOnly = process.argv.includes('--held-weapons-only') || additivePackage !== undefined;
  if (heldWeaponsOnly && game !== 'original-extend')
    throw new Error('--held-weapons-only/--additive-package require --game original-extend');
  const preserveChunks = process.argv.includes('--preserve-chunks') || heldWeaponsOnly;
  const manifestPath = join(outDir, 'manifest.json');
  const previous =
    preserveChunks && statSync(manifestPath, { throwIfNoEntry: false })
      ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as GameManifest)
      : null;
  if (heldWeaponsOnly && !previous) throw new Error('--held-weapons-only requires an existing packed manifest');
  // Drop prior chunks/manifest — content-hashed names mean stale chunks would otherwise pile up.
  for (const file of readdirSync(outDir)) {
    if (!preserveChunks && (file.endsWith('.zip') || file === 'manifest.json')) {
      rmSync(join(outDir, file));
    }
  }

  // Model archives: `gta3.img` is primary; EVERY other `models/*.img` (gta_int + any mod archives the game
  // ships, e.g. gostown's `gostown6.img`) is merged as the override/fallback. names are already lowercased.
  const modelsDir = join(src, 'models');
  const gta3 = openArchive(readFileSync(join(modelsDir, 'gta3.img')));
  const overrides = readdirSync(modelsDir)
    .filter((file) => file.toLowerCase().endsWith('.img') && file.toLowerCase() !== 'gta3.img')
    .sort()
    .map((file) => openArchive(readFileSync(join(modelsDir, file))));
  const gtaInt: ImgArchive = mergeArchives(overrides);
  const gta3Names = new Set(gta3.names);
  const gtaIntNames = new Set(gtaInt.names);

  const dataDir = join(src, 'data');
  if (heldWeaponsOnly && previous) {
    const ideFiles = walk(dataDir).filter((name) => name.toLowerCase().endsWith('.ide'));
    const names = [
      ...gta3Names,
      ...gtaIntNames,
      ...ideFiles.map((name) => relative(src, name).split(sep).join('/').toLowerCase()),
    ];
    const source: SampProfileSource = {
      get: (name) => gta3.get(name) ?? gtaInt.get(name),
      getText: (name) => {
        const path = join(src, name);

        return statSync(path, { throwIfNoEntry: false }) ? readFileSync(path, 'utf8') : null;
      },
      names,
    };
    const packed = new Set(
      Object.keys((previous as GameManifest & { entries?: Record<string, unknown> }).entries ?? {}),
    );
    // Older unindexed packages are indexed before planning; no archive bytes change.
    if (packed.size === 0) {
      indexImportManifest(outDir);
      const indexed = JSON.parse(readFileSync(manifestPath, 'utf8')) as { entries: Record<string, unknown> };
      for (const name of Object.keys(indexed.entries)) packed.add(name);
    }
    const plan = additivePackage ? planAdditivePackage(additivePackage, source) : planHeldWeaponAssets(source);
    if (dryRun) {
      const added = plan.files.filter((name) => !packed.has(name));
      console.log(
        `  DRY RUN ${plan.profile}: ${plan.files.length} planned, ${added.length} new, ${plan.missing.length} missing`,
      );
      for (const name of added) console.log(`    + ${name}`);

      return;
    }
    const additions = packHeldWeaponAssets(source, packed, outDir, plan);
    previous.chunks.models.push(...additions.models);
    previous.chunks.textures.push(...additions.textures);
    const indexed = indexImportManifest(outDir, previous);
    console.log(
      `  ${plan.profile} manifest published atomically: ${indexed.chunks} chunks, ${indexed.entries} entries`,
    );

    return;
  }
  const placed = placedModels(placedInstanceIds(dataDir, gta3), ideIdMap(dataDir));
  // TEMP (bring-your-own-files): also pack the game's main character (peds.ide) + vehicles (vehicles.ide),
  // since peds/cars are spawned dynamically, not placed on the map. Source of truth is GAME_CONFIG (the same
  // the app reads); games not in the catalogue just pack no dynamic models.
  const cfg: GameConfig | undefined = (GAME_CONFIG as Record<string, GameConfig>)[game];
  const dynamic = dynamicRefs(dataDir, cfg?.mainCharacter, cfg?.vehicles ?? []);
  const refs = { models: [...placed.models, ...dynamic.models], txds: [...placed.txds, ...dynamic.txds] };
  const { models: modelEntries, others, textures: textureEntries } = partitionEntries(refs, gta3Names, gtaIntNames);
  // `partitionEntries` only pulls world files from gta3.img; pull a mod's from the override archives too
  // (e.g. gostown's `.col` in gostown6.img). `.col` joins models, the rest (ipl/ifp/dat) joins others.
  const overrideName = (extensions: readonly string[]): Entry[] =>
    [...gtaIntNames]
      .filter((name) => !gta3Names.has(name) && extensions.some((ext) => name.endsWith(ext)))
      .map((name) => ({ name, source: 'gta_int' }));
  const overrideCol = overrideName(['.col']);
  const overrideOthers = overrideName(['.ipl', '.ifp', '.dat']);

  // Load a partition entry's bytes from the right archive.
  const loadImg = (entry: Entry): LoadedEntry => {
    const bytes = new Uint8Array((entry.source === 'gta3' ? gta3 : gtaInt).get(entry.name)!);

    return { bytes, name: entry.name, size: bytes.length };
  };

  // Loose files (everything except the model archives + the stock anim.img — ped.ifp is used directly),
  // keyed by their lowercased relative path and bucketed by `looseGroup` (data folder → data, dff → models,
  // txd → textures, the rest → others). ALL `models/*.img` are read above, so skip them here. Files under
  // loose `player/` and `vehicles/` also get a **bare-name** alias that OVERRIDES the same-named entry from
  // the img archives (so a modder's loose `vehicles/admiral.dff` wins over gta3.img's).
  const excluded = new Set([join('anim', 'anim.img')]);
  const isModelImg = new RegExp(`^models\\${sep}.+\\.img$`, 'i');
  const overrideBare = new Set<string>(); // bare names provided by loose player/ + vehicles/
  const loose: Record<GroupName, LoadedEntry[]> = { audio: [], data: [], models: [], others: [], textures: [] };
  for (const path of walk(src)) {
    const rel = relative(src, path);
    if (
      (sourceArg && !isImportGtaSourceFile(rel)) ||
      excluded.has(rel) ||
      isModelImg.test(rel) ||
      path.endsWith('.DS_Store')
    ) {
      continue;
    }
    const bytes = new Uint8Array(readFileSync(path));
    const name = rel.split(sep).join('/').toLowerCase();
    loose[looseGroup(name)].push({ bytes, name, size: bytes.length });
    if (name.startsWith('player/') || name.startsWith('vehicles/')) {
      const bare = name.slice(name.lastIndexOf('/') + 1);
      if (!overrideBare.has(bare)) {
        overrideBare.add(bare);
        loose[looseGroup(bare)].push({ bytes, name: bare, size: bytes.length }); // bare alias → overrides img
      }
    }
  }
  // Drop img model/texture entries the loose player/vehicles files override (their bytes are packed above).
  const models = modelEntries.filter((entry) => !overrideBare.has(entry.name));
  const textures = textureEntries.filter((entry) => !overrideBare.has(entry.name));

  // Pack each group into ~50MB content-hashed chunks (sequential so peak memory ≈ the largest group).
  const dataChunks = packChunks('data', loose.data, outDir);
  const audioChunks = packChunks('audio', loose.audio, outDir);
  const othersChunks = packChunks(
    'others',
    [...loose.others, ...others.map(loadImg), ...overrideOthers.map(loadImg)],
    outDir,
  );
  const modelChunks = packChunks(
    'models',
    [...loose.models, ...models.map(loadImg), ...overrideCol.map(loadImg)],
    outDir,
  );
  const textureChunks = packChunks('textures', [...loose.textures, ...textures.map(loadImg)], outDir);
  // Radar and weapon icons are dynamically requested. Keep this small supplement outside the old
  // texture hash buckets, so adding it preserves every pre-existing chunk and browser cache entry.
  const radarTxds = Array.from({ length: RADAR_TILE_COUNT }, (_, index) => `radar${String(index).padStart(2, '0')}`);
  const weaponTxds = [...parseWeaponModels(readIde(dataDir, 'default.ide')).values()].map((def) => def.txd);
  const packedTextures = new Set([...loose.textures, ...textures].map((entry) => entry.name));
  const supplement = partitionEntries(
    { models: [], txds: [...radarTxds, ...weaponTxds] },
    gta3Names,
    gtaIntNames,
  ).textures.filter((entry) => !packedTextures.has(entry.name));
  textureChunks.push(...packChunks('textures', supplement.map(loadImg), outDir));
  let sampCounts = { models: 0, others: 0, textures: 0 };
  if (game === 'original-extend') {
    const looseFiles = new Map(
      Object.values(loose)
        .flat()
        .map((entry) => [entry.name, entry.bytes]),
    );
    const names = new Set([...gta3Names, ...gtaIntNames, ...looseFiles.keys()]);
    const source = {
      get: (name: string): ArrayBuffer | null => {
        const bytes = looseFiles.get(name);

        return bytes ? new Uint8Array(bytes).buffer : (gta3.get(name) ?? gtaInt.get(name));
      },
      getText: (name: string): null | string => {
        const bytes = looseFiles.get(name);

        return bytes ? new TextDecoder().decode(bytes) : null;
      },
      names: [...names],
    };
    const plan = planSampAssets(source);
    const packed = new Set([
      ...looseFiles.keys(),
      ...others.map((entry) => entry.name),
      ...overrideOthers.map((entry) => entry.name),
      ...models.map((entry) => entry.name),
      ...overrideCol.map((entry) => entry.name),
      ...textures.map((entry) => entry.name),
      ...supplement.map((entry) => entry.name),
    ]);
    const additional = sampAssetSupplement(plan, packed, names);
    if (additional.missing.length > 0)
      throw new Error(`SA-MP native profile source dependencies missing: ${additional.missing.join(', ')}`);
    const load = (name: string): LoadedEntry => {
      const bytes = new Uint8Array(source.get(name)!);

      return { bytes, name, size: bytes.length };
    };
    modelChunks.push(...packChunks('models', additional.models.map(load), outDir));
    textureChunks.push(...packChunks('textures', additional.textures.map(load), outDir));
    othersChunks.push(...packChunks('others', additional.others.map(load), outDir));
    sampCounts = {
      models: additional.models.length,
      others: additional.others.length,
      textures: additional.textures.length,
    };
    console.log(
      `  SA-MP native profile: ${plan.records.length} catalog records, ${plan.files.length} dependency files; ${plan.records.filter((record) => record.unsupported).length} explicitly unsupported`,
    );
    for (const name of [...additional.models, ...additional.textures, ...additional.others]) packed.add(name);
    const addonChunks = packSampAddonAssets(source, packed, outDir);
    dataChunks.push(...addonChunks.data);
    modelChunks.push(...addonChunks.models);
    textureChunks.push(...addonChunks.textures);
    othersChunks.push(...addonChunks.others);
    // Native object coverage is a separate append-only layer AFTER both accepted profiles.
    // Their bucket memberships and chunk paths must remain identical as this layer expands.
    const objects = packSampNativeObjectAssets(source, packed, outDir, load);
    modelChunks.push(...objects.models);
    textureChunks.push(...objects.textures);
    othersChunks.push(...objects.others);
    sampCounts.models += objects.models.reduce((sum, chunk) => sum + chunk.entries, 0);
    sampCounts.textures += objects.textures.reduce((sum, chunk) => sum + chunk.entries, 0);
    sampCounts.others += objects.others.reduce((sum, chunk) => sum + chunk.entries, 0);
    const cj = packCjAssets(source, modelsDir, outDir);
    modelChunks.push(...cj.models);
    textureChunks.push(...cj.textures);
    sampCounts.models += cj.models.reduce((sum, chunk) => sum + chunk.entries, 0);
    sampCounts.textures += cj.textures.reduce((sum, chunk) => sum + chunk.entries, 0);
    const held = packHeldWeaponAssets(source, packed, outDir);
    modelChunks.push(...held.models);
    textureChunks.push(...held.textures);
    sampCounts.models += held.models.reduce((sum, chunk) => sum + chunk.entries, 0);
    sampCounts.textures += held.textures.reduce((sum, chunk) => sum + chunk.entries, 0);
  }

  const manifest = {
    chunks: {
      audio: audioChunks,
      data: dataChunks,
      models: modelChunks,
      others: othersChunks,
      textures: textureChunks,
    },
    game,
    version,
  };
  // Preserve append-only animation/profile references as well as their ZIP files.
  if (previous) {
    for (const group of Object.keys(manifest.chunks) as GroupName[]) {
      const current = new Set(previous.chunks[group].map((chunk) => chunk.file));
      manifest.chunks[group] = [
        ...previous.chunks[group],
        ...manifest.chunks[group].filter((chunk) => !current.has(chunk.file)),
      ];
    }
  }
  indexImportManifest(outDir, manifest);

  const fromInt = [...others, ...overrideOthers, ...models, ...overrideCol, ...textures].filter(
    (e) => e.source === 'gta_int',
  ).length;
  const mb = (chunks: ChunkInfo[]): string =>
    `${(chunks.reduce((sum, c) => sum + c.bytes, 0) / 1024 / 1024).toFixed(1)} MB`;
  const othersCount = loose.others.length + others.length + overrideOthers.length + sampCounts.others;
  const modelsCount = loose.models.length + models.length + overrideCol.length + sampCounts.models;
  console.log(`build ${version}:`);
  console.log(`  audio    — ${audioChunks.length} chunk(s), ${loose.audio.length} files, ${mb(audioChunks)}`);
  console.log(`  data     — ${dataChunks.length} chunk(s), ${loose.data.length} files, ${mb(dataChunks)}`);
  console.log(`  others   — ${othersChunks.length} chunk(s), ${othersCount} files, ${mb(othersChunks)}`);
  console.log(`  models   — ${modelChunks.length} chunk(s), ${modelsCount} dff/col, ${mb(modelChunks)}`);
  console.log(
    `  textures — ${textureChunks.length} chunk(s), ${loose.textures.length + textures.length + supplement.length + sampCounts.textures} txd, ${mb(textureChunks)}`,
  );
  console.log(`  from override img(s) (gta_int/mods): ${fromInt} files`);
  console.log(`  → static/games/${version}/`);
}

/** Merge archives into one, earlier wins on name collisions — reads mod model archives alongside gta3.img. */
function mergeArchives(archives: readonly ImgArchive[]): ImgArchive {
  return {
    get: (name: string): ArrayBuffer | null => {
      for (const archive of archives) {
        const bytes = archive.get(name);
        if (bytes) {
          return bytes;
        }
      }

      return null;
    },
    names: [...new Set(archives.flatMap((archive) => archive.names))],
  };
}

/** Split a group into ~50MB content-hashed zips, write them, and return one {@link ChunkInfo} per chunk. */
function packChunks(group: GroupName, entries: readonly LoadedEntry[], outDir: string): ChunkInfo[] {
  const cached = CACHED[group];

  return chunkByHash(entries).map((bucket) => {
    const sorted = [...bucket].sort((a, b) => a.name.localeCompare(b.name)); // stable order → stable bytes
    const zip = buildZip(sorted);
    const hash = createHash('sha1').update(zip).digest('hex').slice(0, 12);
    const file = `${group}-${hash}.zip`;
    writeFileSync(join(outDir, file), zip);

    return { bytes: zip.length, cached, entries: bucket.length, file, hash };
  });
}

function packHeldWeaponAssets(
  source: SampProfileSource,
  packed: ReadonlySet<string>,
  outDir: string,
  plan: AdditivePlan | ReturnType<typeof planHeldWeaponAssets> = planHeldWeaponAssets(source),
): Record<'models' | 'textures', ChunkInfo[]> {
  if (plan.missing.length > 0)
    throw new Error(`${plan.profile} source dependencies missing: ${plan.missing.join(', ')}`);
  const entries = plan.files
    .filter((name) => !packed.has(name))
    .map((name): LoadedEntry => {
      const bytes = new Uint8Array(source.get(name)!);

      return { bytes, name, size: bytes.length };
    });
  const chunks = {
    models: packChunks(
      'models',
      entries.filter((entry) => entry.name.endsWith('.dff')),
      outDir,
    ),
    textures: packChunks(
      'textures',
      entries.filter((entry) => entry.name.endsWith('.txd')),
      outDir,
    ),
  };
  console.log(
    `  ${plan.profile}: ${plan.files.filter((name) => name.endsWith('.dff')).length} native models, ${entries.length} added dependencies, ${[...chunks.models, ...chunks.textures].reduce((sum, chunk) => sum + chunk.bytes, 0)} packed bytes`,
  );

  return chunks;
}

/** The fixed CJ outfit is appended after all accepted native/addon/object partitions. */
function packCjAssets(
  native: Pick<ImgArchive, 'get'>,
  modelsDir: string,
  outDir: string,
): Record<'models' | 'textures', ChunkInfo[]> {
  const player = openArchive(readFileSync(join(modelsDir, 'player.img')));
  const plan = planCjAssets(native, player);
  if (plan.missing.length) throw new Error(`Native CJ source dependencies missing: ${plan.missing.join(', ')}`);
  const entries = plan.entries.map(
    ({ bytes, name }): LoadedEntry => ({
      bytes: new Uint8Array(bytes),
      name,
      size: bytes.byteLength,
    }),
  );
  console.log(
    `  SA-MP native CJ default outfit: ${entries.length} scoped files / ${entries.reduce((sum, entry) => sum + entry.size, 0)} raw bytes`,
  );

  return {
    models: packChunks(
      'models',
      entries.filter((entry) => entry.name.endsWith('.dff')),
      outDir,
    ),
    textures: packChunks(
      'textures',
      entries.filter((entry) => entry.name.endsWith('.txd')),
      outDir,
    ),
  };
}

/** Keep the entire addon namespace separate: never repartition previously packed native chunks. */
function packSampAddonAssets(
  source: SampProfileSource,
  packed: Set<string>,
  outDir: string,
): Record<Exclude<GroupName, 'audio'>, ChunkInfo[]> {
  const addonRoot = argValue('--addon-dir') ?? join(ROOT, '../GTA San Andreas/SAMP');
  const addon = openSampAddonSource(addonRoot);
  if (!addon.getText('samp/samp.ide')) throw new Error(`SA-MP addon catalog not found: ${addonRoot}/SAMP.ide`);
  const plan = planSampAddonAssets(addon, source);
  const names = plan.files.filter((name) => !packed.has(name));
  const entries = names.map((name): LoadedEntry => {
    const data = name.startsWith('samp/') ? addon.get(name) : source.get(name);
    if (!data) throw new Error(`SA-MP addon dependency missing: ${name}`);
    const bytes = new Uint8Array(data);

    return { bytes, name, size: bytes.length };
  });
  const groupOf = (name: string): GroupName =>
    name.endsWith('.ide') ? 'data' : name.endsWith('.col') ? 'models' : looseGroup(name);
  const chunks = Object.fromEntries(
    ['data', 'models', 'textures', 'others'].map((group) => [
      group,
      packChunks(
        group as GroupName,
        entries.filter((entry) => groupOf(entry.name) === group),
        outDir,
      ),
    ]),
  ) as Record<Exclude<GroupName, 'audio'>, ChunkInfo[]>;
  console.log(
    `  SA-MP addon profile: ${plan.records.length} catalog records, ${names.length} added files; namespace samp/, archives SAMP.img → custom.img → SAMPCOL.img`,
  );
  for (const name of names) packed.add(name);

  return chunks;
}

function packSampNativeObjectAssets(
  source: SampProfileSource,
  packed: ReadonlySet<string>,
  outDir: string,
  load: (name: string) => LoadedEntry,
): Record<'models' | 'others' | 'textures', ChunkInfo[]> {
  const plan = planSampNativeObjectAssets(source);
  if (plan.txdCycles.length > 0) throw new Error(`SA-MP native object TXD parent cycles: ${plan.txdCycles.join(', ')}`);
  const additional = sampAssetSupplement(plan, packed, new Set(source.names));
  if (additional.missing.length > 0)
    throw new Error(`SA-MP native object dependencies missing: ${additional.missing.join(', ')}`);
  console.log(
    `  SA-MP native object profile: ${plan.records.length} declared, ${plan.records.filter((record) => !record.unsupported).length} source-complete, ${plan.records.filter((record) => record.unsupported).length} excluded source-incomplete; ${additional.models.length + additional.textures.length + additional.others.length} added files`,
  );

  return {
    models: packChunks('models', additional.models.map(load), outDir),
    others: packChunks('others', additional.others.map(load), outDir),
    textures: packChunks('textures', additional.textures.map(load), outDir),
  };
}

/** Instance ids placed in the EXTERIOR map: text IPLs (excluding interior/) + the binary IPL streams. */
function placedInstanceIds(dataDir: string, gta3: ImgArchive): number[] {
  const ids: number[] = [];
  for (const file of walk(dataDir)) {
    if (!file.toLowerCase().endsWith('.ipl') || /[\\/]interior[\\/]/i.test(file)) {
      continue;
    }
    for (const inst of parseIpl(readFileSync(file, 'utf8'))) {
      ids.push(inst.id);
    }
  }
  for (const name of gta3.names) {
    if (name.endsWith('.ipl')) {
      const buffer = gta3.get(name);
      if (buffer) {
        for (const inst of parseBinaryIpl(buffer)) {
          ids.push(inst.id);
        }
      }
    }
  }

  return ids;
}

/** Read an IDE file from the data folder, or '' when absent (so the parsers just yield nothing). */
function readIde(dataDir: string, name: string): string {
  const path = join(dataDir, name);

  return statSync(path, { throwIfNoEntry: false }) ? readFileSync(path, 'utf8') : '';
}

/** Recursively list every file under `dir`. */
function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(path, out);
    } else {
      out.push(path);
    }
  }

  return out;
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}
