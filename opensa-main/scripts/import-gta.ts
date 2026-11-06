/** One supported SA-MP asset import, dependency audit and browser demand index. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { generateImportCoverage } from './import-coverage';
import { indexImportManifest } from './import-gta-index';
import { parseImportGtaOptions, validateImportGtaSource } from './import-gta-options';

const HELP = `Usage: npm run import:gta -- [options]
  --source PATH            Native GTA asset root (default: game-src/original-extend)
  --addon-dir PATH         SA-MP addon root (default: source/SAMP, then sibling GTA San Andreas/SAMP)
  --profile samp           Supported browser SA-MP profile (default)
  --game original-extend   Browser game identity (default)
  --audit-only             Index and audit existing packages without rebuilding ZIPs
  --report PATH            Coverage JSON and matching Markdown (default: beside manifest)
  --browser-evidence PATH  Optional verified browser evidence for coverage claims
  --help                   Show this help

Builds preserve all existing content-hashed ZIPs. Native source files are read in place.
Only native asset folders and FEET/GENRL/PAIN_A audio are packed; plugins and radio are excluded.
`;

function main(): void {
  const root = process.cwd();
  const options = parseImportGtaOptions(process.argv.slice(2), root);
  if (options.help) {
    console.log(HELP);

    return;
  }
  validateImportGtaSource(options.sourceRoot);
  const addonNames = statSync(options.addonRoot, { throwIfNoEntry: false })?.isDirectory()
    ? readdirSync(options.addonRoot).map((name) => name.toLowerCase())
    : [];
  if (!addonNames.includes('samp.ide'))
    throw new Error(`SA-MP addon catalog missing: ${join(options.addonRoot, 'SAMP.ide')}; supply --addon-dir`);
  if (!options.auditOnly) {
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'scripts/build-game.ts',
        '--game',
        options.game,
        '--source',
        options.sourceRoot,
        '--addon-dir',
        options.addonRoot,
        '--preserve-chunks',
      ],
      { cwd: root, stdio: 'inherit' },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Asset build failed (${result.signal ?? result.status})`);
  }
  const index = indexImportManifest(options.packedRoot);
  mkdirSync(dirname(options.reportPath), { recursive: true });
  const report = generateImportCoverage({
    addonRoot: options.addonRoot,
    browserEvidencePath: options.browserEvidencePath,
    game: options.game,
    outputPath: options.reportPath,
    packedRoot: options.packedRoot,
    sourceRoot: options.sourceRoot,
  });
  console.log(`Demand index: ${index.entries} files in ${index.chunks} unchanged content-hashed ZIPs`);
  console.log(`Coverage report: ${options.reportPath}`);
  if (!report.validation.passed)
    throw new Error('Import dependency audit failed; see coverage report for missing assets');
  console.log('Import dependency audit passed. Packed assets and browser-verified gameplay are reported separately.');
}

try {
  main();
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
