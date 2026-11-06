import type { SfxSoundRef } from '../../audio/audio.system';

import { SFX_BANK } from '../../audio/sound-ids';

/**
 * SA-MP `PlayerPlaySound` (RPC 16) sound id -> the project's SFX bank reference.
 *
 * What the vanilla client does with the id (reference-samp-source `CAudio::PlaySound`, called by
 * `ScrPlaySoundTransfer`):
 *   0 -> stop the mission wav + outdoor ambience track; 1 -> flag only;
 *   2..999 -> `SetOutdoorAmbienceTrack(id)` (a STREAMED music track: `audio/streams`, not served);
 *   1000..1999 -> script command 0x018C `play_sound x y z id` -> `CAudioEngine::ReportMissionAudioEvent`
 *                 -> `CAEScriptAudioEntity::ProcessMissionAudioEvent` (exe 0x4ECCF0);
 *   >= 2000 -> `load_wav 1 id` + `set_wav_at_location` = the SCRIPT pak (not served).
 *
 * For 1000..1999 the id is an SA `eAudioEvents` value (gta-reversed `Enums/eAudioEvents.h`, 1052 AMMUNATION_BUY_WEAPON
 * ... 1189 PED_DEATH_CRUNCH). The gta-reversed switch carries placeholder case labels, so the mapping is read from the
 * user's exe instead: `samp-web/docs/NATIVE_EVIDENCE.md#explosions-sound-2026-10-30` is a binary-search walk of the
 * handler's compare tree for every id 1001..1189 (script in the same folder), giving per id the call and its constant
 * arguments. Three kinds of handler are playable with the shipped paks (FEET / GENRL / PAIN_A):
 *  - FRONTEND events (`CAudioEngine::ReportFrontendAudioEvent`, 0x506EA0): 1052/1054 -> 40 PURCHASE_WEAPON,
 *    1053/1055 -> 14 CAR_NO_CASH, 1056 -> 44 RACE_321, 1057 -> 45 RACE_GO, 1058/1137/1138/1139/1149 -> 43
 *    PART_MISSION_COMPLETE (speed 1 / 1.12 / 1 / 1.26 / 1), 1083/1084/1085 -> 1 SELECT / 2 BACK / 4 ERROR,
 *    1133 -> 46 BUY_CAR_MOD, 1134 -> 16 CAR_RESPRAY, 1150 -> 7 PICKUP_MONEY. `CAEFrontendAudioEntity::AddAudioEvent`
 *    (gta-reversed, marked untested there) names the bank slot + sample: PURCHASE_WEAPON = FRONTEND_GAME 27/28
 *    (WEAPONL/R), CAR_NO_CASH = the same pair pitched down (0.841), PART_MISSION_COMPLETE = FRONTEND_GAME 18/19,
 *    SELECT = FRONTEND_MENU 6/7, BACK = 0/1, ERROR = 2/3, BUY_CAR_MOD = FRONTEND_GAME 9, PICKUP_MONEY = FRONTEND_GAME
 *    16/17, CAR_RESPRAY = WEAPONS 28 SPRAY_PAINT. RACE_321/RACE_GO have no case in the reversed switch; they map by the
 *    bank's own sample names (`SND_GENRL_FRONTEND_GAME_321L/R` = 6/7, `GOL/GOR` = 12/13).
 *  - RESIDENT events (`PlayResidentSoundEvent`, 0x4EC550) whose slot/bank is always loaded (GENRL COLLISIONS bank 39 in
 *    slot 2, GENRL WEAPONS bank 143 in slot 5) and whose start offset is 0: 1009 BONNET_DENT, 1140 CAR_SMASH_CAR,
 *    1148 MAGNET_VEHICLE_COLLISION -> one random COLLISIONS sample 20..28 (`rand(0x14, 0x1C)`); 1141 CAR_SMASH_GATE ->
 *    that plus COLLISIONS 65 (SOLID_METAL); 1131 AMMUNATION_GUN_COLLISION -> COLLISIONS 33; 1130 PUNCH_PED -> WEAPONS 58
 *    (KNUCKLE) + 40 (BOX_FACE1); 1135 BASEBALL_BAT_HIT_PED -> WEAPONS 34 at +5 dB; 1136 STAMP_PED -> WEAPONS 82
 *    (STOMP1) at -3 dB (bank 143 reached through the exe's obfuscated push thunk; the thunk's operands decode to 143).
 *
 * SA plays each frontend sound as an L/R pair panned +-1 m; the web mix plays the L sample centred (one voice), which
 * reads the same. A position of (0, 0, 0) in the RPC is non-positional (the host decides that).
 *
 * NOT covered (null -> silent), precisely:
 *  - ids 2..999 and the ambience-track ids 1062/1068/1076/1097/1142/1181 (`PlaySpecialMissionAmbienceTrack`): need the
 *    STREAMS audio (`audio/streams`, absent from the served manifest);
 *  - ids >= 2000 (4203 INSERT_COIN, 17802 GYM_BOXING_BELL, the 5xxx/6xxx script wavs...): the SCRIPT pak resolves them to
 *    bank 147 + (id - 2000) / 200, sample (id - 2000) % 200 (`GetBankAndSoundFromScriptSlotAudioEvent`), 320 MB, not served;
 *  - MissionBank handlers (1007, 1011, 1014, 1016, 1018, 1025, 1026, 1030, 1032, 1033, 1041-1051, 1059-1061, 1064-1067,
 *    1070-1075, 1078-1081, 1086, 1087, 1089, 1090, 1105, 1108, 1111, 1115, 1120-1124, 1128, 1156, 1158, 1161,
 *    1167, 1170-1180): play from the per-mission SCRIPT bank slots (`PlayMissionBankSound`), not served;
 *  - RESIDENT handlers with a start offset (`PlayTime` > 0: 1027 WHEEL_OF_FORTUNE_CLACKER 70 %, 1095 BIKE_PACKER_CLUNK
 *    16 %, 1100/1101 MESH_GATE 63 % / 33 %, 1145 RESTAURANT_TRAY_COLLISION 65 %): the sample exists (COLLISIONS 19 / 65 /
 *    69 / 19) but the mix cannot start mid-sample yet; and dynamically loaded slots (1147 SWEETS_HORN = bank 74 in slot 17,
 *    1163 PED_COLLAPSE = bank 0 in slot 41);
 *  - 1132 CAMERA_SHOT and 1157 MINITANK_FIRE: `ReportWeaponEvent` guarded by `if (physical)`; the script path passes none,
 *    so the vanilla client is silent as well; 1144 PED_HIT_WATER_SPLASH is the same kind of physical-guarded call;
 *  - 1002 1003 1004 1005 1099 1146 and others whose handler is a bare return: silent in vanilla too.
 */

/** A ready-to-play bank reference plus the playback-rate the event asks for. */
export type ServerSound = SfxSoundRef & {
  /** Multiplier on the sample rate (`Speed` of the frontend event; 1 = as recorded). */
  readonly playbackRate: number;
};

/** A {@link ServerSound} with the event's volume offset applied as a linear gain. */
export type ServerSoundLayer = ServerSound & {
  /** Linear gain multiplier (10^(dB / 20) of the event's volume offset; 1 = default volume). */
  readonly gain: number;
};

/** Sample indices inside GENRL FRONTEND_GAME (59) — `SND_GENRL_FRONTEND_GAME_*`. */
const FRONTEND_GAME_SFX = {
  BUY_CAR_MOD: 9,
  GO_L: 12,
  MONEY_L: 16,
  PART_MISSION_L: 18,
  RACE_321_L: 6,
  WEAPON_L: 27,
} as const;

/** Sample indices inside GENRL FRONTEND_MENU (60) — `SND_GENRL_FRONTEND_MENU_*`. */
const FRONTEND_MENU_SFX = {
  BACK_L: 0,
  ERROR_L: 2,
  SELECT_L: 6,
} as const;

/** Sample indices inside GENRL WEAPONS (143) — `SND_GENRL_WEAPONS_*`. */
const WEAPONS_SOUND = {
  BASEBALL_BAT: 34,
  BOX_FACE1: 40,
  KNUCKLE: 58,
  SPRAY_PAINT: 28,
  STOMP1: 82,
} as const;

/** Sample indices inside GENRL COLLISIONS (39) — `SND_GENRL_COLLISIONS_*`. */
const COLLISIONS_SOUND = {
  COLCAR01: 20,
  COLCAR12: 28,
  COLSOLIDWOOD: 33,
  SOLID_METAL: 65,
} as const;

/** `AE_FRONTEND_CAR_NO_CASH` plays the purchase pair pitched down by this factor (`.Doppler = 0.841f`). */
const NO_CASH_RATE = 0.841;

/** A catalogue entry: one sample, or an inclusive random range (`soundLast`). */
interface ServerSoundSpec {
  readonly bank: number;
  /** Volume offset in dB on top of the event default (the resident event's `vol`). */
  readonly gainDb?: number;
  readonly playbackRate: number;
  readonly sound: number;
  readonly soundLast?: number;
}

const game = (sound: number, playbackRate = 1): ServerSoundSpec => ({
  bank: SFX_BANK.GENRL_FRONTEND_GAME,
  playbackRate,
  sound,
});
const menu = (sound: number): ServerSoundSpec => ({ bank: SFX_BANK.GENRL_FRONTEND_MENU, playbackRate: 1, sound });
const weapons = (sound: number, gainDb = 0): ServerSoundSpec => ({
  bank: SFX_BANK.GENRL_WEAPONS,
  gainDb,
  playbackRate: 1,
  sound,
});
const collisions = (sound: number, soundLast?: number): ServerSoundSpec => ({
  bank: SFX_BANK.GENRL_COLLISIONS,
  playbackRate: 1,
  sound,
  soundLast,
});

/** The random car-crash range `rand(0x14, 0x1C)` shared by 1009 / 1140 / 1141 / 1148. */
const crash = (): ServerSoundSpec => collisions(COLLISIONS_SOUND.COLCAR01, COLLISIONS_SOUND.COLCAR12);

/** The covered SA-MP sound ids (see the header for the derivation of each). One spec, or several layered samples. */
export const SERVER_SOUNDS: Readonly<Record<number, readonly ServerSoundSpec[] | ServerSoundSpec>> = {
  1009: crash(), // BONNET_DENT -> the shared car-crash handler
  1052: game(FRONTEND_GAME_SFX.WEAPON_L), // AMMUNATION_BUY_WEAPON -> PURCHASE_WEAPON
  1053: game(FRONTEND_GAME_SFX.WEAPON_L, NO_CASH_RATE), // AMMUNATION_BUY_WEAPON_DENIED -> CAR_NO_CASH
  1054: game(FRONTEND_GAME_SFX.WEAPON_L), // SHOP_BUY -> PURCHASE_WEAPON
  1055: game(FRONTEND_GAME_SFX.WEAPON_L, NO_CASH_RATE), // SHOP_BUY_DENIED -> CAR_NO_CASH
  1056: game(FRONTEND_GAME_SFX.RACE_321_L), // RACE_321 — the countdown beep
  1057: game(FRONTEND_GAME_SFX.GO_L), // RACE_GO — the final "go" beep
  1058: game(FRONTEND_GAME_SFX.PART_MISSION_L), // PART_MISSION_COMPLETE — the ding
  1083: menu(FRONTEND_MENU_SFX.SELECT_L), // ROULETTE_ADD_CASH -> SELECT
  1084: menu(FRONTEND_MENU_SFX.BACK_L), // ROULETTE_REMOVE_CASH -> BACK
  1085: menu(FRONTEND_MENU_SFX.ERROR_L), // ROULETTE_NO_CASH -> ERROR
  1130: [weapons(WEAPONS_SOUND.KNUCKLE), weapons(WEAPONS_SOUND.BOX_FACE1)], // PUNCH_PED — two layered hits
  1131: collisions(COLLISIONS_SOUND.COLSOLIDWOOD), // AMMUNATION_GUN_COLLISION
  1133: game(FRONTEND_GAME_SFX.BUY_CAR_MOD), // BUY_CAR_MOD -> FRONTEND BUY_CAR_MOD
  1134: weapons(WEAPONS_SOUND.SPRAY_PAINT), // BUY_CAR_RESPRAY -> FRONTEND CAR_RESPRAY (spray-paint)
  1135: weapons(WEAPONS_SOUND.BASEBALL_BAT, 5), // BASEBALL_BAT_HIT_PED, +5 dB
  1136: weapons(WEAPONS_SOUND.STOMP1, -3), // STAMP_PED, -3 dB
  1137: game(FRONTEND_GAME_SFX.PART_MISSION_L, 1.12), // CHECKPOINT_AMBER — the ding, pitched up
  1138: game(FRONTEND_GAME_SFX.PART_MISSION_L), // CHECKPOINT_GREEN — the ding
  1139: game(FRONTEND_GAME_SFX.PART_MISSION_L, 1.26), // CHECKPOINT_RED — the ding, pitched higher
  1140: crash(), // CAR_SMASH_CAR — a random crash
  1141: [crash(), collisions(COLLISIONS_SOUND.SOLID_METAL)], // CAR_SMASH_GATE — a crash plus the metal clang
  1148: crash(), // MAGNET_VEHICLE_COLLISION -> the shared car-crash handler
  1149: game(FRONTEND_GAME_SFX.PART_MISSION_L), // PROPERTY_PURCHASED -> PART_MISSION_COMPLETE
  1150: game(FRONTEND_GAME_SFX.MONEY_L), // PICKUP_STANDARD -> PICKUP_MONEY
};

/**
 * Every sample a `PlayerPlaySound` id plays (layered ids such as PUNCH_PED play two), or an empty list for ids with no
 * shipped sample (silent — the vanilla client is silent for unknown ids too). `random` picks inside a sample range
 * (1009/1140/1141/1148); inject a constant in tests.
 */
export function serverSoundLayers(soundId: number, random: () => number = Math.random): readonly ServerSoundLayer[] {
  const spec = SERVER_SOUNDS[soundId];
  if (spec === undefined) {
    return [];
  }
  const specs = Array.isArray(spec) ? (spec as readonly ServerSoundSpec[]) : [spec as ServerSoundSpec];

  return specs.map((entry) => pick(entry, random));
}

/**
 * Resolve a `PlayerPlaySound` id to its first bank reference, or null for ids with no shipped sample.
 * Kept for single-sample callers; the host should use {@link serverSoundLayers} so layered ids and the event's
 * volume offset are honoured.
 */
export function serverSoundRef(soundId: number, random: () => number = Math.random): null | ServerSound {
  const first = serverSoundLayers(soundId, random)[0];

  return first === undefined ? null : { bank: first.bank, playbackRate: first.playbackRate, sound: first.sound };
}

function pick(spec: ServerSoundSpec, random: () => number): ServerSoundLayer {
  const last = spec.soundLast ?? spec.sound;
  const sound = Math.min(spec.sound + Math.floor(random() * (last - spec.sound + 1)), last);

  return {
    bank: spec.bank,
    gain: spec.gainDb === undefined ? 1 : 10 ** (spec.gainDb / 20),
    playbackRate: spec.playbackRate,
    sound,
  };
}
