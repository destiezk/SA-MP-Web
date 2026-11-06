import type { SetVehicleDamageStatus } from '@samp-web/netcode/index.js';
import type { Object3D } from 'three';

import type { LocalDamageActionKind } from '../../vehicle/vehicle-damage.system';

/** RPC 106 bitfields decoded into per-part states. */
export interface DecodedVehicleDamageStatus {
  readonly burstTyres: Readonly<Record<VehicleTyrePosition, boolean>>;
  readonly doors: Readonly<Record<VehicleDoorPosition, VehicleDamageState>>;
  readonly lightsBroken: Readonly<Record<VehicleLightPosition, boolean>>;
  readonly panels: Readonly<Record<VehiclePanelPosition, VehicleDamageState>>;
}

/**
 * Per-part damage state — the vanilla `CDamageManager` `eDamageState` (plugin-sdk
 * `CDamageManager.h`: 0 ok, 1 opened, 2 damaged, 3 opened+damaged, 4 not present), i.e. the
 * SA-MP wiki DoorStates bit decomposition: bit 0 = opened, bit 1 = damaged, bit 2 = removed
 * (removed is dominant). Panels never open, so they only ever read ok/damaged/missing.
 */
export type VehicleDamageState = 'damaged' | 'missing' | 'ok' | 'opened' | 'openedDamaged';

/** The four doors RPC 106 carries (the first four vanilla `CDamageManager` door bytes). */
export type VehicleDoorPosition = 'bonnet' | 'boot' | 'frontLeft' | 'frontRight';

/** SA lights sit at the same four corners as the tyres. */
export type VehicleLightPosition = VehicleTyrePosition;

/** The seven SA panels (`ePanels` order: front/rear wings, windscreen, both bumpers). */
export type VehiclePanelPosition =
  | 'frontBumper'
  | 'frontLeft'
  | 'frontRight'
  | 'rearBumper'
  | 'rearLeft'
  | 'rearRight'
  | 'windscreen';

/**
 * The four SA wheel positions (`eWheels` in plugin-sdk/gta-reversed; the SA-MP wiki's
 * "(FL)(BL)(FR)(BR)" list). Tyre and light damage are keyed by these corners.
 */
export type VehicleTyrePosition = 'frontLeft' | 'frontRight' | 'rearLeft' | 'rearRight';

/**
 * RPC 106 UpdateVehicleDamageStatus wire semantics (`SetVehicleDamageStatusCodec` in
 * samp-web/src/netcode/vehicle.ts reads `VehicleID u16, PanelStatus u32, DoorStatus u32,
 * LightStatus u8, TyreStatus u8`; RPC id 106 = samp-web/src/netcode/ids.ts). The four
 * statuses are the vanilla GTA SA `CDamageManager` fields (plugin-sdk `CDamageManager.h`),
 * packed by the SA-MP client as follows:
 *
 * - Panels: seven 4-bit fields from the LSB, `ePanels` order (SA-MP wiki DamageStatus masks
 *   each with 15): front-left, front-right, rear-left, rear-right wing, windscreen, front
 *   bumper, rear bumper. Each field is an `eDamageState` (see {@link damageStateOf}).
 * - Doors: four byte-aligned fields (mask 7) at bits 0/8/16/24 — bonnet, boot, driver
 *   (front-left), co-driver (front-right) door; the wiki DoorStates "first byte is the
 *   hood" order, matching `m_anDoorsStatus[0..3]`.
 * - Lights: the low byte of the vanilla 2-bit-per-light `m_nLightsStatus` — a broken light
 *   sets its field's low bit: front-left 0, front-right 2, rear-right 4, rear-left 6
 *   (wiki LightStates uses 1/4/64; scripts toggle both rears together via bit 6).
 * - Tyres: a nibble whose bit i mirrors vanilla `m_anWheelsStatus[i]` (right-rear,
 *   right-front, left-rear, left-front): bit 0 rear-right, 1 front-right, 2 rear-left,
 *   3 front-left. Set = burst. This is the SA-MP wiki TireStates "(FL)(BL)(FR)(BR)" read
 *   MSB-first — their "1010 = both front tyres popped" example confirms it (bits 3 + 1).
 */
export function decodeVehicleDamageStatus(status: SetVehicleDamageStatus): DecodedVehicleDamageStatus {
  const panels = status.PanelStatus >>> 0;
  const doors = status.DoorStatus >>> 0;
  const lights = status.LightStatus & 0xff;
  const tyres = status.TyreStatus & 0xff;

  return {
    burstTyres: {
      frontLeft: bit(tyres, 3),
      frontRight: bit(tyres, 1),
      rearLeft: bit(tyres, 2),
      rearRight: bit(tyres, 0),
    },
    doors: {
      bonnet: doorState(doors, 0),
      boot: doorState(doors, 8),
      frontLeft: doorState(doors, 16),
      frontRight: doorState(doors, 24),
    },
    lightsBroken: {
      frontLeft: bit(lights, 0),
      frontRight: bit(lights, 2),
      rearLeft: bit(lights, 6),
      rearRight: bit(lights, 4),
    },
    panels: {
      frontBumper: panelState(panels, 20),
      frontLeft: panelState(panels, 0),
      frontRight: panelState(panels, 4),
      rearBumper: panelState(panels, 24),
      rearLeft: panelState(panels, 8),
      rearRight: panelState(panels, 12),
      windscreen: panelState(panels, 16),
    },
  };
}

/**
 * How far a burst wheel squashes along the vehicle up axis (native +Z). The native game
 * swaps to a deflated-rim look these `buildVehicle` rigs do not model, so the flat-tyre
 * read is a squash — an honest approximation, not a fake mesh swap.
 */
export const DEFLATED_WHEEL_SCALE = 0.55;

/**
 * Apply the expressible part of a decoded status to a vehicle model: a burst tyre
 * squashes its `buildVehicle` wheel-rig spinner along the vehicle up axis (and a cleared
 * bit restores it), and the modelled door/panel `_ok`/`_dam` atomic pairs present their
 * decoded state — `damaged` and door `openedDamaged` show the `_dam` mesh (native
 * `CAutomobile::SetDoorDamage` 0x6B1600 / `SetPanelDamage` 0x6B1480 `ATOMIC_DAMAGED`),
 * `ok` restores the `_ok` mesh, `missing` hides the pair (the detached variant: doors at
 * `DAMSTATE_NOTPRESENT`, panels at `DAMSTATE_OPENED_DAMAGED` — native `ATOMIC_NONE`). A
 * door's bare `opened` is a swing the rigs do not model and stays untouched, as do the
 * wing keys (no atomics). Every built wheel is a pivot Group named per
 * {@link wheelRigTyrePositionOf} holding a `{name}_spin` spinner; on the LOCAL twin the
 * caller also routes the actions through `VehicleDamageSystem.applyWireAction`, whose
 * pop-off fall is the detach presentation there.
 */
export function applyVehicleDamageStatusVisual(root: Object3D, decoded: DecodedVehicleDamageStatus): void {
  const meshStates = new Map<string, VehicleDamageState>();
  for (const [key, name] of Object.entries(WIRE_PANEL_PART_NAMES)) {
    const state = decoded.panels[key as VehiclePanelPosition];
    // Native panels at OPENED_DAMAGED have detached; doors at that state remain on the car.
    meshStates.set(name, state === 'openedDamaged' ? 'missing' : state);
  }
  for (const [key, name] of Object.entries(WIRE_DOOR_PART_NAMES)) {
    meshStates.set(name, decoded.doors[key as VehicleDoorPosition]);
  }
  root.traverse((node) => {
    const position = wheelRigTyrePositionOf(node.name);
    if (position !== null) {
      const spinner = node.children.find((child) => child.name === `${node.name}_spin`);
      if (spinner !== undefined) {
        spinner.scale.z = decoded.burstTyres[position] ? DEFLATED_WHEEL_SCALE : 1;
      }

      return;
    }
    const match = /^(\w+)_(ok|dam)$/.exec(node.name);
    if (match === null) {
      return;
    }
    const state = meshStates.get(match[1]);
    if (state === undefined || state === 'opened') {
      return; // the door swing (and a panel's non-producible `opened`) stays undrawn
    }
    const showDam = state === 'damaged' || state === 'openedDamaged';
    node.visible = match[2] === 'dam' ? showDam : state === 'ok';
  });
}

/**
 * Which tyre corner a `buildVehicle` wheel-rig pivot name stands for, or null when the
 * name is not a wheel rig. Matches both wheel conventions (shared `wheel_lf_dummy` and
 * per-corner `wheel_lf`) plus the bike frames `wheel_front`/`wheel_rear` (bikes carry
 * their wheels in the front-left/rear-left nibble slots — SA-MP wiki TireStates "2 binary
 * bits for 2-wheeled vehicles: (F)(B)"). Middle axles (`lm`/`rm`) have no slot in the
 * 4-bit wire and return null.
 */
export function wheelRigTyrePositionOf(name: string): null | VehicleTyrePosition {
  const corner = /^wheel_(lf|rf|lm|rm|lb|rb)(?:_dummy)?$/.exec(name)?.[1];
  switch (corner) {
    case 'lb':
      return 'rearLeft';
    case 'lf':
      return 'frontLeft';
    case 'rb':
      return 'rearRight';
    case 'rf':
      return 'frontRight';
    default:
      break; // middle axles (lm/rm) fall through — not addressable on the wire
  }
  if (name === 'wheel_front') return 'frontLeft';
  if (name === 'wheel_rear') return 'rearLeft';

  return null;
}

/** Whether one status bit is set (values are 0-255 after the wire's u8 read). */
function bit(value: number, index: number): boolean {
  return (value & (1 << index)) !== 0;
}

/**
 * The `eDamageState` of one door/panel field: bit 0 opened, bit 1 damaged, bit 2 removed
 * (SA-MP wiki DoorStates table; plugin-sdk `eDamageState`). Values with bits beyond those
 * three (junk in a panel nibble's high bit) still decode by their bits — the removed bit
 * wins, exactly like values 5-7 in the wiki table ("removed bit dominant").
 */
function damageStateOf(field: number): VehicleDamageState {
  if ((field & 0b100) !== 0) return 'missing';
  const opened = (field & 0b001) !== 0;
  const damaged = (field & 0b010) !== 0;
  if (opened && damaged) return 'openedDamaged';
  if (opened) return 'opened';
  if (damaged) return 'damaged';

  return 'ok';
}

/** One door field (3 bits, byte-aligned): opened/damaged bits, removed dominant. */
function doorState(doors: number, shift: number): VehicleDamageState {
  return damageStateOf((doors >>> shift) & 0b111);
}

/** One panel field (4 bits, nibble-aligned): the same {@link damageStateOf} bits. */
function panelState(panels: number, shift: number): VehicleDamageState {
  return damageStateOf((panels >>> shift) & 0b1111);
}

/**
 * Which local-twin part (`buildVehicle` atomic name, the `VehicleDamageSystem`
 * vocabulary) each wire door key lands on. RPC 106 carries the first four
 * vanilla doors only — the rear pairs (`door_lr/rr`) are not addressable.
 */
const WIRE_DOOR_PART_NAMES: Readonly<Record<VehicleDoorPosition, string>> = {
  bonnet: 'bonnet',
  boot: 'boot',
  frontLeft: 'door_lf',
  frontRight: 'door_rf',
};

/**
 * The panel keys SA cars actually model as separate `_ok`/`_dam` atomics (the
 * derby-class Elegy inventory). SA cars carry no wing atomics — the four wing
 * keys stay absent: their damage renders through the body `_dam` variant the
 * rigs do not build, so those keys are an honest no-op here.
 */
const WIRE_PANEL_PART_NAMES: Readonly<Partial<Record<VehiclePanelPosition, string>>> = {
  frontBumper: 'bump_front',
  rearBumper: 'bump_rear',
  windscreen: 'windscreen',
};

/** Overlay unacknowledged local collisions on a server snapshot until the worker merges them. */
export function overlayLocalDamageTransitions(
  decoded: DecodedVehicleDamageStatus,
  pending: ReadonlyMap<string, { state: VehicleDamageState }>,
): DecodedVehicleDamageStatus {
  const doors = { ...decoded.doors };
  const panels = { ...decoded.panels };
  for (const [part, transition] of pending) {
    if (part === 'bonnet' || part === 'boot') doors[part] = transition.state;
    else if (part === 'door_lf') doors.frontLeft = transition.state;
    else if (part === 'door_rf') doors.frontRight = transition.state;
    else if (part === 'windscreen') panels.windscreen = transition.state;
    else if (part === 'bump_front') panels.frontBumper = transition.state;
    else if (part === 'bump_rear') panels.rearBumper = transition.state;
  }
  return { ...decoded, doors, panels };
}

/** One wire-driven action for the local twin's {@link LocalDamageActionKind} part. */
export interface LocalDamageAction {
  readonly kind: LocalDamageActionKind;
  readonly partName: string;
  readonly state: VehicleDamageState;
}

/**
 * Derive the local-twin actions of one decoded status (panels then doors, fixed key
 * order). `ok` restores the `_ok` mesh; `damaged`/`openedDamaged` present the `_dam`
 * mesh; `missing` pops the part off. Doors keep `openedDamaged` on the car (native
 * `SetDoorDamage` 0x6B1600: swinging, mesh swapped — the swing itself is a separate
 * slice) and detach only at `missing`; a panel's `openedDamaged` IS its detached state
 * (native `SetPanelDamage` 0x6B1480 spawns the component and hides the node — panels
 * never get a not-present state), so it detaches. The non-producible states stay
 * undrawn: a door's bare `opened` is a swing and a panel's `opened` has no native meaning.
 */
export function localDamageActionsOf(decoded: DecodedVehicleDamageStatus): LocalDamageAction[] {
  const actions: LocalDamageAction[] = [];
  const push = (partName: string | undefined, state: VehicleDamageState, detachedAtOpenedDamaged: boolean): void => {
    if (partName === undefined) {
      return;
    }
    if (state === 'opened') {
      actions.push({ kind: 'seed', partName, state });
    } else if (state === 'ok') {
      actions.push({ kind: 'restore', partName, state });
    } else if (state === 'missing' || (state === 'openedDamaged' && detachedAtOpenedDamaged)) {
      actions.push({ kind: 'detach', partName, state });
    } else if (state === 'damaged' || state === 'openedDamaged') {
      actions.push({ kind: 'deform', partName, state });
    }
  };
  for (const key of Object.keys(decoded.panels) as VehiclePanelPosition[]) {
    push(WIRE_PANEL_PART_NAMES[key], decoded.panels[key], true);
  }
  for (const key of Object.keys(decoded.doors) as VehicleDoorPosition[]) {
    push(WIRE_DOOR_PART_NAMES[key], decoded.doors[key], false);
  }

  return actions;
}
