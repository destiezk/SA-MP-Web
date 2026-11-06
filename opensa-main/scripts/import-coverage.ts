import { openArchive } from '@opensa/renderware/archive/img-archive';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { CJ_DEFAULT_ASSETS } from '../packages/game/src/adapters/gta-sa-cj-assets';
import { planCjAssets } from './game-build/cj-profile';
import { planSampAddonAssets } from './game-build/samp-addon-profile';
import {
  auditSampAssets,
  planSampAssets,
  planSampNativeObjectAssets,
  type SampAssetPlan,
} from './game-build/samp-profile';
import { buildImportCoverage, type ImportBrowserEvidence, renderImportCoverageMarkdown } from './import-coverage-model';
import { openSampAddonSource, openSampAssetSource, packedAssetInventory } from './lib/samp-asset-source';

export interface ImportCoverageOptions {
  addonRoot?: string;
  browserEvidencePath?: string;
  game: string;
  outputPath?: string;
  packedRoot?: string;
  sourceRoot: string;
}

/** Audit originals and packed ZIP directories without inflating their model/texture contents. */
export function generateImportCoverage(options: ImportCoverageOptions) {
  const source = openSampAssetSource(resolve(options.sourceRoot));
  const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
  const packedRoot = options.packedRoot ?? join(process.cwd(), 'static/games', `${options.game}-${version}`);
  const manifestPath = join(packedRoot, 'manifest.json');
  const manifestBytes = statSync(manifestPath, { throwIfNoEntry: false }) ? readFileSync(manifestPath) : null;
  const manifestSha256 = manifestBytes ? createHash('sha256').update(manifestBytes).digest('hex') : null;
  const packed = packedAssetInventory(packedRoot);
  const addonRoot = options.addonRoot ?? join(process.cwd(), '../GTA San Andreas/SAMP');
  const addon = openSampAddonSource(addonRoot);
  const playerName = readdirSync(join(options.sourceRoot, 'models')).find(
    (name) => name.toLowerCase() === 'player.img',
  );
  const player = playerName
    ? openArchive(readFileSync(join(options.sourceRoot, 'models', playerName)))
    : { get: () => null };
  const cj = planCjAssets(source, player);
  const cjEntries = new Map(cj.entries.map((entry) => [entry.name, entry.bytes]));
  const cjPlan: SampAssetPlan = {
    files: CJ_DEFAULT_ASSETS.map((asset) => asset.name),
    profile: 'samp-native-v1',
    records: [
      {
        category: 'ped',
        files: CJ_DEFAULT_ASSETS.map((asset) => asset.name),
        id: 0,
        model: 'cj-default-normal-outfit',
        txd: 'cj/',
      },
    ],
    txdCycles: [],
  };
  const nativePlan = planSampAssets(source);
  const ordinaryNativePlan = {
    ...nativePlan,
    records: nativePlan.records.filter((record) => record.id !== 0 || record.category !== 'ped'),
  };
  const sizeOf = (name: string): null | number =>
    name.startsWith('cj/')
      ? (cjEntries.get(name)?.byteLength ?? null)
      : name.startsWith('samp/')
        ? addon.sizeOf(name)
        : source.sizeOf(name);
  const report = buildImportCoverage({
    audits: [ordinaryNativePlan, planSampNativeObjectAssets(source), planSampAddonAssets(addon, source), cjPlan].map(
      (plan) => auditSampAssets(plan, sizeOf, packed),
    ),
    browserEvidence: options.browserEvidencePath ? readBrowserEvidence(options.browserEvidencePath) : undefined,
    game: options.game,
    manifestSha256,
    packed,
    sourceSize: sizeOf,
  });
  const settings = [
    [
      'data/peds.ide',
      'Ordinary native skin IDs and texture/model definitions',
      'SA-MP skin catalog → GtaSaWorldAdapter',
    ],
    [
      'data/vehicles.ide',
      'Vehicle model IDs, type, animation group, wheel dimensions and handling IDs',
      'GtaSaWorldAdapter.ensureVehicleData + SA-MP vehicleModelIndex',
    ],
    [
      'data/handling.cfg',
      'Base handling, bike ! and boat % profiles feed car controls, two-wheel balance and boat forces; native behavior parity remains partial',
      'GtaSaWorldAdapter.vehicleHandling → EnterVehicleSystem + PhysicsWorld',
    ],
    [
      'data/water.dat',
      'Native exterior water polygons supply boat buoyancy sample heights; shader waves and interior water physics are not implemented',
      'GtaSaWorldAdapter.waterHeightAt → BoatDynamics',
    ],
    [
      'data/carcols.dat',
      'Vehicle paint palette and model colour combinations',
      'GtaSaWorldAdapter.resolveVehicleColours',
    ],
    [
      'data/weapon.dat',
      'Supported gun grants, clip/ammo, timing, range and damage; native behavior parity remains partial',
      'WeaponSystem + MpHealth',
    ],
    [
      'data/timecyc.dat',
      'Weather/hour lighting colours and sky parameters',
      'GtaSaWorldAdapter.loadTimecyc → SkyPlugin',
    ],
  ].map(([file, consumed, runtimePath]) => ({
    browserVerified: false,
    chunk: packed.get(file)?.chunk ?? null,
    consumed,
    file,
    packed: packed.has(file) && packed.get(file)?.bytes === sizeOf(file),
    runtimePath,
    sourceBytes: sizeOf(file),
  }));
  const result = {
    ...report,
    capabilities: [
      {
        connected: false,
        feature: 'native-pickup-models',
        limitation:
          'RPC pickups currently use tinted diamond stand-ins. Imported native pickup geometry is not connected to PickupsSystem.',
      },
      {
        connected: true,
        feature: 'native-held-weapon-meshes',
        limitation:
          'Fourteen native firearm models are demand-loaded and bound to actual hands with bounded local/remote aim correction. Full native tasks, crouch, interleaved dual-hand firing and projectile weapons remain partial.',
      },
      {
        connected: false,
        feature: 'remaining-specialized-vehicle-physics',
        limitation:
          'Bike balance and boat buoyancy have partial client implementations; aircraft, quads, trains and trailers lack local driving simulation. Named browser samples and per-class limits are listed separately.',
      },
    ],
    catalogGaps: {
      addonCatalogPresent: addon.names.includes('samp/samp.ide'),
      missingVehicleIds: Array.from({ length: 212 }, (_, index) => index + 400).filter(
        (id) => !nativePlan.records.some((record) => record.category === 'vehicle' && record.id === id),
      ),
      unmappedOrdinarySkinIds: Array.from({ length: 289 }, (_, index) => index + 1).filter(
        (id) => !nativePlan.records.some((record) => record.category === 'ped' && record.id === id),
      ),
    },
    chunks: [...new Set([...packed.values()].map((file) => file.chunk))]
      .sort()
      .map((file) => ({ compressedBytes: statSync(join(packedRoot, file)).size, file })),
    settings,
    source: { addon: resolve(addonRoot), native: resolve(options.sourceRoot) },
    validation: {
      ...report.validation,
      missingPackedFiles: [
        ...new Set([
          ...report.validation.missingPackedFiles,
          ...settings.filter((setting) => setting.chunk === null).map((setting) => setting.file),
        ]),
      ].sort(),
      missingSourceFiles: [
        ...new Set([
          ...report.validation.missingSourceFiles,
          ...settings.filter((setting) => setting.sourceBytes === null).map((setting) => setting.file),
        ]),
      ].sort(),
      passed: report.validation.passed && settings.every((setting) => setting.packed),
      sizeMismatchFiles: [
        ...new Set([
          ...report.validation.sizeMismatchFiles,
          ...settings
            .filter((setting) => setting.chunk !== null && setting.sourceBytes !== null && !setting.packed)
            .map((setting) => setting.file),
        ]),
      ].sort(),
    },
  };
  if (options.outputPath) {
    mkdirSync(dirname(resolve(options.outputPath)), { recursive: true });
    writeFileSync(options.outputPath, `${JSON.stringify(result, null, 2)}\n`);
    const markdownPath = options.outputPath.replace(/\.json$/i, '') + '.md';
    writeFileSync(
      markdownPath,
      renderImportCoverageMarkdown(result) +
        '\n## Imported settings consumers\n\n' +
        settings
          .map(
            (setting) =>
              `- \`${setting.file}\`: ${setting.packed ? 'packed' : 'missing or size mismatch'}; ${setting.consumed}. Consumer: \`${setting.runtimePath}\`. Individual settings are not browser-verified by this audit.`,
          )
          .join('\n') +
        '\n\n## Explicit runtime gaps\n\n' +
        result.capabilities.map((capability) => `- **${capability.feature}:** ${capability.limitation}`).join('\n') +
        '\n',
    );
  }

  return result;
}

function readBrowserEvidence(path: string): ImportBrowserEvidence {
  const input: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (
    !input ||
    typeof input !== 'object' ||
    !('schemaVersion' in input) ||
    input.schemaVersion !== 1 ||
    !('manifestSha256' in input) ||
    typeof input.manifestSha256 !== 'string' ||
    !('assets' in input) ||
    !Array.isArray(input.assets)
  )
    throw new Error('Invalid browser evidence: expected schemaVersion 1, manifestSha256 and assets');
  const categories = new Set(['addon-object', 'addon-ped', 'interior', 'native-object', 'ped', 'vehicle']);
  for (const asset of input.assets as unknown[]) {
    if (
      !asset ||
      typeof asset !== 'object' ||
      !('category' in asset) ||
      typeof asset.category !== 'string' ||
      !categories.has(asset.category) ||
      !('id' in asset) ||
      typeof asset.id !== 'number' ||
      !Number.isInteger(asset.id) ||
      !('rendered' in asset) ||
      asset.rendered !== true ||
      !('runtimeConnected' in asset) ||
      typeof asset.runtimeConnected !== 'boolean' ||
      !('evidence' in asset) ||
      typeof asset.evidence !== 'string' ||
      !asset.evidence.trim()
    )
      throw new Error('Invalid browser evidence asset');
    if (!statSync(resolve(dirname(path), asset.evidence), { throwIfNoEntry: false })?.isFile())
      throw new Error(`Browser evidence artifact is missing: ${asset.evidence}`);
  }

  return input as ImportBrowserEvidence;
}
