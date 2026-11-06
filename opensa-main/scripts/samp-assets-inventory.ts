/** Native SA-MP asset availability audit, not a rendering/gameplay readiness claim.
 * node --import tsx scripts/samp-assets-inventory.ts --game original-extend --json /tmp/er1-assets.json
 * Add --require-packed after build-game; --strict-source fails on missing native dependencies.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { auditSampAddonCollision } from './game-build/samp-addon-collision-audit';
import { planSampAddonAssets } from './game-build/samp-addon-profile';
import { auditSampAssets, planSampAssets, planSampNativeObjectAssets } from './game-build/samp-profile';
import { gameArg, gameDir } from './lib/game';
import { openSampAddonSource, openSampAssetSource, packedAssetInventory } from './lib/samp-asset-source';

function main(): void {
  const game = gameArg('original-extend');
  const source = openSampAssetSource(gameDir(game));
  const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
  const packed = packedAssetInventory(join(process.cwd(), 'static/games', `${game}-${version}`));
  const plan = planSampAssets(source);
  const audit = auditSampAssets(plan, (name) => source.sizeOf(name), packed);
  const nativeObjectPlan = planSampNativeObjectAssets(source);
  const nativeObjectAudit = auditSampAssets(nativeObjectPlan, (name) => source.sizeOf(name), packed);
  const nativeObjectGroups = ['placed', 'unplaced'].map((placement) => {
    const rows = nativeObjectAudit.records.filter((record) =>
      placement === 'unplaced' ? record.placementCount === 0 : (record.placementCount ?? 0) > 0,
    );

    return {
      declared: rows.length,
      eligible: rows.filter((record) => !record.unsupported).length,
      packedComplete: rows.filter((record) => record.state === 'packed').length,
      placement,
      sourceComplete: rows.filter((record) => record.sourceMissing.length === 0).length,
    };
  });
  const vehicleIds = new Set(plan.records.filter((record) => record.category === 'vehicle').map((record) => record.id));
  const addonRoot = value('--addon-dir') ?? join(process.cwd(), '../GTA San Andreas/SAMP');
  const addonSource = openSampAddonSource(addonRoot);
  const addonPlan = planSampAddonAssets(addonSource, source);
  const addonAudit = auditSampAssets(
    addonPlan,
    (name) => (name.startsWith('samp/') ? addonSource.sizeOf(name) : source.sizeOf(name)),
    packed,
  );
  const nativePedIds = new Set(plan.records.filter((record) => record.category === 'ped').map((record) => record.id));
  const report = {
    game,
    ...audit,
    addon: {
      ...addonAudit,
      archives: addonSource.archives,
      catalogRegistered: packed.has('samp/samp.ide'),
      collision: auditSampAddonCollision(addonSource, addonPlan),
      duplicateArchiveNames: addonSource.duplicateArchiveNames,
      namespace: 'samp/',
      precedence: [
        'native IDE IDs preserved',
        'SAMP.img',
        'custom.img',
        'SAMPCOL.img',
        'explicit loose files within samp/',
      ],
      root: addonRoot,
      sourceOrigins: Object.fromEntries(
        addonPlan.files.map((name) => [
          name,
          name.startsWith('samp/') ? addonSource.originOf(name) : source.originOf(name),
        ]),
      ),
      status:
        addonSource.names.length === 0
          ? 'not-found'
          : addonAudit.records.every((record) => record.state === 'packed')
            ? 'packed'
            : 'present-source-but-not-packed',
    },
    missingVehicleCatalogIds: Array.from({ length: 212 }, (_, index) => 400 + index).filter(
      (id) => !vehicleIds.has(id),
    ),
    nativeObjects: {
      ...nativeObjectAudit,
      catalogMissingSourceFiles: [
        ...new Set(nativeObjectAudit.records.flatMap((record) => record.sourceMissing)),
      ].sort(),
      excludedRecords: nativeObjectAudit.records.filter((record) => record.unsupported),
      limitations: [
        'Catalog rows and complete packed dependencies establish availability only; rendering, authored COL and gameplay are separate acceptance levels.',
        'Missing-source records retain their expected dependencies and explicit exclusion reason; selected dependency-closure errors are listed separately.',
        'Placed means referenced by a source IPL; unplaced models still require loading when requested by a server.',
      ],
      placementGroups: nativeObjectGroups,
      selectedControls: nativeObjectAudit.records.filter((record) => [1502, 3055, 3095].includes(record.id)),
      sourceOrigins: Object.fromEntries(nativeObjectPlan.files.map((name) => [name, source.originOf(name)])),
    },
    sourceBytesByExtension: Object.fromEntries(
      ['.dff', '.txd', '.ifp'].map((extension) => [
        extension,
        plan.files
          .filter((name) => name.endsWith(extension))
          .reduce((sum, name) => sum + (source.sizeOf(name) ?? 0), 0),
      ]),
    ),
    sourceOrigins: Object.fromEntries(plan.files.map((name) => [name, source.originOf(name)])),
    unmappedNativeSkinIds: Array.from({ length: 289 }, (_, index) => index + 1).filter((id) => !nativePedIds.has(id)),
    unmappedSkinEvidence:
      'Native peds.ide has no ordinary definition for these IDs. GTA reversed eModelID reserves 1=CSPLAY, 2=LOAD_THIS, 3=USE_PREV for cutscenes, not SA-MP skin mappings; SAMP.ide adds only 300–311. Extra archive names without numeric IDE mappings are not assigned invented IDs.',
  };
  if (value('--json')) writeFileSync(value('--json')!, `${JSON.stringify(report, null, 2)}\n`);
  console.log(
    JSON.stringify(
      {
        additionalFiles: report.additionalFiles,
        additionalUncompressedBytes: report.additionalUncompressedBytes,
        addon: {
          additionalFiles: addonAudit.additionalFiles,
          additionalUncompressedBytes: addonAudit.additionalUncompressedBytes,
          archives: report.addon.archives,
          catalogRegistered: report.addon.catalogRegistered,
          categories: addonAudit.categories,
          collision: report.addon.collision.summary,
          collisionParseErrors: report.addon.collision.errors,
          duplicateArchiveNames: report.addon.duplicateArchiveNames,
          missingSourceFiles: addonAudit.missingSourceFiles,
          namespace: report.addon.namespace,
          status: report.addon.status,
          txdCycles: addonAudit.txdCycles,
        },
        categories: report.categories,
        game,
        missingSourceFiles: report.missingSourceFiles,
        missingVehicleCatalogIds: report.missingVehicleCatalogIds,
        nativeObjects: {
          additionalFiles: nativeObjectAudit.additionalFiles,
          additionalUncompressedBytes: nativeObjectAudit.additionalUncompressedBytes,
          catalogMissingSourceFiles: report.nativeObjects.catalogMissingSourceFiles,
          categories: nativeObjectAudit.categories.filter((row) => row.category === 'native-object'),
          excludedRecords: report.nativeObjects.excludedRecords.length,
          placementGroups: nativeObjectGroups,
          profile: nativeObjectAudit.profile,
          selectedControls: report.nativeObjects.selectedControls,
          selectedMissingSourceFiles: nativeObjectAudit.missingSourceFiles,
          selectedPackedMissingFiles: nativeObjectAudit.packedMissingFiles.length,
          selectedPackedSizeMismatchFiles: nativeObjectAudit.packedSizeMismatchFiles,
          txdCycles: nativeObjectAudit.txdCycles,
        },
        profile: report.profile,
        sourceBytes: report.sourceBytes,
        sourceFiles: report.sourceFiles,
        txdCycles: report.txdCycles,
      },
      null,
      2,
    ),
  );
  if (
    process.argv.includes('--strict-source') &&
    (report.missingSourceFiles.length > 0 ||
      report.missingVehicleCatalogIds.length > 0 ||
      addonAudit.missingSourceFiles.length > 0 ||
      addonAudit.txdCycles.length > 0 ||
      report.addon.collision.errors.length > 0 ||
      nativeObjectAudit.missingSourceFiles.length > 0 ||
      nativeObjectAudit.txdCycles.length > 0)
  )
    process.exitCode = 1;
  if (
    (process.argv.includes('--require-packed') &&
      [...report.records, ...addonAudit.records, ...nativeObjectAudit.records].some(
        (record) => !record.unsupported && record.state !== 'packed',
      )) ||
    (process.argv.includes('--require-packed') &&
      (addonAudit.packedMissingFiles.length > 0 ||
        addonAudit.packedSizeMismatchFiles.length > 0 ||
        nativeObjectAudit.packedMissingFiles.length > 0 ||
        nativeObjectAudit.packedSizeMismatchFiles.length > 0))
  )
    process.exitCode = 1;
}

function value(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);

  return index >= 0 ? process.argv[index + 1] : undefined;
}

main();
