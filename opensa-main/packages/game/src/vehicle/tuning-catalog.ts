import { CARMODS_LINKS, CARMODS_MODS, CARMODS_WHEEL_SETS, VEHICLE_WHEEL_CLASS } from './tuning-carmods-data';
import { TUNING_COMPONENT_ROWS } from './tuning-catalog-data';

/** Lowest / highest component model id (veh_mods.ide); the RPC 164 mod array packs `id - 999` in a u8. */
export const FIRST_COMPONENT_ID = 1000;
export const LAST_COMPONENT_ID = 1193;

export interface TuningComponent {
  readonly id: number;
  /** DFF base name (veh_mods.ide), lower case. */
  readonly name: string;
  /** `null` = a name prefix the native table (`SetupVehicleUpgradeFlags`) has no rule for. */
  readonly placement: null | TuningPlacement;
  /** TXD base name; `vehicle` = the shared `models/generic/vehicle.txd` only. */
  readonly txd: string;
}

export type TuningPlacement =
  | { carMod: number; feature: 'hydraulics' | 'stereo'; kind: 'state' }
  | { carMod: number; frame: TuningUpgradeFrame; kind: 'upgrade' }
  | { kind: 'replace'; node: TuningReplaceNode; nodeId: number }
  | { kind: 'wheel' };

/** Car-DFF component nodes whose stock atomics a component replaces (`CVehicle::CreateReplacementAtomic`). */
export type TuningReplaceNode = 'bump_front' | 'bump_rear' | 'exhaust' | 'misc_a' | 'misc_b' | 'misc_c';

/**
 * The `ug_*` frames of a car DFF an upgrade atomic is attached at (`CVehicle::CreateUpgradeAtomic`). The
 * frame names are read from the shipped vehicle DFFs; their pairing with the native upgrade-position enum
 * (`eVehicleUpgradePosn`) follows the enum order and the prefix table in `CAtomicModelInfo::SetupVehicleUpgradeFlags`.
 */
export type TuningUpgradeFrame =
  | 'ug_backbullbar'
  | 'ug_bonnet'
  | 'ug_bonnet_left'
  | 'ug_bonnet_right'
  | 'ug_frontbullbar'
  | 'ug_lights'
  | 'ug_nitro'
  | 'ug_roof'
  | 'ug_spoiler'
  | 'ug_wing_left'
  | 'ug_wing_right';

interface PrefixRule {
  placement: TuningPlacement;
  prefix: string;
}

const upgrade = (carMod: number, frame: TuningUpgradeFrame): TuningPlacement => ({ carMod, frame, kind: 'upgrade' });
const replace = (node: TuningReplaceNode, nodeId: number): TuningPlacement => ({ kind: 'replace', node, nodeId });

/**
 * `aChassisComps` + `aDummyComps` of `CAtomicModelInfo::SetupVehicleUpgradeFlags` (gta-reversed
 * `AtomicModelInfo.cpp`), in the native order (first prefix match wins). `carMod` is the native upgrade
 * position index; `nodeId` is the `eCarNodes` value of the replaced component node.
 */
const PREFIX_RULES: readonly PrefixRule[] = [
  { placement: upgrade(0, 'ug_bonnet'), prefix: 'bnt_' },
  { placement: upgrade(1, 'ug_bonnet_left'), prefix: 'bntl_' },
  { placement: upgrade(2, 'ug_bonnet_right'), prefix: 'bntr_' },
  { placement: upgrade(6, 'ug_spoiler'), prefix: 'spl_' },
  { placement: upgrade(8, 'ug_wing_left'), prefix: 'wg_l_' },
  { placement: upgrade(9, 'ug_wing_right'), prefix: 'wg_r' },
  { placement: upgrade(10, 'ug_frontbullbar'), prefix: 'fbb_' },
  { placement: upgrade(11, 'ug_backbullbar'), prefix: 'bbb_' },
  { placement: upgrade(12, 'ug_lights'), prefix: 'lgt_' },
  { placement: upgrade(14, 'ug_roof'), prefix: 'rf_' },
  { placement: upgrade(15, 'ug_nitro'), prefix: 'nto_' },
  { placement: { carMod: 16, feature: 'hydraulics', kind: 'state' }, prefix: 'hydralics' },
  { placement: { carMod: 17, feature: 'stereo', kind: 'state' }, prefix: 'stereo' },
  { placement: { kind: 'wheel' }, prefix: 'wheel_' },
  { placement: replace('exhaust', 19), prefix: 'exh_' },
  { placement: replace('bump_front', 12), prefix: 'fbmp_' },
  { placement: replace('bump_rear', 13), prefix: 'rbmp_' },
  { placement: replace('misc_a', 20), prefix: 'misc_a_' },
  { placement: replace('misc_b', 21), prefix: 'misc_b_' },
  { placement: replace('misc_c', 22), prefix: 'misc_c_' },
];

/** The native prefix rule for a component DFF name, or null when none matches. */
export function classifyComponentName(name: string): null | TuningPlacement {
  const lower = name.toLowerCase();

  return PREFIX_RULES.find((rule) => lower.startsWith(rule.prefix))?.placement ?? null;
}

const COMPONENTS = new Map<number, TuningComponent>(
  TUNING_COMPONENT_ROWS.map(([id, name, txd]) => [id, { id, name, placement: classifyComponentName(name), txd }]),
);
const IDS_BY_NAME = new Map<string, number>(TUNING_COMPONENT_ROWS.map(([id, name]) => [name, id]));

const LINKS = new Map<number, number>();
for (const [first, second] of CARMODS_LINKS) {
  const a = IDS_BY_NAME.get(first);
  const b = IDS_BY_NAME.get(second);
  if (a !== undefined && b !== undefined) {
    LINKS.set(a, b);
    LINKS.set(b, a);
  }
}

/**
 * Whether `carmods.dat` lets this model carry the component: its `mods` row (hydraulics and stereo are always
 * appended natively), a linked partner of a listed component, or a wheel of the model's wheel set
 * (`vehicles.ide` wheelUpgradeClass). A model without a row carries nothing.
 */
export function isComponentValidForModel(modelName: string, id: number): boolean {
  const component = tuningComponentOf(id);
  const mods = CARMODS_MODS[modelName.toLowerCase()];
  if (component === null || mods === undefined) {
    return false;
  }
  if (component.placement?.kind === 'state') {
    return true;
  }
  if (component.placement?.kind === 'wheel') {
    const wheelClass = VEHICLE_WHEEL_CLASS[modelName.toLowerCase()] ?? -1;

    return wheelClass >= 0 && (CARMODS_WHEEL_SETS[wheelClass]?.includes(component.name) ?? false);
  }
  if (mods.includes(component.name)) {
    return true;
  }
  const partner = linkedComponentOf(id);
  const partnerName = partner === null ? null : (COMPONENTS.get(partner)?.name ?? null);

  return partnerName !== null && mods.includes(partnerName);
}

/**
 * Placements this client draws: upgrade atomics, replaced component nodes and the four wheels. Stereo and hydraulics
 * are state only: `SetVehicleUpgradeFlags` (exe 0x6D30E0) handles carMods 16/17 and returns true, so
 * `AddVehicleUpgrade` (0x6E3290) never creates an atomic for them.
 */
export function isRenderablePlacement(placement: null | TuningPlacement): placement is TuningPlacement {
  return placement !== null && placement.kind !== 'state';
}

/** The component the client adds/removes together with `id` (carmods.dat `link`), or null. */
export function linkedComponentOf(id: number): null | number {
  return LINKS.get(id) ?? null;
}

/** Placements two components cannot occupy at once share a key. */
export function placementKeyOf(placement: TuningPlacement): string {
  switch (placement.kind) {
    case 'replace':
      return placement.node;
    case 'state':
      return placement.feature;
    case 'upgrade':
      return placement.frame;
    case 'wheel':
      return 'wheel';
  }
}

/** The catalog row of a component id (veh_mods.ide 1000-1193), or null for any other number. */
export function tuningComponentOf(id: number): null | TuningComponent {
  return Number.isInteger(id) ? (COMPONENTS.get(id) ?? null) : null;
}
