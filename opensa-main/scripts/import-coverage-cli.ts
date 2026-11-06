import { resolve } from 'node:path';

import { generateImportCoverage } from './import-coverage';

function value(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`Missing value for ${flag}`);

  return value;
}

const game = value('--game') ?? 'original-extend';
const report = generateImportCoverage({
  addonRoot: value('--addon-dir'),
  browserEvidencePath: value('--browser-evidence'),
  game,
  outputPath: value('--output') ?? '/tmp/opensa-import-coverage.json',
  packedRoot: value('--packed-root'),
  sourceRoot: value('--source') ?? resolve('game-src', game),
});
console.log(JSON.stringify({ game, summary: report.summary, validation: report.validation }, null, 2));
if (!report.validation.passed) process.exitCode = 1;
