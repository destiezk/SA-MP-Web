/**
 * `data/melee.dat` parsing — the authored melee combo data (evidence:
 * `samp-web/docs/NATIVE_EVIDENCE.md#melee-evidence-2026-10-23` PROVEN 3; the file is
 * byte-identical between `GTA San Andreas/data` and
 * `opensa-main/game-src/original/data` and ships as manifest entry
 * `data/melee.dat` of `original-extend-0.2.0`).
 *
 * Only the columns the first melee slice consumes are interpreted: per-move
 * `hit`/`chain` (native frame columns — convert with `meleeMarkerSeconds`), `radius`, `hitlevel` and
 * `damage`. The `hit`/`altHit` pair after the damage column is PARSED BUT
 * NEVER INTERPRETED (its group-local anim-id meaning is not established
 * in-tree); `RANGES` is the authored 1.6 reach. Nothing here invents values —
 * a malformed row is skipped, like `parseWeaponDat`.
 */

import { NON_FIREARM_WEAPONS } from './non-firearm-weapons';

/** One `START_COMBO … END_COMBO` block, verbatim apart from unstringified numbers. */
export interface MeleeCombo {
  /** `ANIMGROUP` token (e.g. `melee_1` — the association group, not the IFP bank). */
  readonly animGroup: string;
  /** `FLAGS` hex column (absent on `ABLOCK`-only rows … present on every live combo here). */
  readonly flags: null | number;
  /** The move rows keyed by their melee.dat label. */
  readonly moves: ReadonlyMap<MeleeMoveKey, MeleeMove>;
  /** `START_COMBO` token (e.g. `UNARMED_1`). */
  readonly name: string;
  /** `RANGES` column — the authored reach (1.6 for every live combo). */
  readonly ranges: null | number;
}

/** One melee.dat move row, verbatim apart from unstringified numbers. */
export interface MeleeMove {
  /** 7th column (`altHit`) — parsed but NOT interpreted (see the module note). */
  readonly altHit: null | number;
  /** 2nd column: the authored chain frame. Native task/command gating remains separate. */
  readonly chain: number;
  /** 5th column: the authored damage (absent on `ABLOCK`). */
  readonly damage: null | number;
  /** 8th column (`groundLoop`, `AGROUND` only). */
  readonly groundLoop: null | number;
  /** 1st column: the authored hit frame; native loader stores float32 frames × float32(1/30). */
  readonly hit: number;
  /** 6th column (`hit` anim id) — parsed but NOT interpreted (see the module note). */
  readonly hitAnim: null | number;
  /** 4th column: `H`/`L`/`G`/`B`/`N` or a pair like `HL` (verbatim token). */
  readonly hitLevel: null | string;
  /** 3rd column: the contact radius (absent on `ABLOCK`). */
  readonly radius: null | number;
}

/** The six melee.dat move-row keys (the file's own `ATTACK1..ABLOCK` labels). */
export type MeleeMoveKey = 'ABLOCK' | 'AGROUND' | 'AMOVING' | 'ATTACK1' | 'ATTACK2' | 'ATTACK3';

const MOVE_KEYS: readonly MeleeMoveKey[] = ['ATTACK1', 'ATTACK2', 'ATTACK3', 'AGROUND', 'AMOVING', 'ABLOCK'];

/** The armed state {@link meleeArmOf} resolves (also the fists' id-0 arm). */
export interface MeleeArmData {
  /** melee.dat combo name driving the swing. */
  readonly combo: string;
  /** SA-MP weapon id carried by RPC 115 (0 = fists, 4 = KNIFE). */
  readonly weaponId: number;
}

/**
 * Which melee.dat combo a SA-MP weapon id swings, and its SA-MP weapon id for
 * the RPC 115 Give report. Proven mapping (evidence README 1.2/PROVEN 3-4 for
 * ids 0/1/4; the 2026-10-31 club/katana extension): weapon.dat MELEE rows carry
 * the association group — GOLFCLUB/NIGHTSTICK/BASEBALLBAT/SHOVEL/POOLCUE all
 * read `BBALLBAT`, KATANA reads `SWORD` — and melee.dat has a combo of the same
 * name for each (`START_COMBO BBALLBAT` / `START_COMBO SWORD`, both with full
 * ATTACK1..3 rows). gta-reversed `AnimAssocDefinitions.cpp` confirms the pair
 * (`bbbat_1`/`gclub_1` → `aBbbat_1Animations`, `sword_1` → `aSword_1Animations`).
 */
export function meleeArmOf(weaponId: number): MeleeArmData | null {
  switch (weaponId) {
    case 0: // fists
      return FIST_ARM;
    case 1: // BRASSKNUCKLE (slot 0; the same UNARMED base combo, its own SA-MP id on the wire)
      return { combo: 'UNARMED_1', weaponId: 1 };
    case 2: // GOLFCLUB
    case 3: // NIGHTSTICK
    case 5: // BASEBALLBAT
    case 6: // SHOVEL
    case 7: // POOLCUE
      return { combo: 'BBALLBAT', weaponId };
    case 4: // KNIFE
      return KNIFE_ARM;
    case 8: // KATANA
      return { combo: 'SWORD', weaponId: 8 };
    default:
      return null;
  }
}

/**
 * {@link meleeArmOf} by inventory token: `null`/'' is the empty hand (fists,
 * the id-0 arm). Non-firearm ids come from the inventory table; unknown or
 * out-of-slice names resolve to null (no swing).
 */
export function meleeArmOfName(weaponName: null | string): MeleeArmData | null {
  if (weaponName === null || weaponName === '') {
    return FIST_ARM;
  }
  const id = NON_FIREARM_WEAPONS.find((weapon) => weapon.name === weaponName)?.id;

  return id === undefined ? null : meleeArmOf(id);
}

/** The combo index by name for a melee.dat text (empty when the text has none). */
export function meleeCombos(text: string): ReadonlyMap<string, MeleeCombo> {
  return new Map(parseMeleeDat(text).map((combo) => [combo.name, combo]));
}

/**
 * Parse every `START_COMBO` block. `START_LEVELS`/`END_COMBO` headers and
 * `#` comments are skipped; malformed rows are skipped, not thrown.
 */
export function parseMeleeDat(text: string): readonly MeleeCombo[] {
  const combos: MeleeCombo[] = [];
  let current: null | {
    animGroup: string;
    flags: null | number;
    moves: Map<MeleeMoveKey, MeleeMove>;
    name: string;
    ranges: null | number;
  } = null;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) {
      continue;
    }
    const tokens = line.split(/\s+/);
    const key = tokens[0] ?? '';
    if (current === null) {
      if (key !== 'START_COMBO' || tokens.length < 2) {
        continue;
      }
      current = { animGroup: '', flags: null, moves: new Map(), name: tokens[1], ranges: null };
      continue;
    }
    if (key === 'END_COMBO') {
      combos.push({
        animGroup: current.animGroup,
        flags: current.flags,
        moves: current.moves,
        name: current.name,
        ranges: current.ranges,
      });
      current = null;

      continue;
    }
    switch (key) {
      case 'ANIMGROUP':
        current.animGroup = tokens[1] ?? '';
        break;
      case 'FLAGS':
        current.flags = numberOrNull(tokens[1]);
        break;
      case 'RANGES':
        current.ranges = numberOrNull(tokens[1]);
        break;
      default:
        if ((MOVE_KEYS as readonly string[]).includes(key)) {
          const move = parseMove(tokens);
          if (move !== null) {
            current.moves.set(key as MeleeMoveKey, move);
          }
        }
        break;
    }
  }

  return combos;
}

const FIST_ARM: MeleeArmData = { combo: 'UNARMED_1', weaponId: 0 };
const KNIFE_ARM: MeleeArmData = { combo: 'KNIFE', weaponId: 4 };

/**
 * The swing clips of a combo's attack moves via the association group's
 * group-local clip list (evidence README PROVEN 5 + `AnimAssocAnimations.h`
 * `aMelee_1Animations`/`aKnife_1Animations` order; the 2026-10-31 extension
 * adds `aBbbat_1Animations` = [Bat_1, Bat_2, Bat_3, …] and `aSword_1Animations`
 * = [sword_1, sword_2, sword_3, …] — the banks ship in anim.img next to
 * knife.ifp, byte-verified): ATTACK1..3 are the list's first three entries,
 * lowercased as the engine's clip keys are. `ped`-bank clips are plain ped.ifp
 * keys (the always-on route); any other bank uses the `"<lib>:<name>"` key of
 * the flag-gated animation-library route. Null when the group is outside this
 * slice's evidence.
 */
export function attackClipsOf(combo: MeleeCombo): null | { bank: string; clips: readonly [string, string, string] } {
  switch (combo.animGroup.toLowerCase()) {
    case 'knife_1':
      // The knife library is verifiably NOT in ped.ifp (byte scan); it loads
      // only through the default-off animation-library store, if ever.
      return { bank: 'knife', clips: ['knife:knife_1', 'knife:knife_2', 'knife:knife_3'] };
    case 'bbbat_1':
      // aBbbat_1Animations (gclub_1 shares the same list); baseball.ifp in anim.img.
      return { bank: 'baseball', clips: ['baseball:bat_1', 'baseball:bat_2', 'baseball:bat_3'] };
    case 'sword_1':
      // aSword_1Animations; sword.ifp in anim.img.
      return { bank: 'sword', clips: ['sword:sword_1', 'sword:sword_2', 'sword:sword_3'] };
    case 'melee_1':
      return { bank: 'ped', clips: ['fighta_1', 'fighta_2', 'fighta_3'] };
    default:
      return null;
  }
}

/** `Number` parses both decimal and `0x`-hex forms natively; anything else is null. */
function numberOrNull(token: null | string): null | number {
  if (token === null || token === undefined || token === '') {
    return null;
  }
  const value = Number(token);

  return Number.isFinite(value) ? value : null;
}

function parseMove(tokens: readonly string[]): MeleeMove | null {
  // hit chain [radius hitlevel damage hitAnim altHit groundLoop]; ABLOCK carries only hit chain.
  const hit = numberOrNull(tokens[1]);
  const chain = numberOrNull(tokens[2]);
  if (hit === null || chain === null) {
    return null;
  }

  return {
    altHit: numberOrNull(tokens[7]),
    chain,
    damage: numberOrNull(tokens[5]),
    groundLoop: numberOrNull(tokens[8]),
    hit,
    hitAnim: numberOrNull(tokens[6]),
    hitLevel: tokens[4] ?? null,
    radius: numberOrNull(tokens[3]),
  };
}
