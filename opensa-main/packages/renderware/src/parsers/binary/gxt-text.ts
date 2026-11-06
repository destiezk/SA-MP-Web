import type { AssetFileSystem } from '../../archive/asset-fs';

import { parseVehicleDefs } from '../text/vehicle-defs.parser';
import { parseZones } from '../text/zon.parser';
import { gxtKeyHash, type GxtTable, parseGxtTable } from './gxt';

/** The install's primary text table, the one the game reads. */
export const PRIMARY_GXT = 'text/american.gxt';

/** The other shipped tables; only western (Latin) ones are used, and only to recover untranslated English text. */
export const SIBLING_GXTS: readonly string[] = [
  'text/french.gxt',
  'text/german.gxt',
  'text/italian.gxt',
  'text/spanish.gxt',
];

/**
 * A sibling string counts as the original English text when at least this many Latin siblings carry the very
 * same string: a translation differs per language, a proper name ("Ocean Flats", "Buffalo") does not. Three of
 * four tolerates the one language that accents or renames it ("Little México"); two of four would also accept a
 * coincidence between two non-English tables ("Bici" in Italian and Spanish).
 */
export const MIN_AGREEING_SIBLINGS = 3;

/**
 * The only keys the client shows from the GXT: the `info.zon` zone labels (area name) and the `vehicles.ide` gameNames
 * (vehicle name), read from the same asset source. The English preference is limited to these: an agreement of
 * three western tables is only proof of "untranslated proper name" for names, not for text in general (Tuesday is
 * `MAR` in French, Italian and Spanish; a weight is `38 kg` where the Russian text says pounds).
 */
export function consumedNameKeys(fs: Pick<AssetFileSystem, 'getText'>): ReadonlySet<number> {
  const keys = new Set<number>();
  for (const zone of parseZones(fs.getText('data/info.zon') ?? '')) keys.add(gxtKeyHash(zone.label));
  for (const def of parseVehicleDefs(fs.getText('data/vehicles.ide') ?? '').values())
    keys.add(gxtKeyHash(def.gameName));

  return keys;
}

/**
 * Load the display-text table for `primaryName` (null when absent), reading it as {@link mergeGxtText} describes.
 * A sibling that is missing or unparsable is skipped; the primary table's own errors propagate.
 */
export function loadGxtText(
  fs: Pick<AssetFileSystem, 'get' | 'getText'>,
  primaryName: string = PRIMARY_GXT,
  siblingNames: readonly string[] = SIBLING_GXTS,
): Map<number, string> | null {
  const buffer = fs.get(primaryName);
  if (!buffer) return null;
  const primary = parseGxtTable(buffer);
  if (primary.script === 'latin') return primary.entries;

  const siblings: GxtTable[] = [];
  for (const name of siblingNames) {
    const sibling = fs.get(name);
    if (!sibling) continue;
    try {
      siblings.push(parseGxtTable(sibling));
    } catch {
      continue;
    }
  }

  return mergeGxtText(primary, siblings, consumedNameKeys(fs));
}

/**
 * Preference order for readable text, per key:
 * 1. A Latin primary table is used as it is.
 * 2. Otherwise (the primary is the Russian layout, decoded to Cyrillic), for the `englishKeys` only (see
 *    {@link consumedNameKeys}): the text that at least {@link MIN_AGREEING_SIBLINGS} Latin siblings share, i.e. the
 *    untranslated English name.
 * 3. Otherwise the primary's own decoded text (every other key, whatever the siblings say).
 * Only primary keys appear in the result; the choice depends on the files alone.
 */
export function mergeGxtText(
  primary: GxtTable,
  siblings: readonly GxtTable[],
  englishKeys: ReadonlySet<number>,
): Map<number, string> {
  if (primary.script === 'latin') return primary.entries;
  const latin = siblings.filter((sibling) => sibling.script === 'latin');
  const merged = new Map(primary.entries);
  for (const hash of englishKeys) {
    if (!primary.entries.has(hash)) continue;
    const shared = agreedText(hash, latin);
    if (shared !== null) merged.set(hash, shared);
  }

  return merged;
}

function agreedText(hash: number, tables: readonly GxtTable[]): null | string {
  const counts = new Map<string, number>();
  for (const table of tables) {
    const text = table.entries.get(hash);
    if (text === undefined || text.trim() === '') continue;
    const count = (counts.get(text) ?? 0) + 1;
    if (count >= MIN_AGREEING_SIBLINGS) return text;
    counts.set(text, count);
  }

  return null;
}
