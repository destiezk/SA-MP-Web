/**
 * The sound-id catalog (plan: audio foundation, track O1): named SA bank ids (indices into
 * `AUDIO/CONFIG/BankLkup.dat`, == the decomp's `eSoundBank`) plus curated sound indices for the hooks
 * round 2 wires — weapon fire, footsteps, pain, vehicle engines.
 *
 * Sources (gta-reversed):
 *  - `Audio/Enums/eSoundBank.h` — bank id ↔ name (FEET 0–6, GENRL 7–143, PAIN_A 144–146).
 *  - `Audio/Enums/SoundIDs.h` — sound indices inside the GENRL banks we use (`SND_GENRL_WEAPONS_*`, …).
 *  - `Audio/Entities/AEWeaponAudioEntity.cpp` (`WeaponFire`, `WeaponReload`) — which weapon plays
 *    which weapon-bank sound (dry-fire/lows/shot-L/shot-R/tail) at which volume/frequency offsets.
 *  - `Audio/Entities/AEPedAudioEntity.cpp` (`HandleFootstepEvent`) — footstep sound ranges per surface.
 *
 * Bank ids are exact (they index the shipped BankLkup.dat). Sound indices inside WEAPONS are exact
 * (they mirror the enum). Anything marked PROVISIONAL needs an in-game tuning pass (round 2): pain
 * goes through the ped-speech context tables (`AEPedSpeechAudioEntity` + `PedSpeechAudioEntityLUTs.inc.h`)
 * which are not ported yet, and per-model engine banks need the vehicle-audio property tables.
 */
import type { SfxSoundRef } from './audio.system';

/** Bank ids for the three paks we ship (FEET, GENRL, PAIN_A) — indices into BankLkup.dat. */
export const SFX_BANK = {
  FEET_GENERIC: 0,
  FEET_GRASS: 1,
  FEET_GRAVEL: 2,
  FEET_METAL: 3,
  FEET_SAND: 4,
  FEET_TILE: 5,
  FEET_WOOD: 6,

  // GENRL highlights (7–143); vehicle engine banks are the *_D (dummy/traffic) / *_P (player) pairs.
  GENRL_BULLET_HITS: 27,
  GENRL_COLLISIONS: 39,
  GENRL_DOORS: 51,
  GENRL_EXPLOSIONS: 52,
  GENRL_FRONTEND_GAME: 59,
  GENRL_FRONTEND_MENU: 60,
  GENRL_HORN: 74,
  GENRL_RAIN: 105,
  GENRL_SWIMMING: 128,
  GENRL_VEHICLE_GEN: 138,
  GENRL_WEAPONS: 143,

  PAIN_A_CARL: 144,
  PAIN_A_FEMALE: 145,
  PAIN_A_MALE: 146,
} as const;

/** Sound indices inside the GENRL WEAPONS bank (143) — `SND_GENRL_WEAPONS_*`. */
export const WEAPONS_SFX = {
  BODY_PUNCH1: 36,
  DETONATOR_BEEP: 49,
  DRYFIRE_9MM: 29,
  DRYFIRE_AK: 33,
  DRYFIRE_EAGLE: 52,
  DRYFIRE_SHOTGUN: 73,
  DRYFIRE_SILENCED: 76,
  LOWS_9MM: 30,
  LOWS_EAGLE: 53,
  LOWS_SHOTGUN: 74,
  LOWS_SILENCED: 77,
  MINIGUN_EMPTY: 14,
  MINIGUN_LOWS: 16,
  MINIGUN_SHOT_L: 11,
  MINIGUN_SHOT_R: 12,
  RELOAD_AK_A: 31,
  RELOAD_AK_B: 32,
  RELOAD_EAGLE_B: 51,
  RELOAD_HANDGUN_A: 55,
  RELOAD_HANDGUN_B: 66,
  RELOAD_SAWNOFF_A: 69,
  RELOAD_SAWNOFF_B: 70,
  RELOAD_SHOTGUN_A: 71,
  RELOAD_SHOTGUN_B: 72,
  RELOAD_UZI_A: 84,
  RELOAD_UZI_B: 85,
  ROCKET_LAUNCH: 68,
  SHOT_9MM_L: 0,
  SHOT_9MM_R: 1,
  SHOT_AK_L: 3,
  SHOT_AK_R: 4,
  SHOT_EAGLE_L: 6,
  SHOT_EAGLE_R: 7,
  SHOT_MP5_L: 17,
  SHOT_MP5_R: 18,
  SHOT_SHOTGUN_L: 21,
  SHOT_SHOTGUN_R: 22,
  SHOT_SILENCED_L: 24,
  SHOT_SILENCED_R: 25,
  SHOT_SNIPER_L: 26,
  SHOT_SNIPER_R: 27,
  SWIPE_METAL: 88,
  TAIL_9MM: 2,
  TAIL_AK_L: 5,
  TAIL_EAGLE_L: 8,
  TAIL_SHOTGUN_R: 23,
  TRIGGER: 83,
} as const;

/**
 * One weapon's fire set — the up-to-five sounds `PlayGunSounds` layers per shot (L/R are alternated,
 * `tail` trails, `lows` plays within ~10 m, `dryFire` on an empty magazine) + the original volume
 * offset (dB) and frequency scale. From `CAEWeaponAudioEntity::WeaponFire`.
 */
export interface WeaponFireSounds {
  readonly dryFire: null | number;
  /** Multiplier on the playback rate (the original's per-weapon pitch). */
  readonly frequencyScale: number;
  readonly lows: null | number;
  readonly shotL: number;
  readonly shotR: number;
  readonly tail: null | number;
  /** dB added to the default event volume (negative = quieter). */
  readonly volumeOffsetDb: number;
}

const GENRL_WEAPON_BANK = SFX_BANK.GENRL_WEAPONS;

const weapon = (
  shotL: number,
  shotR: null | number,
  tail: null | number,
  dryFire: null | number,
  lows: null | number,
  volumeOffsetDb = 0,
  frequencyScale = 1,
): WeaponFireSounds => ({ dryFire, frequencyScale, lows, shotL, shotR: shotR ?? shotL, tail, volumeOffsetDb });

/**
 * Weapon id → fire sounds. Keys are SA weapon ids (22 Colt 45 … 45 Infrared), values mirror the
 * `WEAPON_*` cases of `CAEWeaponAudioEntity::WeaponFire`. Melee/throwable ids fire no gunshot.
 */
export const WEAPON_FIRE_SOUNDS: Readonly<Record<number, WeaponFireSounds>> = {
  22: weapon(
    WEAPONS_SFX.SHOT_EAGLE_L,
    WEAPONS_SFX.SHOT_EAGLE_R,
    WEAPONS_SFX.TAIL_EAGLE_L,
    WEAPONS_SFX.DRYFIRE_EAGLE,
    WEAPONS_SFX.LOWS_EAGLE,
    0,
    1.41421,
  ), // Colt 45
  23: weapon(
    WEAPONS_SFX.SHOT_SILENCED_L,
    WEAPONS_SFX.SHOT_SILENCED_L,
    null,
    WEAPONS_SFX.DRYFIRE_SILENCED,
    WEAPONS_SFX.LOWS_SILENCED,
    -7,
  ), // Silenced 9mm
  24: weapon(
    WEAPONS_SFX.SHOT_EAGLE_L,
    WEAPONS_SFX.SHOT_EAGLE_R,
    WEAPONS_SFX.TAIL_EAGLE_L,
    WEAPONS_SFX.DRYFIRE_EAGLE,
    WEAPONS_SFX.LOWS_EAGLE,
    0,
    0.94387,
  ), // Desert Eagle
  25: weapon(
    WEAPONS_SFX.SHOT_SHOTGUN_L,
    WEAPONS_SFX.SHOT_SHOTGUN_R,
    WEAPONS_SFX.TAIL_SHOTGUN_R,
    WEAPONS_SFX.DRYFIRE_SHOTGUN,
    WEAPONS_SFX.LOWS_SHOTGUN,
  ), // Shotgun
  26: weapon(
    WEAPONS_SFX.SHOT_SHOTGUN_L,
    WEAPONS_SFX.SHOT_SHOTGUN_R,
    WEAPONS_SFX.TAIL_SHOTGUN_R,
    WEAPONS_SFX.DRYFIRE_SHOTGUN,
    WEAPONS_SFX.LOWS_SHOTGUN,
    0,
    0.7937,
  ), // Sawn-off
  27: weapon(
    WEAPONS_SFX.SHOT_SHOTGUN_L,
    WEAPONS_SFX.SHOT_SHOTGUN_R,
    WEAPONS_SFX.TAIL_SHOTGUN_R,
    WEAPONS_SFX.DRYFIRE_SHOTGUN,
    WEAPONS_SFX.LOWS_SHOTGUN,
  ), // Combat Shotgun (SPAS-12)
  28: weapon(
    WEAPONS_SFX.SHOT_9MM_L,
    WEAPONS_SFX.SHOT_9MM_R,
    WEAPONS_SFX.TAIL_9MM,
    WEAPONS_SFX.DRYFIRE_9MM,
    WEAPONS_SFX.LOWS_9MM,
  ), // Micro SMG (Uzi)
  29: weapon(
    WEAPONS_SFX.SHOT_MP5_L,
    WEAPONS_SFX.SHOT_MP5_R,
    WEAPONS_SFX.TAIL_9MM,
    WEAPONS_SFX.DRYFIRE_9MM,
    WEAPONS_SFX.LOWS_9MM,
  ), // MP5
  30: weapon(
    WEAPONS_SFX.SHOT_AK_L,
    WEAPONS_SFX.SHOT_AK_R,
    WEAPONS_SFX.TAIL_AK_L,
    WEAPONS_SFX.DRYFIRE_AK,
    WEAPONS_SFX.LOWS_EAGLE,
  ), // AK-47
  31: weapon(
    WEAPONS_SFX.SHOT_AK_L,
    WEAPONS_SFX.SHOT_AK_R,
    WEAPONS_SFX.TAIL_AK_L,
    WEAPONS_SFX.DRYFIRE_AK,
    WEAPONS_SFX.LOWS_EAGLE,
  ), // M4
  32: weapon(
    WEAPONS_SFX.SHOT_9MM_L,
    WEAPONS_SFX.SHOT_9MM_R,
    WEAPONS_SFX.TAIL_9MM,
    WEAPONS_SFX.DRYFIRE_9MM,
    WEAPONS_SFX.LOWS_9MM,
    0,
    1.25992,
  ), // Tec-9
  33: weapon(
    WEAPONS_SFX.SHOT_SNIPER_L,
    WEAPONS_SFX.SHOT_SNIPER_R,
    WEAPONS_SFX.TAIL_SHOTGUN_R,
    WEAPONS_SFX.DRYFIRE_EAGLE,
    WEAPONS_SFX.LOWS_EAGLE,
    0,
    0.89,
  ), // Country Rifle
  34: weapon(
    WEAPONS_SFX.SHOT_SNIPER_L,
    WEAPONS_SFX.SHOT_SNIPER_R,
    WEAPONS_SFX.TAIL_SHOTGUN_R,
    WEAPONS_SFX.DRYFIRE_EAGLE,
    WEAPONS_SFX.LOWS_EAGLE,
  ), // Sniper Rifle
  37: weapon(WEAPONS_SFX.SHOT_SNIPER_L, WEAPONS_SFX.SHOT_SNIPER_L, null, WEAPONS_SFX.TRIGGER, null, -14), // Flamethrower (trigger + hiss)
  38: weapon(
    WEAPONS_SFX.MINIGUN_SHOT_L,
    WEAPONS_SFX.MINIGUN_SHOT_R,
    null,
    WEAPONS_SFX.MINIGUN_EMPTY,
    WEAPONS_SFX.MINIGUN_LOWS,
  ), // Minigun
  40: weapon(WEAPONS_SFX.DETONATOR_BEEP, null, null, null, null, -14), // Detonator beep
};

/** The main gunshot of a weapon id, resolved to a ready-to-play ref (alternating L/R is the caller's job). */
export function weaponShotRef(weaponId: number, right = false): SfxSoundRef {
  const set = WEAPON_FIRE_SOUNDS[weaponId];
  const sound = right ? (set?.shotR ?? set?.shotL ?? 0) : (set?.shotL ?? 0);

  return { bank: GENRL_WEAPON_BANK, sound };
}

/** Footstep sounds — `HandleFootstepEvent` ranges (inclusive, random pick inside). */
export const FOOTSTEP_SOUNDS = {
  /** Generic (concrete) footsteps, bank FEET_GENERIC: non-player peds + player default. */
  generic: { bank: SFX_BANK.FEET_GENERIC, first: 1, last: 5 },
  grass: { bank: SFX_BANK.FEET_GRASS, first: 0, last: 4 },
  gravel: { bank: SFX_BANK.FEET_GRAVEL, first: 0, last: 4 },
  metal: { bank: SFX_BANK.FEET_METAL, first: 0, last: 4 },
  sand: { bank: SFX_BANK.FEET_SAND, first: 0, last: 3 },
  /** Skate left/right, same bank. */
  skate: { bank: SFX_BANK.FEET_GENERIC, first: 7, last: 8 },
  tile: { bank: SFX_BANK.FEET_TILE, first: 0, last: 4 },
  wood: { bank: SFX_BANK.FEET_WOOD, first: 0, last: 4 },
} as const;

/** A random footstep ref for a surface family (`Math.random` pick — matches the game's behaviour). */
export function footstepRef(surface: keyof typeof FOOTSTEP_SOUNDS = 'generic'): SfxSoundRef {
  const set = FOOTSTEP_SOUNDS[surface];
  const sound = set.first + Math.floor(Math.random() * (set.last - set.first + 1));

  return { bank: set.bank, sound };
}

/**
 * PROVISIONAL — pain banks. In SA, pain is ped SPEECH: `AEPedSpeechAudioEntity` picks a sound index
 * inside the PAIN_A voice bank from a context id via the big speech LUT
 * (`PedSpeechAudioEntityLUTs.inc.h`), which we have not ported. Until that pass, these are the bank
 * refs plus the first few context-independent sound slots as placeholders for hit reactions.
 */
export const PAIN_SOUNDS = {
  carl: { bank: SFX_BANK.PAIN_A_CARL, first: 0, last: 5 },
  female: { bank: SFX_BANK.PAIN_A_FEMALE, first: 0, last: 5 },
  male: { bank: SFX_BANK.PAIN_A_MALE, first: 0, last: 5 },
} as const;

/** A random pain ref for a voice (`PROVISIONAL` — see {@link PAIN_SOUNDS}). */
export function painRef(voice: keyof typeof PAIN_SOUNDS = 'male'): SfxSoundRef {
  const set = PAIN_SOUNDS[voice];
  const sound = set.first + Math.floor(Math.random() * (set.last - set.first + 1));

  return { bank: set.bank, sound };
}

/** Sound indices inside GENRL VEHICLE_GEN (138) — the generic vehicle bank. */
export const VEHICLE_GEN_SFX = {
  GENERIC_START: 0x25,
  REVERSE: 0x13,
  TURRET_LOOP: 0x1b,
} as const;

/**
 * PROVISIONAL — engine loop references. SA picks a per-MODEL bank pair (`*_D` for traffic dummies,
 * `*_P` for the player's vehicle) from the vehicle audio property tables (`AEVehicleAudioEntity` +
 * `vehicles.ide`'s audio flags), then plays the appropriate loop inside. Until that table is ported,
 * round 2 can use these curated pairs; a sane default is the `_P` bank of the vehicle's class.
 */
export const ENGINE_LOOP_BANKS = {
  coupe: { bank: 43, name: 'COUPE_P' },
  /** Motorbikes. */
  dirtbike: { bank: 48, name: 'DIRTBIKE_P' },
  /** Trucks/vans. */
  macktruck: { bank: 84, name: 'MACKTRUCK_P' },
  saloon: { bank: 117, name: 'SALOON_P' },
  /** Common sedans/sport models' player banks (GENRL). */
  sport: { bank: 123, name: 'SPORT_P' },
  sportsbike: { bank: 125, name: 'SPORTSBIKE_P' },
  van: { bank: 137, name: 'VAN_P' },
  vtwin: { bank: 140, name: 'VTWINBIKE_P' },
} as const;

/**
 * PROVISIONAL — inside an engine bank, SA's slots are `0 = accelerate loop, 1 = cruise/idle loop`
 * (see e.g. `SND_GENRL_ICEVAN_P_…`, `SND_GENRL_HARVESTER_P_HAR_*` in SoundIDs.h; the exact index
 * varies a little per bank and is finalized by the round-2 tuning pass).
 */
export const ENGINE_LOOP_SOUNDS = {
  accelerate: 0,
  idle: 1,
} as const;

/** A ready engine-loop ref (`PROVISIONAL` — see {@link ENGINE_LOOP_BANKS}). */
export function engineLoopRef(kind: keyof typeof ENGINE_LOOP_BANKS = 'sport'): SfxSoundRef {
  return { bank: ENGINE_LOOP_BANKS[kind].bank, sound: ENGINE_LOOP_SOUNDS.idle };
}
