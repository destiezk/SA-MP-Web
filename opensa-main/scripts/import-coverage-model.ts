import type { PackedAsset, SampAssetAudit } from './game-build/samp-profile';

export interface BrowserAssetEvidence {
  category: SampAssetAudit['records'][number]['category'];
  evidence: string;
  id: number;
  rendered: true;
  runtimeConnected: boolean;
}

export interface ImportBrowserEvidence {
  assets: readonly BrowserAssetEvidence[];
  manifestSha256: string;
  schemaVersion: 1;
}

export type ImportCoverageReport = ReturnType<typeof buildImportCoverage>;

interface CoverageInput {
  audits: readonly SampAssetAudit[];
  browserEvidence?: ImportBrowserEvidence;
  game: string;
  manifestSha256: null | string;
  packed: ReadonlyMap<string, PackedAsset>;
  sourceSize: (name: string) => null | number;
}

/** Dependency availability is deliberately not reported as successful model decoding. */
export function buildImportCoverage(input: CoverageInput) {
  if (input.browserEvidence && input.browserEvidence.manifestSha256 !== input.manifestSha256)
    throw new Error('Browser evidence does not match the current manifest SHA-256');
  const records = input.audits.flatMap((audit) =>
    audit.records.map((record) => {
      const sample = input.browserEvidence?.assets.find(
        (asset) => asset.category === record.category && asset.id === record.id,
      );
      if (sample && (record.state !== 'packed' || record.unsupported))
        throw new Error(`Browser evidence references unavailable asset ${record.category}:${record.id}`);

      return {
        browserRuntimeVerified: sample?.runtimeConnected ?? false,
        browserVerified: Boolean(sample),
        category: record.category,
        chunks: [...new Set(record.files.flatMap((name) => input.packed.get(name)?.chunk ?? []))].sort(),
        evidence: sample?.evidence ?? null,
        excludedReason: record.unsupported ?? null,
        files: record.files,
        id: record.id,
        loadable: {
          state: sample
            ? 'browser-rendered'
            : record.state === 'packed'
              ? 'dependencies-available-not-decoded'
              : 'unavailable',
          verified: Boolean(sample),
        },
        model: record.model,
        packed: record.state === 'packed',
        packedMissing: record.packedMissing,
        runtime: {
          limitations: runtimeLimitations(record.category, record.physics),
          loaderConnected: !record.unsupported,
          nativeBehaviorVerified: false,
          path:
            record.category === 'vehicle'
              ? 'SA-MP model ID → vehicles.ide → GtaSaWorldAdapter.loadVehicle → MpWorld'
              : record.category === 'ped' || record.category === 'addon-ped'
                ? 'SA-MP skin ID → ped catalog → GtaSaWorldAdapter → local/remote character'
                : 'SA-MP object ID / IPL → object catalog → objectModelLoader → server objects / world streaming',
          physics: record.physics ?? 'authored-collision-separate-from-render-availability',
          simulationConnected:
            record.category === 'vehicle' &&
            !record.unsupported &&
            record.physics !== undefined &&
            record.physics !== 'specialized-physics-unimplemented',
        },
        sizeMismatch: record.sizeMismatch,
        sourceMissing: record.sourceMissing,
        ...(record.vehicleType ? { vehicleType: record.vehicleType } : {}),
        ...(record.placementCount !== undefined ? { placementCount: record.placementCount } : {}),
      };
    }),
  );
  for (const evidence of input.browserEvidence?.assets ?? [])
    if (!records.some((record) => record.category === evidence.category && record.id === evidence.id))
      throw new Error(`Browser evidence references unknown asset ${evidence.category}:${evidence.id}`);
  const eligible = records.filter((record) => !record.excludedReason);
  const missingSourceFiles = unique(eligible.flatMap((record) => record.sourceMissing));
  const missingPackedFiles = unique(eligible.flatMap((record) => record.packedMissing));
  const sizeMismatchFiles = unique(eligible.flatMap((record) => record.sizeMismatch));
  const txdCycles = unique(input.audits.flatMap((audit) => audit.txdCycles));

  return {
    definitions: {
      browserVerified:
        'Only named samples from current-manifest evidence are accepted; no extrapolation to other catalog IDs.',
      loadable:
        'Dependencies available means a loader can attempt loading. Only an explicit browser evidence sample marks successful decoding/rendering.',
      packed:
        'All listed source dependencies exist in ZIP directories with matching uncompressed sizes; bytes have not been decoded by this audit.',
      runtimeConnected: 'A production loader/capability path exists; this is not per-model native behavior parity.',
      scope:
        'Ordinary native/addon catalogs, fixed normal CJ outfit and core settings. Full wardrobe, missions and every native executable behavior are outside this report.',
      simulationConnected:
        'The vehicle class has a local driving implementation. Only named browser evidence establishes per-asset runtime acceptance; native behavior fidelity remains separately unverified.',
    },
    files: Object.fromEntries(
      unique(records.flatMap((record) => record.files)).map((name) => [
        name,
        {
          chunk: input.packed.get(name)?.chunk ?? null,
          packedBytes: input.packed.get(name)?.bytes ?? null,
          sourceBytes: input.sourceSize(name),
        },
      ]),
    ),
    game: input.game,
    manifestSha256: input.manifestSha256,
    records,
    schemaVersion: 1 as const,
    summary: unique(records.map((record) => record.category)).map((category) => {
      const rows = records.filter((record) => record.category === category);

      return {
        browserRuntimeVerified: rows.filter((record) => record.browserRuntimeVerified).length,
        browserVerified: rows.filter((record) => record.browserVerified).length,
        category,
        declared: rows.length,
        dependenciesAvailable: rows.filter((record) => record.packed).length,
        excluded: rows.filter((record) => record.excludedReason).length,
        loaderConnected: rows.filter((record) => record.runtime.loaderConnected).length,
        packed: rows.filter((record) => record.packed).length,
      };
    }),
    validation: {
      excludedRecords: records.length - eligible.length,
      missingPackedFiles,
      missingSourceFiles,
      passed: missingSourceFiles.length + missingPackedFiles.length + sizeMismatchFiles.length + txdCycles.length === 0,
      sizeMismatchFiles,
      txdCycles,
    },
    vehicleSimulation: unique(
      records.filter((record) => record.category === 'vehicle').map((record) => record.runtime.physics),
    ).map((physics) => {
      const rows = records.filter((record) => record.category === 'vehicle' && record.runtime.physics === physics);

      return {
        browserRuntimeVerified: rows.filter((record) => record.browserRuntimeVerified).length,
        declared: rows.length,
        physics,
        simulationConnected: rows.filter((record) => record.runtime.simulationConnected).length,
      };
    }),
  };
}

export function renderImportCoverageMarkdown(report: ImportCoverageReport): string {
  const rows = report.summary
    .map(
      (row) =>
        `| ${row.category} | ${row.declared} | ${row.excluded} | ${row.packed} | ${row.loaderConnected} | ${row.browserVerified} |`,
    )
    .join('\n');
  const vehicleRows = report.vehicleSimulation
    .map((row) => `| ${row.physics} | ${row.declared} | ${row.simulationConnected} | ${row.browserRuntimeVerified} |`)
    .join('\n');

  return (
    `# GTA import coverage: ${report.game}\n\nManifest SHA-256: \`${report.manifestSha256 ?? 'not-built'}\`\n\n` +
    `| Category | Declared | Excluded | Packed dependencies | Loader connected | Browser verified |\n|---|---:|---:|---:|---:|---:|\n${rows}\n\n` +
    `Vehicle simulation capabilities (partial native fidelity):\n\n| Simulation path | Declared | Class connected | Browser runtime verified |\n|---|---:|---:|---:|\n${vehicleRows}\n\n` +
    `Dependency validation: **${report.validation.passed ? 'passed' : 'failed'}**.\n\n` +
    Object.entries(report.definitions)
      .map(([key, value]) => `- **${key}:** ${value}`)
      .join('\n') +
    '\n\nThe JSON lists every catalog row, required files, chunk assignments, missing dependencies and explicit exclusions. Vehicle rendering availability does not establish specialized vehicle physics.\n' +
    `\nMissing source dependencies: ${report.validation.missingSourceFiles.length}. Missing packed dependencies: ${report.validation.missingPackedFiles.length}. Size mismatches: ${report.validation.sizeMismatchFiles.length}. TXD cycles: ${report.validation.txdCycles.length}.\n`
  );
}

function runtimeLimitations(
  category: SampAssetAudit['records'][number]['category'],
  physics: SampAssetAudit['records'][number]['physics'],
): string[] {
  if (category !== 'vehicle')
    return ['Per-model animation, collision and gameplay acceptance require separate checks.'];
  if (physics === 'two-wheel-balanced-system')
    return [
      'Two authored wheel contacts, rear-wheel drive and grounded rider balance consume selected native handling fields; native bike behavior parity is not established.',
      'Collision/overturn rider fall-off, bicycle pedal/sprint animation and native rider weight fields are connected; exact native damage/skill thresholds and stunt task parity remain unverified.',
    ];
  if (physics === 'boat-buoyancy-system')
    return [
      'Force-based buoyancy uses authored COL, native water polygons and selected handling fields for thrust, resistance and aquaplaning; native boat behavior parity is not established.',
      'Native wave amplitudes/weather and bounded foam wakes are connected to the shared animated surface; the spectrum and buoyancy are adaptations. Interior water, water exclusion inside hulls and full effects remain incomplete.',
    ];
  if (physics === 'specialized-physics-unimplemented')
    return [
      'Asset rendering is connected; specialized aircraft, trailer, quad or train simulation is not implemented.',
    ];

  return [
    'Generic wheeled handling uses selected handling.cfg fields; native vehicle behavior parity is not established.',
  ];
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}
