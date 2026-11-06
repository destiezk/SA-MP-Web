import { parseIde, parseTimedObjects, parseTxdParents } from '@opensa/renderware/parsers/text/ide.parser';
import { parseBinaryIpl } from '@opensa/renderware/parsers/text/ipl-binary.parser';
import { parseIpl } from '@opensa/renderware/parsers/text/ipl.parser';
import { parsePedDefs } from '@opensa/renderware/parsers/text/ped-defs.parser';
import { parseVehicleDefs } from '@opensa/renderware/parsers/text/vehicle-defs.parser';

export interface PackedAsset {
  readonly bytes: number;
  readonly chunk: string;
}

export interface SampAssetAudit {
  additionalFiles: number;
  additionalUncompressedBytes: number;
  categories: {
    category: SampAssetRecord['category'];
    declared: number;
    eligible: number;
    packedComplete: number;
    sourceComplete: number;
    unsupported: number;
  }[];
  missingSourceFiles: string[];
  packedMissingFiles: string[];
  packedSizeMismatchFiles: string[];
  profile: SampAssetPlan['profile'];
  records: (SampAssetRecord & {
    gameplayVerified: boolean;
    packedMissing: string[];
    renderVerified: boolean;
    sizeMismatch: string[];
    sourceMissing: string[];
    state: string;
  })[];
  sourceBytes: number;
  sourceFiles: number;
  txdCycles: readonly string[];
}

export interface SampAssetPlan {
  readonly files: readonly string[];
  readonly profile: 'samp-addon-v1' | 'samp-native-objects-v1' | 'samp-native-v1';
  readonly records: readonly SampAssetRecord[];
  readonly txdCycles: readonly string[];
}

export interface SampAssetRecord {
  readonly areas?: readonly number[];
  readonly category: 'addon-object' | 'addon-ped' | 'interior' | 'native-object' | 'ped' | 'vehicle';
  readonly files: readonly string[];
  readonly id: number;
  readonly ideName?: string;
  readonly ipls?: readonly string[];
  readonly model: string;
  readonly physics?:
    | 'boat-buoyancy-system'
    | 'generic-ground-system'
    | 'specialized-physics-unimplemented'
    | 'two-wheel-balanced-system';
  readonly placementCount?: number;
  readonly txd: string;
  readonly unsupported?:
    | 'cj-player-img-multipart'
    | 'dynamic-special-slot'
    | 'missing-ide-definition'
    | 'missing-source-assets';
  readonly vehicleType?: string;
}

export interface SampProfileSource {
  get(name: string): ArrayBuffer | null;
  getText(name: string): null | string;
  readonly names: readonly string[];
}

type Dependencies = (model: string, txd: string, extra?: readonly string[]) => string[];

interface InteriorPlacement {
  areas: Set<number>;
  ipls: Set<string>;
  model: string;
}
type ModelCatalog = Map<number, ModelDef>;
/** Bounded native SA-MP profile: ordinary skins, IDs 400–611 and interior placement dependencies.
 * Availability is deliberately separate from render/physics verification. No missions are activated.
 */
interface ModelDef {
  anim?: string;
  model: string;
  txd: string;
}
/** A file existing in a catalog or falling back to another skin never counts as loaded. */
export function auditSampAssets(
  plan: SampAssetPlan,
  sourceSize: (name: string) => null | number,
  packed: ReadonlyMap<string, PackedAsset>,
): SampAssetAudit {
  const files = [...new Set([...plan.files, ...plan.records.flatMap((record) => record.files)])];
  const sizes = new Map(files.map((name) => [name, sourceSize(name)]));
  const records = plan.records.map((record) => {
    const sourceMissing = record.files.filter((name) => sizes.get(name) === null);
    const packedMissing = record.files.filter((name) => !packed.has(name));
    const sizeMismatch = record.files.filter(
      (name) => packed.has(name) && sizes.get(name) !== null && packed.get(name)!.bytes !== sizes.get(name),
    );
    const state =
      record.unsupported ??
      (sourceMissing.length
        ? 'source-missing'
        : packedMissing.length
          ? 'source-present-not-packed'
          : sizeMismatch.length
            ? 'packed-size-mismatch'
            : 'packed');

    return {
      ...record,
      gameplayVerified: false,
      packedMissing,
      renderVerified: false,
      sizeMismatch,
      sourceMissing,
      state,
    };
  });
  const categories = (['ped', 'vehicle', 'interior', 'native-object', 'addon-object', 'addon-ped'] as const).map(
    (category) => {
      const rows = records.filter((record) => record.category === category);
      const eligible = rows.filter((record) => !record.unsupported);

      return {
        category,
        declared: rows.length,
        eligible: eligible.length,
        packedComplete: eligible.filter((record) => record.state === 'packed').length,
        sourceComplete: eligible.filter((record) => record.sourceMissing.length === 0).length,
        unsupported: rows.length - eligible.length,
      };
    },
  );
  const newFiles = plan.files.filter((name) => sizes.get(name) !== null && !packed.has(name));

  return {
    additionalFiles: newFiles.length,
    additionalUncompressedBytes: newFiles.reduce((sum, name) => sum + (sizes.get(name) ?? 0), 0),
    categories,
    missingSourceFiles: plan.files.filter((name) => sizes.get(name) === null),
    packedMissingFiles: plan.files.filter((name) => !packed.has(name)),
    packedSizeMismatchFiles: plan.files.filter(
      (name) => packed.has(name) && sizes.get(name) !== null && packed.get(name)!.bytes !== sizes.get(name),
    ),
    profile: plan.profile,
    records,
    sourceBytes: plan.files.reduce((sum, name) => sum + (sizes.get(name) ?? 0), 0),
    sourceFiles: plan.files.filter((name) => sizes.get(name) !== null).length,
    txdCycles: plan.txdCycles,
  };
}

export function planSampAssets(source: SampProfileSource): SampAssetPlan {
  const { catalog, parents } = readCatalog(source);
  const cycles = new Set<string>();
  const dependencies = dependencyResolver(parents, cycles);
  const records = [
    ...pedRecords(source, dependencies),
    ...vehicleRecords(source, catalog, dependencies),
    ...interiorRecords(source, catalog, dependencies),
  ];

  return {
    files: [...new Set(records.flatMap((record) => record.files))].sort(),
    profile: 'samp-native-v1',
    records,
    txdCycles: [...cycles].sort(),
  };
}

/** Native IDE object sections, including unplaced script props. Keep this supplement separate
 * from samp-native-v1 so extending object coverage cannot repartition accepted native chunks.
 * Incomplete source declarations stay in records; only complete dependencies enter the build.
 */
export function planSampNativeObjectAssets(source: SampProfileSource): SampAssetPlan {
  const { parents } = readCatalog(source);
  const cycles = new Set<string>();
  const dependencies = dependencyResolver(parents, cycles);
  const available = new Set(source.names);
  const placements = collectPlacementCounts(source);
  const objects = new Map<number, SampAssetRecord>();
  for (const name of [...source.names].sort().filter((file) => file.startsWith('data/') && file.endsWith('.ide'))) {
    const text = source.getText(name) ?? '';
    for (const def of [...parseIde(text), ...parseTimedObjects(text)]) {
      if (objects.has(def.id)) continue;
      const files = dependencies(
        def.modelName,
        def.txdName,
        def.anim && def.anim.toLowerCase() !== 'null' ? [`${def.anim.toLowerCase()}.ifp`] : [],
      );
      objects.set(def.id, {
        category: 'native-object',
        files,
        id: def.id,
        ideName: name,
        model: def.modelName.toLowerCase(),
        placementCount: placements.get(def.id) ?? 0,
        txd: def.txdName.toLowerCase(),
        ...(files.some((file) => !available.has(file)) ? { unsupported: 'missing-source-assets' as const } : {}),
      });
    }
  }
  const records = [...objects.values()].sort((a, b) => a.id - b.id);

  return {
    files: [...new Set(records.filter((record) => !record.unsupported).flatMap((record) => record.files))].sort(),
    profile: 'samp-native-objects-v1',
    records,
    txdCycles: [...cycles].sort(),
  };
}

/** Append only dependencies absent from existing buckets; preserve all old chunk assignments. */
export function sampAssetSupplement(
  plan: SampAssetPlan,
  alreadyPacked: ReadonlySet<string>,
  available: ReadonlySet<string>,
): { missing: string[]; models: string[]; others: string[]; textures: string[] } {
  const missing = plan.files.filter((name) => !available.has(name));
  const additional = plan.files.filter((name) => available.has(name) && !alreadyPacked.has(name));

  return {
    missing,
    models: additional.filter((name) => name.endsWith('.dff')),
    others: additional.filter((name) => !name.endsWith('.dff') && !name.endsWith('.txd')),
    textures: additional.filter((name) => name.endsWith('.txd')),
  };
}

function collectInteriorPlacements(source: SampProfileSource): Map<number, InteriorPlacement> {
  const placements = new Map<number, InteriorPlacement>();
  for (const name of [...source.names].sort().filter((file) => file.endsWith('.ipl'))) {
    const textIpl = name.startsWith('data/');
    const bytes = textIpl ? null : source.get(name);
    const instances = textIpl ? parseIpl(source.getText(name) ?? '') : bytes ? parseBinaryIpl(bytes) : [];
    for (const instance of instances) {
      const area = instance.interior & 0xff;
      if (area === 0 && !name.includes('/interior/')) continue;
      const entry = placements.get(instance.id) ?? {
        areas: new Set<number>(),
        ipls: new Set<string>(),
        model: instance.modelName,
      };
      entry.areas.add(area);
      entry.ipls.add(name);
      placements.set(instance.id, entry);
    }
  }

  return placements;
}

function collectPlacementCounts(source: SampProfileSource): Map<number, number> {
  const placements = new Map<number, number>();
  for (const name of [...source.names].sort().filter((file) => !file.startsWith('samp/') && file.endsWith('.ipl'))) {
    const text = name.startsWith('data/');
    const bytes = text ? null : source.get(name);
    const instances = text ? parseIpl(source.getText(name) ?? '') : bytes ? parseBinaryIpl(bytes) : [];
    for (const instance of instances) placements.set(instance.id, (placements.get(instance.id) ?? 0) + 1);
  }

  return placements;
}

function dependencyResolver(parents: ReadonlyMap<string, string>, cycles: Set<string>): Dependencies {
  return (model: string, txd: string, extra: readonly string[] = []): string[] => {
    const files = new Set([`${model.toLowerCase()}.dff`, ...extra]);
    const seen = new Set<string>();
    let current: string | undefined = txd.toLowerCase();
    while (current) {
      if (seen.has(current)) {
        cycles.add(current);
        break;
      }
      seen.add(current);
      files.add(`${current}.txd`);
      current = parents.get(current);
    }

    return [...files].sort();
  };
}

function interiorRecords(
  source: SampProfileSource,
  catalog: ModelCatalog,
  dependencies: Dependencies,
): SampAssetRecord[] {
  return [...collectInteriorPlacements(source)]
    .sort(([a], [b]) => a - b)
    .map(([id, placements]): SampAssetRecord => {
      const def = catalog.get(id);

      return {
        category: 'interior',
        files: def ? dependencies(def.model, def.txd, def.anim && def.anim !== 'null' ? [`${def.anim}.ifp`] : []) : [],
        id,
        model: def?.model ?? placements.model,
        txd: def?.txd ?? '',
        ...(!def ? { unsupported: 'missing-ide-definition' as const } : {}),
        areas: [...placements.areas].sort((a, b) => a - b),
        ipls: [...placements.ipls].sort(),
      };
    });
}

function pedRecords(source: SampProfileSource, dependencies: Dependencies): SampAssetRecord[] {
  const records: SampAssetRecord[] = [];
  for (const def of [...parsePedDefs(source.getText('data/peds.ide') ?? '').values()].sort((a, b) => a.id - b.id)) {
    if (!Number.isInteger(def.id) || def.id < 0 || def.id > 311) continue;
    const unsupported =
      def.id === 0 || def.model.toLowerCase() === 'null'
        ? 'cj-player-img-multipart'
        : /^special\d+$/i.test(def.model)
          ? 'dynamic-special-slot'
          : undefined;
    records.push({
      category: 'ped',
      files: unsupported ? [] : dependencies(def.model, def.txd, ['anim/ped.ifp']),
      id: def.id,
      model: def.model.toLowerCase(),
      txd: def.txd.toLowerCase(),
      ...(unsupported ? { unsupported } : {}),
    });
  }

  return records;
}

function readCatalog(source: SampProfileSource): { catalog: ModelCatalog; parents: Map<string, string> } {
  const catalog: ModelCatalog = new Map();
  const parents = new Map<string, string>();
  for (const name of [...source.names].sort().filter((file) => file.startsWith('data/') && file.endsWith('.ide'))) {
    const text = source.getText(name) ?? '';
    for (const def of [...parseIde(text), ...parseTimedObjects(text)])
      catalog.set(def.id, { anim: def.anim, model: def.modelName.toLowerCase(), txd: def.txdName.toLowerCase() });
    for (const [child, parent] of parseTxdParents(text)) parents.set(child, parent);
  }

  return { catalog, parents };
}

function vehicleRecords(
  source: SampProfileSource,
  catalog: ModelCatalog,
  dependencies: Dependencies,
): SampAssetRecord[] {
  const records: SampAssetRecord[] = [];
  for (const def of [...parseVehicleDefs(source.getText('data/vehicles.ide') ?? '').values()].sort(
    (a, b) => a.id - b.id,
  )) {
    if (!Number.isInteger(def.id) || def.id < 400 || def.id > 611) continue;
    const extra = ['models/generic/vehicle.txd', 'models/generic/wheels.txd'];
    const wheel = catalog.get(def.wheelModelId);
    if (wheel) extra.push(...dependencies(wheel.model, wheel.txd));
    records.push({
      category: 'vehicle',
      files: dependencies(def.model, def.txd, extra),
      id: def.id,
      model: def.model.toLowerCase(),
      physics:
        def.type === 'car'
          ? 'generic-ground-system'
          : def.type === 'bike' || def.type === 'bmx'
            ? 'two-wheel-balanced-system'
            : def.type === 'boat'
              ? 'boat-buoyancy-system'
              : 'specialized-physics-unimplemented',
      txd: def.txd.toLowerCase(),
      vehicleType: def.type,
    });
  }

  return records;
}
