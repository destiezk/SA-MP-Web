/**
 * Real-file SFX probe (plan: audio foundation, track O1). Parses the game's ACTUAL audio files straight
 * from the install (`AUDIO/SFX/FEET|GENRL|PAIN_A` + `AUDIO/CONFIG/*.dat`, Node fs — no fetch) with the
 * production parser (`packages/game/src/audio/sfx-bank.ts`) and prints, per bank: sound count, offset /
 * size bounds, a sample-rate histogram and min/max/mean PCM peak, flagging anything implausible.
 * Exits non-zero on structural errors — the main session's live verification tool.
 *
 * Usage: npx tsx scripts/audio-probe.ts [--root "/path/to/GTA San Andreas"]
 * (default root: the sibling install folder next to the repo).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  BANK_HEADER_BYTES,
  type BankLookupEntry,
  parseBankLookup,
  parsePakFiles,
  parseSfxBank,
  readSoundPcm,
  type SfxBank,
} from '../packages/game/src/audio/sfx-bank';
import { SFX_BANK, weaponShotRef } from '../packages/game/src/audio/sound-ids';

const DEFAULT_ROOT = join(process.cwd(), '..', 'GTA San Andreas');

/** Only the paks we ship are probed (SCRIPT/SPC_* are 0.1–1.1 GB ped speech — out of scope). */
const PROBED_PAKS = ['FEET', 'GENRL', 'PAIN_A'] as const;

interface BankReport {
  bankId: number;
  boundsError: null | string;
  contiguousError: null | string;
  loopingSounds: number;
  maxPeak: number;
  meanPeak: number;
  minPeak: number;
  pakName: string;
  rateHistogram: string;
  sizeBytes: number;
  soundCount: number;
  zeroPeakSounds: number;
}

interface ProbeResult {
  reports: BankReport[];
  structuralErrors: number;
  warnings: number;
}

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);

  return index >= 0 ? process.argv[index + 1] : undefined;
}

/** Catalog spot-checks: the refs round 2 wires first must resolve to real, non-silent sounds. */
function catalogSpotChecks(paks: ReadonlyMap<string, Uint8Array>, lookup: readonly BankLookupEntry[]): void {
  console.log('\ncatalog spot-checks (sound-ids.ts)');
  for (const weaponId of [22, 24, 29, 30, 34]) {
    const ref = weaponShotRef(weaponId, false);
    const genrl = paks.get('GENRL')!;
    const bank = parseSfxBank(genrl, ref.bank, lookup[ref.bank]);
    const sound = bank.sounds[ref.sound];
    const peak = peakOf(genrl, bank, ref.sound);
    const details = sound
      ? `${sound.sampleRate} Hz, ${(sound.size / 1024).toFixed(1)} KB, peak ${peak.peak.toFixed(0)}`
      : 'MISSING';
    console.log(
      `  weapon ${weaponId}: bank ${ref.bank} sound ${ref.sound} — ${details}${peak.peak === 0 ? ' (SILENT!)' : ''}`,
    );
  }
  const feet = parseSfxBank(paks.get('FEET')!, SFX_BANK.FEET_GENERIC, lookup[SFX_BANK.FEET_GENERIC]);
  console.log(
    `  footsteps: bank ${SFX_BANK.FEET_GENERIC} has ${feet.sounds.length} sounds (game uses 1–5 generic, 7–8 skate)`,
  );
  const pain = parseSfxBank(paks.get('PAIN_A')!, SFX_BANK.PAIN_A_MALE, lookup[SFX_BANK.PAIN_A_MALE]);
  console.log(`  pain (male): bank ${SFX_BANK.PAIN_A_MALE} has ${pain.sounds.length} sounds`);
}

function main(): void {
  const root = argValue('--root') ?? DEFAULT_ROOT;
  const sfxDir = join(root, 'AUDIO', 'SFX');
  const configDir = join(root, 'AUDIO', 'CONFIG');

  const pakNames = parsePakFiles(readFileSync(join(configDir, 'PakFiles.dat'))).map((pak) => pak.name);
  const lookup = parseBankLookup(readFileSync(join(configDir, 'BankLkup.dat')));
  console.log(`root        ${root}`);
  console.log(`paks        ${pakNames.join(', ')}`);
  console.log(`banks       ${lookup.length} (BankLkup.dat)`);

  const paks = new Map<string, Uint8Array>(PROBED_PAKS.map((name) => [name, readFileSync(join(sfxDir, name))]));
  for (const [name, bytes] of paks) {
    console.log(`pak ${name.padEnd(6)}  ${(bytes.length / 1024 / 1024).toFixed(1)} MB`);
  }

  const { reports, structuralErrors, warnings } = probeBanks(paks, pakNames, lookup);
  printTables(reports, paks);
  printSummary(reports, structuralErrors, warnings);
  catalogSpotChecks(paks, lookup);

  if (structuralErrors > 0) {
    console.error(`\nFAIL: ${structuralErrors} structural error(s)`);
    process.exit(1);
  }
  console.log('\nOK: no structural errors');
}

/** Peak absolute sample of one sound (16-bit domain). */
function peakOf(bytes: Uint8Array, bank: SfxBank, index: number): { peak: number } {
  const pcm = readSoundPcm(bytes, bank, index);
  let peak = 0;
  for (const sample of pcm) {
    const magnitude = Math.abs(sample);
    if (magnitude > peak) {
      peak = magnitude;
    }
  }

  return { peak };
}

/** Aggregate sanity summary. */
function printSummary(reports: readonly BankReport[], structuralErrors: number, warnings: number): void {
  const totalSounds = reports.reduce((sum, report) => sum + report.soundCount, 0);
  const allRates = new Set<string>();
  for (const report of reports) {
    for (const token of report.rateHistogram.split(' ')) {
      if (token) {
        allRates.add(token.split('Hz')[0]);
      }
    }
  }
  const ratesRange = [...allRates].map(Number).sort((a, b) => a - b);
  const minPeak = Math.min(...reports.map((report) => report.minPeak)).toFixed(0);
  const maxPeak = Math.max(...reports.map((report) => report.maxPeak)).toFixed(0);
  console.log('\nsummary');
  console.log(`  banks probed      ${reports.length}`);
  console.log(`  sounds total      ${totalSounds}`);
  console.log(
    `  sample-rate range ${ratesRange[0]}–${ratesRange[ratesRange.length - 1]} Hz (${ratesRange.length} distinct)`,
  );
  console.log(`  PCM peak range    ${minPeak}–${maxPeak} / 32767`);
  console.log(`  warnings          ${warnings}`);
  console.log(`  structural errors ${structuralErrors}`);
}

/** Per-pak table, compact: one line per bank. */
function printTables(reports: readonly BankReport[], paks: ReadonlyMap<string, Uint8Array>): void {
  for (const pakName of paks.keys()) {
    const banks = reports.filter((report) => report.pakName === pakName);
    console.log(`\n${pakName} — ${banks.length} banks`);
    console.log('  bank  sounds   size(B)   loop  rates                       peak min/mean/max');
    for (const report of banks) {
      const line =
        `  ${String(report.bankId).padStart(4)}  ${String(report.soundCount).padStart(6)}  ${String(report.sizeBytes).padStart(8)}` +
        `  ${String(report.loopingSounds).padStart(4)}  ${report.rateHistogram.padEnd(27)}` +
        `  ${report.minPeak.toFixed(0)}/${report.meanPeak.toFixed(0)}/${report.maxPeak.toFixed(0)}`;
      console.log(report.boundsError ? `  ${String(report.bankId).padStart(4)}  ERROR ${report.boundsError}` : line);
      if (report.contiguousError) {
        console.log(`       ⚠ contiguity: ${report.contiguousError}`);
      }
      if (report.zeroPeakSounds > 0) {
        console.log(`       ⚠ ${report.zeroPeakSounds} silent (zero-peak) sound(s)`);
      }
    }
  }
}

/** Parse every bank of the probed paks, tracking structural errors + warnings. */
function probeBanks(
  paks: ReadonlyMap<string, Uint8Array>,
  pakNames: readonly string[],
  lookup: readonly BankLookupEntry[],
): ProbeResult {
  let structuralErrors = 0;
  let warnings = 0;
  const reports: BankReport[] = [];
  // Contiguity: each bank should start where the previous one in its pak ended (header + payload).
  const cursor = new Map<string, number>([...paks.keys()].map((name) => [name, 0]));

  for (let bankId = 0; bankId < lookup.length; bankId += 1) {
    const entry = lookup[bankId];
    const pakName = pakNames[entry.pakFileNo];
    const bytes = pakName !== undefined ? paks.get(pakName) : undefined;
    if (!pakName || !bytes) {
      continue; // SCRIPT / SPC_* — not probed
    }
    const report = reportOf(bytes, bankId, entry, pakName, cursor.get(pakName) ?? 0);
    reports.push(report);
    cursor.set(pakName, entry.offset + BANK_HEADER_BYTES + entry.size);
    structuralErrors += report.boundsError !== null ? 1 : 0;
    warnings += (report.contiguousError !== null ? 1 : 0) + (report.zeroPeakSounds > 0 ? 1 : 0);
  }

  return { reports, structuralErrors, warnings };
}

/** One bank's report — a bounds error yields a failed (but present) row instead of aborting the probe. */
function reportOf(
  bytes: Uint8Array,
  bankId: number,
  entry: BankLookupEntry,
  pakName: string,
  expectedOffset: number,
): BankReport {
  try {
    const bank = parseSfxBank(bytes, bankId, entry);
    const peaks = bank.sounds.map((_, index) => peakOf(bytes, bank, index));
    const rates = new Map<number, number>();
    for (const sound of bank.sounds) {
      rates.set(sound.sampleRate, (rates.get(sound.sampleRate) ?? 0) + 1);
    }

    return {
      bankId,
      boundsError: null,
      contiguousError: expectedOffset === entry.offset ? null : `expected ${expectedOffset}, got ${entry.offset}`,
      loopingSounds: bank.sounds.filter((sound) => sound.loopStart !== null).length,
      maxPeak: Math.max(...peaks.map((p) => p.peak), 0),
      meanPeak: peaks.reduce((sum, p) => sum + p.peak, 0) / Math.max(1, peaks.length),
      minPeak: peaks.length > 0 ? Math.min(...peaks.map((p) => p.peak)) : 0,
      pakName,
      rateHistogram: [...rates.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([rate, n]) => `${rate}Hz×${n}`)
        .join(' '),
      sizeBytes: entry.size,
      soundCount: bank.sounds.length,
      zeroPeakSounds: peaks.filter((p) => p.peak === 0).length,
    };
  } catch (error) {
    return {
      bankId,
      boundsError: String(error),
      contiguousError: null,
      loopingSounds: 0,
      maxPeak: 0,
      meanPeak: 0,
      minPeak: 0,
      pakName,
      rateHistogram: '',
      sizeBytes: entry.size,
      soundCount: 0,
      zeroPeakSounds: 0,
    };
  }
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}
