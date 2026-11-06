/**
 * `data/weapon.dat` parsing (guns only). The file self-documents its columns (header comment) and the
 * original loader (`CWeaponInfo::LoadWeaponData`) reads them with
 * `%*s %s %s %f %f %d %d %d %s %d %d %f %f %f %d %d %f %f %d %d %d %d %d %d %d %x …`:
 * name, fire type, target/weapon range, model ids, slot, anim group, clip, damage, fire offset,
 * skill, required stat, accuracy, move speed, two anim loops (start/end/fire frames), breakout time,
 * hex flags, then projectile-only speed/radius/lifespan/spread. Skill rows repeat per weapon
 * (0 POOR, 1 STD, 2 PRO, 3 COP for pistol-class weapons). Fail-soft: a missing/garbage file falls
 * back to a hardcoded SA 1.0 STD-skill table (expressed as real `.dat` lines, so parser and table
 * can never drift apart).
 */

/** Weapons keyed by name, then by skill variant. */
export type WeaponIndex = ReadonlyMap<string, ReadonlyMap<WeaponSkill, WeaponInfo>>;

/** One INSTANT_HIT gun row, gameplay fields only. */
export interface WeaponInfo {
  /** AREA_EFFECT shot parameters from weapon.dat; absent when the row is incomplete/invalid. */
  readonly areaEffect?: Readonly<{ speed: number; radius: number; lifespanMs: number; spread: number }>;
  /** Accuracy scalar (column R, 0.5–2.0; higher = tighter shot cone). */
  readonly accuracy: number;
  /** Assoc-group token (`colt45`, `python`, `uzi` …) — the anim set the ped plays. */
  readonly animGroup: string;
  /** Rounds per clip (column K). */
  readonly clip: number;
  readonly crouchFireSeconds: number;
  readonly crouchLoopEndSeconds: number;
  readonly crouchLoopStartSeconds: number;
  /** Damage per hit (column L). */
  readonly damage: number;
  /** Frames→ms of the primary anim loop — the min time between shots (SA: `(loopEnd − loopStart) × 900 ms`). */
  readonly fireDelayMs: number;
  readonly fireSeconds: number;
  /** SA fire type token (`INSTANT_HIT`, `PROJECTILE`, `USE` …). */
  readonly fireType: string;
  /** Hex `flags` column (CANAIM/RELOAD/… bits; kept raw for later feature gating). */
  readonly flags: number;
  readonly loopEndSeconds: number;
  readonly loopStartSeconds: number;
  /** peds.ide model id (column E; −1 = none). */
  readonly modelId: number;
  /** Player move-speed scalar while holding it (column S). */
  readonly moveSpeed: number;
  /** weaponType token (`PISTOL`, `DESERT_EAGLE`, `MP5` …). */
  readonly name: string;
  /** Absolute gun range in world units (column D). */
  readonly range: number;
  /** Native base reload timer: flags or `%` aiming-offset sound times, as GetWeaponReloadTime.
   *  Actual reload animations can delay completion; fast-reload skills remain separate. */
  readonly reloadMs: number;
  readonly requiredStat: number;
  /** Skill variant of this row. */
  readonly skill: WeaponSkill;
  /** Weapon slot (column I; 2 = pistols, 4 = SMG …). */
  readonly slot: number;
  /** Range the auto-targeter considers (column C). */
  readonly targetRange: number;
}

/** Skill variant of a weapon row (weapon.dat column P; `cop` is the police pistol/slot-2 variant). */
export type WeaponSkill = 'cop' | 'poor' | 'pro' | 'std';

/** If the file is absent (or yields nothing), these SA 1.0 `STD` rows stand in. */
const FALLBACK_WEAPON_DAT = [
  '$ PISTOL\t\t\tINSTANT_HIT\t30.0 35.0\t346\t-1\t\t2\tcolt45\t\t17\t 25\t\t0.25  0.05  0.09\t1  40\t1.0  1.0 \t 6 15  6     6 15  6  99\t3033',
  '$ DESERT_EAGLE\t\tINSTANT_HIT\t30.0 35.0\t348\t-1\t\t2\tpython\t\t7\t 140\t0.41  0.03  0.12    1  200\t1.0\t1.2 \t 6 30  7     6 28  7  40\t7011',
  '$ MP5\t\t\t\tINSTANT_HIT\t40.0 45.0\t353\t-1\t\t4\tuzi\t\t30\t 25\t\t0.51 -0.01  0.20    1  250\t1.0\t1.3 \t 6 9  7\t 6 9  6  30\t7011',
];

/** Anim-loop frames are 30 fps (the loader divides by 30). */
const ANIM_FPS = 30;
/** MS per second of anim loop — the game's next-shot delay is `(loopEnd − loopStart) × 900 ms`. */
const FIRE_DELAY_MS_PER_SECOND = 900;

/**
 * Min ms between shots from the primary anim loop, mirroring the original two steps: the loader
 * snaps the loop to 1/50 s grid (`end = start + floor(0.1 + (end − start)·50)/50 − 0.006`) and
 * `CWeapon::Fire` truncates `(loopEnd − loopStart) × 900` to unsigned integer milliseconds.
 */
export function fireDelayFromAnimLoop(loopStart: number, loopEnd: number): number {
  const start = loopStart / ANIM_FPS;
  const snapped = Math.floor(0.1 + ((loopEnd - loopStart) / ANIM_FPS) * 50) / 50;
  const end = start + snapped - 0.006;

  return Math.max(0, Math.trunc((end - start) * FIRE_DELAY_MS_PER_SECOND));
}

/** Index parsed rows for lookup: {@link lookupWeapon} defaults to the `STD` skill variant. */
export function indexWeaponInfos(infos: readonly WeaponInfo[]): WeaponIndex {
  const index = new Map<string, Map<WeaponSkill, WeaponInfo>>();
  for (const info of infos) {
    let bySkill = index.get(info.name);
    if (bySkill === undefined) {
      bySkill = new Map();
      index.set(info.name, bySkill);
    }
    bySkill.set(info.skill, info);
  }

  return index;
}

/**
 * The weapons entry point used by the app: parse the file's text, or fall back to the hardcoded
 * SA 1.0 table when the file is absent/unreadable (fail soft — the demo must still shoot).
 */
export function loadWeaponIndex(text: null | string): WeaponIndex {
  const infos = text !== null ? parseWeaponDat(text) : [];

  return indexWeaponInfos(infos.length > 0 ? infos : parseWeaponDat(FALLBACK_WEAPON_DAT.join('\n')));
}

/** Look a weapon up by name (+ skill, `std` default); null when the file has no such row. */
export function lookupWeapon(index: WeaponIndex, name: string, skill: WeaponSkill = 'std'): null | WeaponInfo {
  return index.get(name)?.get(skill) ?? null;
}

/**
 * Parse the gun (`$`) rows of a `weapon.dat` text. Melee rows (the `«` marker), comments (`#`), the
 * aiming-offset (`%`) section provides base reload timers; everything after `ENDWEAPONDATA` is ignored. Malformed gun rows
 * are skipped, not thrown — the file also feeds melee data we do not model yet.
 */
export function parseWeaponDat(text: string): WeaponInfo[] {
  const infos: WeaponInfo[] = [];
  const reloadOffsets = new Map<string, readonly number[]>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) {
      continue;
    }
    if (line.startsWith('ENDWEAPONDATA')) {
      break;
    }
    if (line.startsWith('%')) {
      const tokens = line.split(/\s+/).slice(1);
      const offsets = tokens.slice(5, 9).map(Number);
      if (tokens.length >= 9 && offsets.every((value) => Number.isInteger(value) && value >= 0 && value <= 65535)) {
        reloadOffsets.set(tokens[0], offsets);
      }
      continue;
    }
    if (!line.startsWith('$')) {
      continue; // melee (marker char) / anything else
    }
    const info = parseGunLine(line.split(/\s+/).slice(1)); // drop the `$`
    if (info !== null) {
      infos.push(info);
    }
  }

  return infos.map((info) => ({
    ...info,
    reloadMs: reloadTimeMs(info.flags, reloadOffsets.get(info.animGroup)),
  }));
}

/** Tokens of one gun row (without the leading `$`); null when the row is too short/garbled. */
function parseGunLine(tokens: readonly string[]): null | WeaponInfo {
  // 25 mandatory fields (name → hex flags, indices 0–24) — the sscanf requires >= 25 including `$`.
  if (tokens.length < 25) {
    return null;
  }
  const name = tokens[0];
  const intAt = (i: number): number => {
    const value = Number.parseInt(tokens[i] ?? '', 10);

    return Number.isFinite(value) ? value : 0;
  };
  const floatAt = (i: number): number => {
    const value = Number.parseFloat(tokens[i] ?? '');

    return Number.isFinite(value) ? value : 0;
  };
  const flags = Number.parseInt(tokens[24] ?? '0', 16);
  const loopStart = intAt(17);
  const loopEnd = intAt(18);
  const area = tokens[1] === 'AREA_EFFECT' ? parseAreaEffect(tokens.slice(25, 29)) : undefined;

  return {
    ...(area === undefined ? {} : { areaEffect: area }),
    accuracy: floatAt(15),
    animGroup: tokens[7] ?? 'null',
    clip: Math.max(0, intAt(8)),
    crouchFireSeconds: intAt(22) / ANIM_FPS,
    crouchLoopEndSeconds:
      intAt(20) / ANIM_FPS + Math.floor(0.1 + ((intAt(21) - intAt(20)) / ANIM_FPS) * 50) / 50 - 0.006,
    crouchLoopStartSeconds: intAt(20) / ANIM_FPS,
    damage: Math.max(0, intAt(9)),
    fireDelayMs: fireDelayFromAnimLoop(loopStart, loopEnd),
    fireSeconds: intAt(19) / ANIM_FPS,
    fireType: tokens[1] ?? '',
    flags: Number.isFinite(flags) ? flags : 0,
    loopEndSeconds: loopStart / ANIM_FPS + Math.floor(0.1 + ((loopEnd - loopStart) / ANIM_FPS) * 50) / 50 - 0.006,
    loopStartSeconds: loopStart / ANIM_FPS,
    modelId: intAt(4),
    moveSpeed: floatAt(16),
    name,
    range: floatAt(3),
    reloadMs: reloadTimeMs(Number.isFinite(flags) ? flags : 0),
    requiredStat: Math.max(0, intAt(14)),
    skill: skillOf(intAt(13)),
    slot: intAt(6),
    targetRange: floatAt(2),
  };
}

/** Preserve the four optional shot columns only when all are usable; no invented defaults. */
function parseAreaEffect(tokens: readonly string[]): WeaponInfo['areaEffect'] {
  if (tokens.length !== 4 || tokens.some((token) => token.trim() === '')) return undefined;
  const [speed, radius, lifespanMs, spread] = tokens.map(Number);
  if (![speed, radius, lifespanMs, spread].every((value) => Number.isFinite(value) && value >= 0)) return undefined;

  return { speed, radius, lifespanMs, spread };
}

/** CWeaponInfo::GetWeaponReloadTime, 0x743D70 (also checked in the supplied 1.0 US executable). */
function reloadTimeMs(flags: number, offsets: readonly number[] = [0, 0, 0, 0]): number {
  if ((flags & 0x1000) !== 0) {
    return (flags & 0x0800) !== 0 ? 2000 : 1000;
  }
  if ((flags & 0x8000) !== 0) {
    return 1000;
  }
  for (const index of [0, 2, 1, 3]) {
    const duration = offsets[index] + 100;
    if (duration > 400) {
      return duration;
    }
  }

  return 400;
}

/** Column P → skill variant (anything unexpected reads as the STD row). */
function skillOf(value: number): WeaponSkill {
  if (value === 0) {
    return 'poor';
  }
  if (value === 2) {
    return 'pro';
  }
  if (value === 3) {
    return 'cop';
  }

  return 'std';
}
