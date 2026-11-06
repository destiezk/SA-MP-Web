/**
 * Install validation + coverage report (plan 053, step 8). The local loader no longer guesses a subset of the
 * install; instead, at `init()` it checks that the folder holds what the SA-MP client needs and reports — by
 * name — every skin, vehicle, weapon model and radar tile it cannot serve. Structurally required files (and
 * the configured main character/vehicles) abort boot with {@link InstallIncompleteError}; everything else is
 * returned in the report and logged, never silently skipped.
 */
import { parsePedDefs, type PedDef } from '@opensa/renderware/parsers/text/ped-defs.parser';
import { parseVehicleDefs } from '@opensa/renderware/parsers/text/vehicle-defs.parser';

import type { Catalog, InstallSource } from './build-vfs';

import { CJ_ASSETS } from './build-vfs';

export interface AnalyseOptions {
  /** Ped models the game itself spawns (e.g. the main character): unresolved ⇒ fatal. */
  peds?: readonly string[];
  /** Vehicle models the game itself spawns: unresolved ⇒ fatal. */
  vehicles?: readonly string[];
}

export interface CoverageReport {
  addon: { archives: number; present: boolean };
  catalogFiles: number;
  /** Non-fatal problems met while opening the install. */
  issues: string[];
  /** Useful-but-not-fatal files absent from the folder. */
  missingRecommended: string[];
  /** Fatal: boot is refused while this is non-empty. */
  missingRequired: string[];
  peds: ModelCoverage & { unsupported: ModelGap[] };
  radarTiles: { missing: string[]; total: number };
  vehicles: ModelCoverage;
  weapons: { missing: ModelGap[]; total: number };
}

export interface ModelCoverage {
  available: number;
  missing: ModelGap[];
  total: number;
}

/** One model the install cannot serve completely. */
export interface ModelGap {
  id: number;
  missing: string[];
  name: string;
}

/** Loose files the client cannot boot without (the dev importer's required set + what ped/vehicle/HUD need). */
export const REQUIRED_FILES: readonly string[] = [
  'anim/ped.ifp',
  'data/carcols.dat',
  'data/default.ide',
  'data/gta.dat',
  'data/handling.cfg',
  'data/peds.ide',
  'data/vehicles.ide',
  'data/weapon.dat',
  'models/generic/vehicle.txd',
  'models/hud.txd',
];

/** Present in every stock install; their absence degrades visuals/audio but does not block boot. */
export const RECOMMENDED_FILES: readonly string[] = [
  'audio/config/pakfiles.dat',
  'audio/sfx/feet',
  'audio/sfx/genrl',
  'audio/sfx/pain_a',
  'data/object.dat',
  'models/coll/peds.col',
  'models/coll/vehicles.col',
  'models/coll/weapons.col',
  'models/fonts.txd',
  'models/generic/wheels.dff',
  'models/generic/wheels.txd',
];

/** The radar is a 12×12 grid of `radarNN.txd` tiles (mirrors `RADAR_TILE_COUNT` in the game package). */
export const RADAR_TILE_COUNT = 144;

const SAMP_ADDON_HINT = 'SAMP/SAMP.img (SA-MP addon: skins 300-311 and custom server objects)';
/** Addon IDE catalogs that add skins beyond `peds.ide` (same files the game's ped catalog reads). */
const ADDON_PED_IDES = ['samp/samp.ide', 'samp/custom.ide'];

interface Candidate {
  files: readonly string[];
  id: number;
  name: string;
}

export class InstallIncompleteError extends Error {
  constructor(readonly report: CoverageReport) {
    super(
      `The selected folder is not a complete GTA San Andreas install. Missing: ${report.missingRequired.join(', ')}`,
    );
    this.name = 'InstallIncompleteError';
  }
}

/** Check the install against the client's needs. Reads only the small IDE/DAT text files. */
export async function analyseInstall(
  source: InstallSource,
  catalog: Catalog,
  options: AnalyseOptions,
): Promise<CoverageReport> {
  const missingRequired = REQUIRED_FILES.filter((path) => !catalog.has(path));
  if (!source.gtaInt) missingRequired.push('models/gta_int.img');
  if (!source.player) missingRequired.push('models/player.img');
  for (const asset of CJ_ASSETS) {
    if (!catalog.has(asset.name)) missingRequired.push(asset.name);
  }

  const missingRecommended = RECOMMENDED_FILES.filter((path) => !catalog.has(path));
  if (![...catalog.keys()].some((name) => /^text\/.+\.gxt$/.test(name))) missingRecommended.push('text/*.gxt');
  const addonPresent = source.addon.length > 0;
  if (!addonPresent) missingRecommended.push(SAMP_ADDON_HINT);

  const text = (path: string): Promise<string> =>
    catalog.has(path) ? source.readLooseText(path) : Promise.resolve('');
  const missingOf = (files: readonly string[]): string[] => files.filter((file) => !catalog.has(file));

  const pedDefs = parsePedDefs(await text('data/peds.ide'));
  const peds = pedCoverage(pedDefs, missingOf);
  for (const ide of ADDON_PED_IDES) {
    addAddonPeds(peds, pedDefs, parsePedDefs(await text(ide)), catalog);
  }
  const vehicleDefs = parseVehicleDefs(await text('data/vehicles.ide'));
  const vehicles = coverage(
    [...vehicleDefs.values()].map((def) => ({
      files: [`${def.model}.dff`, `${def.txd}.txd`],
      id: def.id,
      name: def.model,
    })),
    missingOf,
  );
  const weapons = weaponModels(await text('data/default.ide')).map((def) => ({
    files: [`${def.model}.dff`, `${def.txd}.txd`],
    id: def.id,
    name: def.model,
  }));
  const radar = Array.from({ length: RADAR_TILE_COUNT }, (_, index) => `radar${String(index).padStart(2, '0')}.txd`);

  for (const name of options.peds ?? []) {
    const def = pedDefs.get(name.toLowerCase());
    if (!def) missingRequired.push(`ped "${name}" is not defined in peds.ide`);
    else
      addGap(
        missingRequired,
        'ped',
        name,
        missingOf([`${def.model.toLowerCase()}.dff`, `${def.txd.toLowerCase()}.txd`]),
      );
  }
  for (const name of options.vehicles ?? []) {
    const def = vehicleDefs.get(name.toLowerCase());
    if (!def) missingRequired.push(`vehicle "${name}" is not defined in vehicles.ide`);
    else
      addGap(
        missingRequired,
        'vehicle',
        name,
        missingOf([`${def.model.toLowerCase()}.dff`, `${def.txd.toLowerCase()}.txd`]),
      );
  }

  return {
    addon: { archives: source.addon.length, present: addonPresent },
    catalogFiles: catalog.size,
    issues: [...(source.issues ?? [])],
    missingRecommended,
    missingRequired,
    peds,
    radarTiles: { missing: missingOf(radar), total: RADAR_TILE_COUNT },
    vehicles,
    weapons: { missing: coverage(weapons, missingOf).missing, total: weapons.length },
  };
}

/** Human-readable lines for the console / diagnostics (one per gap class, then one per missing model). */
export function formatReport(report: CoverageReport): string[] {
  const lines = [
    `catalog: ${report.catalogFiles} files; SA-MP addon ${report.addon.present ? `${report.addon.archives} archive(s)` : 'absent'}`,
    `skins: ${report.peds.available}/${report.peds.total} available, ${report.peds.missing.length} missing, ${report.peds.unsupported.length} unsupported`,
    `vehicles: ${report.vehicles.available}/${report.vehicles.total} available, ${report.vehicles.missing.length} missing`,
    `weapon models: ${report.weapons.total - report.weapons.missing.length}/${report.weapons.total} available`,
    `radar tiles: ${report.radarTiles.total - report.radarTiles.missing.length}/${report.radarTiles.total} available`,
  ];
  if (report.peds.unsupported.length > 0) {
    lines.push(
      `unsupported skin ids (CJ outfit / special actors, not in the packs either): ${report.peds.unsupported.map((gap) => gap.id).join(', ')}`,
    );
  }
  const detail = (label: string, gaps: readonly ModelGap[]): string[] =>
    gaps.map((gap) => `${label} ${gap.name} (id ${gap.id}): ${gap.missing.join(', ')}`);
  lines.push(...detail('missing skin', report.peds.missing), ...detail('missing vehicle', report.vehicles.missing));
  lines.push(...detail('missing weapon model', report.weapons.missing));
  if (report.radarTiles.missing.length > 0) lines.push(`missing radar tiles: ${report.radarTiles.missing.join(', ')}`);
  lines.push(...report.missingRecommended.map((path) => `recommended file absent: ${path}`));
  lines.push(...report.issues.map((issue) => `install issue: ${issue}`));

  return lines;
}

/** Skins from the SA-MP addon IDEs (ids not in peds.ide): resolve `samp/<file>` first, then the bare name. */
function addAddonPeds(
  into: ModelCoverage,
  nativeDefs: ReadonlyMap<string, PedDef>,
  addonDefs: ReadonlyMap<string, PedDef>,
  catalog: Catalog,
): void {
  const knownIds = new Set([...nativeDefs.values()].map((def) => def.id));
  for (const def of addonDefs.values()) {
    if (knownIds.has(def.id)) continue;
    knownIds.add(def.id);
    const resolve = (file: string, extension: string): string => {
      const scoped = `samp/${file.toLowerCase()}.${extension}`;

      return catalog.has(scoped) ? scoped : `${file.toLowerCase()}.${extension}`;
    };
    const absent = [resolve(def.model, 'dff'), resolve(def.txd, 'txd')].filter((file) => !catalog.has(file));
    into.total += 1;
    if (absent.length > 0) {
      into.missing.push({
        id: def.id,
        missing: absent.map((file) => file.replace(/^samp\//, '')),
        name: def.model.toLowerCase(),
      });
    } else {
      into.available += 1;
    }
  }
}

function addGap(into: string[], kind: string, name: string, missing: readonly string[]): void {
  if (missing.length > 0) into.push(`${kind} "${name}": ${missing.join(', ')}`);
}

function coverage(candidates: readonly Candidate[], missingOf: (files: readonly string[]) => string[]): ModelCoverage {
  const missing: ModelGap[] = [];
  for (const candidate of candidates) {
    const absent = missingOf(candidate.files.map((file) => file.toLowerCase()));
    if (absent.length > 0) missing.push({ id: candidate.id, missing: absent, name: candidate.name });
  }

  return { available: candidates.length - missing.length, missing, total: candidates.length };
}

/** Skin 0 (CJ, served by the `cj/` outfit) and 290-299 (`specialNN`, streamed from cutscene.img) have no plain model. */
function isUnsupportedPed(def: PedDef): boolean {
  return def.id === 0 || /^special\d+$/i.test(def.model);
}

function pedCoverage(
  defs: ReadonlyMap<string, PedDef>,
  missingOf: (files: readonly string[]) => string[],
): ModelCoverage & { unsupported: ModelGap[] } {
  const all = [...defs.values()];
  const unsupported = all
    .filter(isUnsupportedPed)
    .map((def) => ({ id: def.id, missing: [], name: def.model.toLowerCase() }));
  const supported = all.filter((def) => !isUnsupportedPed(def));

  return {
    ...coverage(
      supported.map((def) => ({
        files: [`${def.model}.dff`, `${def.txd}.txd`],
        id: def.id,
        name: def.model.toLowerCase(),
      })),
      missingOf,
    ),
    unsupported,
  };
}

/** The default.ide `weap` section (own column layout, absent from the world-object IDE parser). */
function weaponModels(text: string): { id: number; model: string; txd: string }[] {
  const out: { id: number; model: string; txd: string }[] = [];
  let inWeapons = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim().toLowerCase();
    if (line === 'weap' || line === 'end') {
      inWeapons = line === 'weap';
      continue;
    }
    if (!inWeapons || line.length === 0) continue;
    const [rawId, model, txd] = line.split(',').map((part) => part.trim());
    const id = Number(rawId);
    if (Number.isInteger(id) && model && txd) out.push({ id, model, txd });
  }

  return out;
}
