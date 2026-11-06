/**
 * SA-MP kill feed (RPC 55 SendDeathMessage — the "death window" at the right
 * of the screen). The session resolves `KillerID`/`PlayerID` to names and
 * colours (`KillerID` 0xFFFF = no killer: suicide / world death) and pushes a
 * line here; the HUD panel redraws from {@link KillFeedStore.visible}.
 *
 * Vanilla keeps the five most recent lines, newest at the bottom; this store
 * additionally ages a line out after {@link KILL_FEED_LINE_MS} so an idle
 * server does not pin a stale feed. Pure state: zero React, zero timers —
 * expiry is lazy against the injected clock.
 */

/** How many lines the feed shows (vanilla SA-MP: 5). */
export const KILL_FEED_MAX_LINES = 5;
/** A line's lifetime in ms before it ages out. */
export const KILL_FEED_LINE_MS = 10_000;

/** RPC 55 `reason` values beyond the weapon ids (SA-MP special death reasons). */
export const DEATH_REASON = {
  COLLISION: 54,
  DROWNED: 53,
  EXPLOSION: 51,
  HELICOPTER_BLADES: 50,
  UNKNOWN: 255,
  VEHICLE: 49,
} as const;

/**
 * SA-MP weapon names by id (0-46) plus the special death reasons — the kill
 * feed shows the name where the vanilla client draws the weapon icon.
 */
const WEAPON_NAMES: Readonly<Record<number, string>> = {
  0: 'Fist',
  1: 'Brass Knuckles',
  2: 'Golf Club',
  3: 'Nightstick',
  4: 'Knife',
  5: 'Baseball Bat',
  6: 'Shovel',
  7: 'Pool Cue',
  8: 'Katana',
  9: 'Chainsaw',
  10: 'Purple Dildo',
  11: 'Dildo',
  12: 'Vibrator',
  13: 'Silver Vibrator',
  14: 'Flowers',
  15: 'Cane',
  16: 'Grenade',
  17: 'Tear Gas',
  18: 'Molotov Cocktail',
  19: 'Vehicle Missile',
  20: 'Hydra Flare',
  21: 'Jetpack',
  22: 'Colt 45',
  23: 'Silenced 9mm',
  24: 'Desert Eagle',
  25: 'Shotgun',
  26: 'Sawnoff Shotgun',
  27: 'Combat Shotgun',
  28: 'Micro SMG',
  29: 'MP5',
  30: 'AK-47',
  31: 'M4',
  32: 'Tec-9',
  33: 'Country Rifle',
  34: 'Sniper Rifle',
  35: 'RPG',
  36: 'HS Rocket',
  37: 'Flamethrower',
  38: 'Minigun',
  39: 'Satchel Charge',
  40: 'Detonator',
  41: 'Spraycan',
  42: 'Fire Extinguisher',
  43: 'Camera',
  44: 'Night Vision Goggles',
  45: 'Thermal Goggles',
  46: 'Parachute',
  [DEATH_REASON.COLLISION]: 'Collision',
  [DEATH_REASON.DROWNED]: 'Drowned',
  [DEATH_REASON.EXPLOSION]: 'Explosion',
  [DEATH_REASON.HELICOPTER_BLADES]: 'Helicopter Blades',
  [DEATH_REASON.UNKNOWN]: 'Suicide',
  [DEATH_REASON.VEHICLE]: 'Vehicle',
};

/** One feed line — everything the panel renders, precomputed. */
export type KillFeedLine = KillFeedPush & {
  /** Wall-clock ms (store clock) at which the line ages out. */
  expiresAt: number;
  /** Monotonic per store (stable React key). */
  id: number;
  shownAt: number;
  /** {@link weaponNameOf}(reason). */
  weapon: string;
};

/** A resolved participant: the display name and its CSS colour (`#rrggbb`). */
export interface KillFeedParticipant {
  color: string;
  name: string;
}

/** What the session pushes per RPC 55 (ids already resolved to names/colours). */
export interface KillFeedPush {
  /** null = no killer (suicide / world death). */
  killer: KillFeedParticipant | null;
  /** The RPC `reason` (weapon id or special death reason). */
  reason: number;
  victim: KillFeedParticipant;
}

/** Everything the store needs from the host app. */
export interface KillFeedStoreDeps {
  /** Wall clock in ms; defaults to `performance.now`. Tests inject a manual clock. */
  now?: (() => number) | null;
}

/** Pure kill-feed state: the last {@link KILL_FEED_MAX_LINES} lines, oldest first. */
export class KillFeedStore {
  private lines: KillFeedLine[] = [];
  private nextId = 1;
  private readonly now: () => number;

  constructor(deps: KillFeedStoreDeps = {}) {
    this.now = deps.now ?? ((): number => performance.now());
  }

  /** Disconnect teardown: drop every line. */
  clear(): void {
    this.lines = [];
  }

  /** Ms from `nowMs` until the oldest live line ages out (the HUD's next redraw timer); null when empty. */
  msUntilNextExpiry(nowMs: number = this.now()): null | number {
    const live = this.visible(nowMs);

    return live.length === 0 ? null : live[0].expiresAt - nowMs;
  }

  /** RPC 55 relayed (resolved): appends the line, dropping the oldest past the cap. */
  push(entry: KillFeedPush, nowMs: number = this.now()): KillFeedLine {
    const line: KillFeedLine = {
      ...entry,
      expiresAt: nowMs + KILL_FEED_LINE_MS,
      id: this.nextId++,
      shownAt: nowMs,
      weapon: weaponNameOf(entry.reason),
    };
    this.lines = [...this.lines.filter((old) => old.expiresAt > nowMs), line].slice(-KILL_FEED_MAX_LINES);

    return line;
  }

  /** The live lines, oldest first (newest at the bottom, like vanilla); aged-out lines are dropped lazily. */
  visible(nowMs: number = this.now()): KillFeedLine[] {
    this.lines = this.lines.filter((line) => line.expiresAt > nowMs);

    return [...this.lines];
  }
}

/** The display name of an RPC 55 `reason`; unknown ids read as `Unknown`. */
export function weaponNameOf(reason: number): string {
  return WEAPON_NAMES[reason] ?? 'Unknown';
}
