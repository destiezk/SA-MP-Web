/**
 * Content policy for non-PED animation libraries (`ApplyAnimation(lib, name)` with `lib != PED`).
 *
 * Data plus one pure lookup. Every library stays in the asset manifest; this policy only decides
 * whether the client may *load and play* a library named by a server. The library string comes off
 * the wire as free text, so the charset check runs before anything else and nothing outside the
 * lists below may ever reach an asset name.
 *
 * Evaluation order: charset -> PED -> denied -> allowed -> not-allowlisted. `denied` wins over any
 * other list. Design: animation-library-design-2026-10-23 (historical report, removed) section 4.
 */

/** Libraries enabled by default: ordinary freeroam / DM / RP, ped-skeleton clips, non-adult. */
const STARTER = [
  'dancing',
  'gfunk',
  'runningman',
  'wop',
  'rapping',
  'kissing',
  'ghands',
  'gangs',
  'carry',
  'smoking',
  'food',
  'vending',
  'bar',
  'casino',
  'cop_ambient',
  'police',
  'medic',
  'riot',
  'on_lookers',
  'shop',
  'rob_bank',
  'int_shop',
  'int_house',
  'int_office',
  'dealer',
  'otb',
  'crack',
  'graveyard',
  'graffiti',
  'park',
  'benchpress',
  'freeweights',
  'gymnasium',
  'beach',
  'sunbathe',
  'playidles',
] as const;

/** Classified but not enabled by default; a tier is only honoured when the caller enables it. */
const OPT_IN = {
  fighting: ['fight_b', 'fight_c', 'fight_d', 'fight_e', 'box', 'muscular', 'fat'],
  mission: [
    'finale',
    'finale2',
    'md_chase',
    'md_end',
    'heist9',
    'jst_buisness',
    'wuzi',
    'buddy',
    'bd_fire',
    'sweet',
    'ryder',
    'crib',
    'pool',
    'misc',
    'swat',
    'scratching',
    'tattoos',
    'haircuts',
    'clothes',
    'airport',
    'attractors',
    'poor',
    'ghetto_db',
    'dam_jump',
    'bf_injection',
    'bsktball',
    'flowers',
    'swim',
  ],
  vehicles: [
    'car',
    'car_chat',
    'lowrider',
    'bus',
    'coach',
    'van',
    'truck',
    'dodge',
    'kart',
    'bikes',
    'bikev',
    'bikeh',
    'biked',
    'bike_dbz',
    'bikeleap',
    'bmx',
    'mtb',
    'quad',
    'quad_dbz',
    'skate',
    'drivebys',
    'player_dvbys',
    'cop_dvbyz',
    'bomber',
    'choppa',
    'nevada',
    'rustler',
    'shamal',
    'tank',
    'train',
    'vortex',
    'wayfarer',
    'dozer',
    'parachute',
  ],
  weapons: [
    'colt45',
    'silenced',
    'uzi',
    'tec',
    'rifle',
    'shotgun',
    'sniper',
    'rocket',
    'grenade',
    'python',
    'knife',
    'sword',
    'baseball',
    'chainsaw',
    'spraycan',
    'camera',
    'goggles',
    'weapons',
    'flame',
  ],
} as const;

/** Adult / crude libraries. `paulnmac` is denied whole because it mixes crude and ordinary clips. */
const DENIED = ['sex', 'blowjobz', 'dildo', 'lapdan1', 'lapdan2', 'lapdan3', 'strip', 'snm', 'paulnmac'] as const;

export const ANIMATION_LIBRARY_POLICY = {
  denied: DENIED,
  /** Reserved for clip-level filtering of mixed libraries (`lib` -> clip names). Unused. */
  deniedClips: {} as Readonly<Record<string, readonly string[]>>,
  optIn: OPT_IN,
  starter: STARTER,
} as const;

export type AnimationLibraryTier = keyof typeof OPT_IN;

/** Library names are file stems: ASCII letters, digits and underscore only (all 133 stems match). */
export const ANIMATION_LIBRARY_NAME_PATTERN = /^\w{1,24}$/;

/** `invalid` = failed the charset/length/type check; `ped` = the PED bank, which is never a library. */
export type AnimationLibraryVerdict =
  | { readonly kind: 'allowed'; readonly stem: string; readonly tier: 'starter' | AnimationLibraryTier }
  | { readonly kind: 'denied'; readonly stem: string }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'not-allowlisted'; readonly stem: string }
  | { readonly kind: 'ped' };

const DENIED_SET: ReadonlySet<string> = new Set(DENIED);
const STARTER_SET: ReadonlySet<string> = new Set(STARTER);
const TIER_NAMES = Object.keys(OPT_IN) as readonly AnimationLibraryTier[];
const OPT_IN_SETS: Readonly<Record<AnimationLibraryTier, ReadonlySet<string>>> = {
  fighting: new Set(OPT_IN.fighting),
  mission: new Set(OPT_IN.mission),
  vehicles: new Set(OPT_IN.vehicles),
  weapons: new Set(OPT_IN.weapons),
};

/**
 * Classify a library name received from a server. Pure; never throws; the input is not trusted.
 * `enabledTiers` turns opt-in tiers on; the default is the starter list only.
 */
export function classifyAnimationLibrary(
  lib: unknown,
  enabledTiers: readonly AnimationLibraryTier[] = [],
): AnimationLibraryVerdict {
  if (typeof lib !== 'string' || !ANIMATION_LIBRARY_NAME_PATTERN.test(lib)) {
    return { kind: 'invalid' };
  }

  const stem = lib.toLowerCase();
  if (stem === 'ped') {
    return { kind: 'ped' };
  }

  if (DENIED_SET.has(stem)) {
    return { kind: 'denied', stem };
  }

  if (STARTER_SET.has(stem)) {
    return { kind: 'allowed', stem, tier: 'starter' };
  }

  for (const tier of TIER_NAMES) {
    if (enabledTiers.includes(tier) && OPT_IN_SETS[tier].has(stem)) {
      return { kind: 'allowed', stem, tier };
    }
  }

  return { kind: 'not-allowlisted', stem };
}
