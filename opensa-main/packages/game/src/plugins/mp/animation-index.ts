import { ANIMATION_INDEX_NAMES } from './animation-index-data';

/** An animation named by SA-MP's animation index: lower-case library stem and clip name. */
export interface IndexedAnimation {
  library: string;
  name: string;
}

/** How many ids the table defines (ids 1..this). */
export function animationIndexSize(): number {
  return ANIMATION_INDEX_NAMES.length;
}

/**
 * The SA-MP animation index (foot sync `AnimationID`, `GetPlayerAnimationIndex`): `id` is the 1-based record
 * number of the client's table, 0 means "no animation". Anything that is not an integer inside the table
 * (NaN, negative, fractional, past the last record, a non-number) is null. Lower-cased to match the policy
 * stems and the store keys. Pure; the table is name strings only (`animation-index-data.ts`, generated).
 */
export function animationOfId(id: unknown): IndexedAnimation | null {
  if (typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > ANIMATION_INDEX_NAMES.length) {
    return null;
  }
  const record = ANIMATION_INDEX_NAMES[id - 1];
  const colon = record.indexOf(':');
  if (colon <= 0 || colon === record.length - 1) {
    return null;
  }

  return { library: record.slice(0, colon).toLowerCase(), name: record.slice(colon + 1).toLowerCase() };
}

/**
 * The inverse of {@link animationOfId}: the 1-based wire id (foot sync `AnimationID`) of the FIRST table
 * record whose keys — the lower-cased library/clip pair {@link animationOfId} itself returns; the raw
 * table names are upper-case (PED:FIGHTA_1 = 1136) — equal the given pair. First match wins; null when
 * absent, so callers can omit the wire field rather than invent an id. Pure.
 */
export function idOfClip(library: string, clip: string): null | number {
  for (let id = 1; id <= ANIMATION_INDEX_NAMES.length; id += 1) {
    const animation = animationOfId(id);
    if (animation !== null && animation.library === library && animation.name === clip) {
      return id;
    }
  }

  return null;
}
