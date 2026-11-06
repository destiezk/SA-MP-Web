import type { Vec3 } from '@opensa/game/interfaces/world-adapter.interface';

/** Master volume default (0.5–0.7 read as sane; no UI yet). */
export const AUDIO_MASTER_GAIN = 0.6;

/** Speed (m/s) at which the engine-loop pitch mapping saturates (v1: speed → pitch). */
export const ENGINE_PITCH_TOP_SPEED = 40;

/** Footstep stride bounds (s): walking cadence cap / sprint floor. */
export const FOOTSTEP_STRIDE_MIN_S = 0.28;
export const FOOTSTEP_STRIDE_MAX_S = 0.55;

/** The engine loop bank classes (a structural slice of sound-ids' ENGINE_LOOP_BANKS keys). */
export type EngineClass = 'coupe' | 'dirtbike' | 'macktruck' | 'saloon' | 'sport' | 'sportsbike' | 'van' | 'vtwin';

/** dB (the weapon fire table's volume offsets) → linear gain. */
export function dbToGain(db: number): number {
  return 10 ** (db / 20);
}

/**
 * Model (DFF base) name → engine bank class. PROVISIONAL name heuristic until the per-model
 * vehicle-audio property tables are ported (see sound-ids ENGINE_LOOP_BANKS): the first matching
 * family wins, everything unlisted falls back to the common sedan bank.
 */
export function engineClassOf(model: null | string | undefined): EngineClass {
  const name = (model ?? '').toLowerCase();
  if (/^(?:sanchez|dirt)/.test(name)) {
    return 'dirtbike';
  }
  if (/^(?:pcj|nrg|faggio)/.test(name)) {
    return 'sportsbike';
  }
  if (/^(?:freeway|wayfarer)/.test(name)) {
    return 'vtwin';
  }
  if (
    /^(?:linerunner|petro|roadtrain|rdtrain|packer|flatbed|dumper|tractor|combine|yankee|mule|towtruck|utillitruck)/.test(
      name,
    )
  ) {
    return 'macktruck';
  }
  if (
    /^(?:turismo|infernus|banshee|bullet|cheetah|phoenix|blista|elegy|flash|jester|stratum|uranus|sultan|zr|comet|buffalo|alpha|hotknife|slamvan)/.test(
      name,
    )
  ) {
    return 'sport';
  }
  if (
    /^(?:moonbeam|burrito|pony|rumpo|sandking|bobcat|yosemite|sadler|regina|solair|perennial|nebula|primo|willard|voodoo|tampa|cadrona|hustler|sentinel|esperant)/.test(
      name,
    )
  ) {
    return 'van';
  }
  if (
    /^(?:sabre|stallion|clover|blade|remington|savanna|tornado|virgo|greenwood|manana|cida|club|previon|fortune)/.test(
      name,
    )
  ) {
    return 'coupe';
  }

  return 'saloon';
}

/** GTA Z-up (x, y, z) → scene space (x, z, −y) — the space the camera/listener lives in. */
export function gtaToScene(position: Vec3): { x: number; y: number; z: number } {
  const [x, y, z] = position;

  return { x, y: z, z: -y };
}
