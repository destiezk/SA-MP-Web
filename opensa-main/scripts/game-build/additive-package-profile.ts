import { parseTxdParents } from '@opensa/renderware/parsers/text/ide.parser';

import type { SampProfileSource } from './samp-profile';

import { parseWeaponModels } from '../../packages/game/src/adapters/gta-sa-radar-assets';

/**
 * Additive packages staged in samp-web/docs/asset-package-prep-2026-10-23 (README section 6).
 * Same contract as `planHeldWeaponAssets`: a plan names source files, anything already packed is skipped by the
 * caller, so the run only appends new chunks and never touches an accepted bucket.
 */
export const ADDITIVE_PACKAGES = ['held-models', 'tuning'] as const;
export type AdditivePackage = (typeof ADDITIVE_PACKAGES)[number];

/** Non-firearm held models: weapon id -> weapon.dat model id + default.ide `weap` model name. */
const HELD_MODELS: readonly (readonly [weaponId: number, modelId: number, modelName: string])[] = [
  [1, 331, 'brassknuckle'],
  [2, 333, 'golfclub'],
  [3, 334, 'nitestick'],
  [4, 335, 'knifecur'],
  [5, 336, 'bat'],
  [6, 337, 'shovel'],
  [7, 338, 'poolcue'],
  [8, 339, 'katana'],
  [9, 341, 'chnsaw'],
  [10, 321, 'gun_dildo1'],
  [11, 322, 'gun_dildo2'],
  [12, 323, 'gun_vibe1'],
  [13, 324, 'gun_vibe2'],
  [14, 325, 'flowera'],
  [15, 326, 'gun_cane'],
  [16, 342, 'grenade'],
  [17, 343, 'teargas'],
  [18, 344, 'molotov'],
  [35, 359, 'rocketla'],
  [36, 360, 'heatseek'],
  [37, 361, 'flame'],
  [39, 363, 'satchel'],
  [40, 364, 'bomb'],
  [41, 365, 'spraycan'],
  [42, 366, 'fire_ex'],
  [43, 367, 'camera'],
  [44, 368, 'nvgoggles'],
  [45, 369, 'irgoggles'],
  [46, 371, 'gun_para'],
];

/** Generic ("_b_") tuning components absent from earlier packages; every one uses the served generic `vehicle` TXD. */
const TUNING_COMPONENT_DFFS: readonly string[] = [
  'spl_b_mar_m', 'spl_b_bab_m', 'spl_b_bar_m', 'spl_b_mab_m', 'bnt_b_sc_m', 'bnt_b_sc_l', 'rf_b_sc_r', 'wg_l_b_ssk',
  'nto_b_l', 'nto_b_s', 'nto_b_tw', 'bnt_b_sc_p_m', 'bnt_b_sc_p_l', 'lgt_b_rspt', 'spl_b_bar_l', 'spl_b_bbr_l',
  'spl_b_bbr_m', 'wg_r_b_ssk', 'exh_b_ts', 'exh_b_t', 'exh_b_l', 'exh_b_m', 'exh_b_s', 'spl_b_bbb_m',
  'lgt_b_sspt', 'wheel_or1', 'wheel_sr6', 'wheel_sr3', 'wheel_sr2', 'wheel_lr4', 'wheel_lr1', 'wheel_lr3',
  'wheel_sr1', 'wheel_sr5', 'wheel_sr4', 'wheel_gn1', 'wheel_lr2', 'wheel_lr5', 'wheel_gn2', 'stereo',
  'hydralics', 'wheel_gn3', 'wheel_gn4', 'wheel_gn5', 'bntr_b_ov', 'bntl_b_ov', 'bntr_b_sq', 'bntl_b_sq',
]; // prettier-ignore

/** Paintjob remap TXDs `<model><1-3>.txd` (broadway has two, camper one). */
const PAINTJOB_MODELS: readonly (readonly [model: string, count: number])[] = [
  ['blade', 3], ['broadway', 2], ['camper', 1], ['elegy', 3], ['flash', 3], ['jester', 3], ['remingtn', 3],
  ['savanna', 3], ['slamvan', 3], ['stratum', 3], ['sultan', 3], ['tornado', 3], ['uranus', 3],
]; // prettier-ignore

export interface AdditivePlan {
  files: string[];
  missing: string[];
  profile: `samp-additive-${AdditivePackage}-v1`;
}

export function planAdditivePackage(pkg: AdditivePackage, source: SampProfileSource): AdditivePlan {
  return pkg === 'held-models' ? planHeldModels(source) : planTuning(source);
}

function finish(pkg: AdditivePackage, files: ReadonlySet<string>, source: SampProfileSource): AdditivePlan {
  const sorted = [...files].sort();

  return {
    files: sorted,
    missing: sorted.filter((name) => !source.get(name)),
    profile: `samp-additive-${pkg}-v1`,
  };
}

function planHeldModels(source: SampProfileSource): AdditivePlan {
  const definitions = parseWeaponModels(source.getText('data/default.ide') ?? '');
  const parents = new Map<string, string>();
  for (const name of source.names.filter((name) => name.endsWith('.ide')).sort()) {
    for (const [child, parent] of parseTxdParents(source.getText(name) ?? '')) parents.set(child, parent);
  }
  const files = new Set<string>();
  for (const [, modelId, modelName] of HELD_MODELS) {
    const definition = definitions.get(modelId);
    if (!definition || definition.model !== modelName)
      throw new Error(`Held model catalog mismatch: ${modelId}/${modelName}`);
    files.add(`${modelName}.dff`);
    const seen = new Set<string>();
    let texture: string | undefined = definition.txd;
    while (texture) {
      if (seen.has(texture)) throw new Error(`Held model TXD parent cycle: ${texture}`);
      seen.add(texture);
      files.add(`${texture}.txd`);
      texture = parents.get(texture);
    }
  }

  return finish('held-models', files, source);
}

function planTuning(source: SampProfileSource): AdditivePlan {
  const files = new Set<string>(TUNING_COMPONENT_DFFS.map((name) => `${name}.dff`));
  for (const [model, count] of PAINTJOB_MODELS)
    for (let index = 1; index <= count; index++) files.add(`${model}${index}.txd`);

  return finish('tuning', files, source);
}
