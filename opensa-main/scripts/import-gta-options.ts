import { statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

import { version } from '../package.json';

export interface ImportGtaOptions {
  addonRoot: string;
  auditOnly: boolean;
  browserEvidencePath?: string;
  game: 'original-extend';
  help: boolean;
  packedRoot: string;
  reportPath: string;
  sourceRoot: string;
}

export function parseImportGtaOptions(args: readonly string[], root: string): ImportGtaOptions {
  const values = new Map<string, string>();
  const switches = new Set<string>();
  const valueFlags = new Set(['--addon-dir', '--browser-evidence', '--game', '--profile', '--report', '--source']);
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (values.has(flag) || switches.has(flag)) throw new Error(`Duplicate argument: ${flag}`);
    if (flag === '--audit-only' || flag === '--help') {
      switches.add(flag);
    } else if (valueFlags.has(flag)) {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
      values.set(flag, value);
    } else throw new Error(`Unknown argument: ${flag}`);
  }
  if (values.has('--game') && values.get('--game') !== 'original-extend')
    throw new Error('The SA-MP import profile requires --game original-extend');
  if (values.has('--profile') && values.get('--profile') !== 'samp')
    throw new Error('The supported import profile is --profile samp');
  const sourceRoot = resolve(root, values.get('--source') ?? 'game-src/original-extend');
  const sourceAddon = join(sourceRoot, 'SAMP');
  const packedRoot = join(root, 'static', 'games', `original-extend-${version}`);
  const reportPath = resolve(root, values.get('--report') ?? join(packedRoot, 'import-coverage.json'));
  if (
    reportPath === join(packedRoot, 'manifest.json') ||
    reportPath.toLowerCase().endsWith('.zip') ||
    reportPath === sourceRoot ||
    reportPath.startsWith(`${sourceRoot}${sep}`)
  )
    throw new Error('Report must not overwrite the manifest, ZIP packages or native source files');

  return {
    addonRoot: resolve(
      root,
      values.get('--addon-dir') ??
        (statSync(sourceAddon, { throwIfNoEntry: false })?.isDirectory() ? sourceAddon : '../GTA San Andreas/SAMP'),
    ),
    auditOnly: switches.has('--audit-only'),
    browserEvidencePath: values.has('--browser-evidence')
      ? resolve(root, values.get('--browser-evidence')!)
      : undefined,
    game: 'original-extend',
    help: switches.has('--help'),
    packedRoot,
    reportPath,
    sourceRoot,
  };
}

/** Fail before writing packs; source bytes stay in their original installation. */
export function validateImportGtaSource(root: string): void {
  const required = [
    'models/gta3.img',
    'models/gta_int.img',
    'models/player.img',
    'data/gta.dat',
    'data/default.ide',
    'data/peds.ide',
    'data/vehicles.ide',
    'data/weapon.dat',
  ];
  const missing = required.filter((name) => !statSync(join(root, name), { throwIfNoEntry: false })?.isFile());
  if (missing.length) throw new Error(`Incomplete GTA source at ${root}; missing: ${missing.join(', ')}`);
}
