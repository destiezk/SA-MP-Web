import type { Group, Object3D } from 'three';

/** One drawn upgrade wheel and the stock wheel mesh it hides. */
export interface PlacedWheel {
  readonly group: Group;
  readonly stock: Object3D;
}

/** A wheel node of the car a wheel upgrade replaces, and the `buildVehicle` rig pivot that stands for it. */
export interface WheelCorner {
  /** Rig pivot name: the shared-wheel convention places the stock wheel at the `wheel_*_dummy` frame. */
  readonly dummy: string;
  readonly front: boolean;
  /** Left wheels are turned half a revolution about the up axis (the wheel DFF faces out on +X). */
  readonly left: boolean;
  /** `eCarNodes` value of the replaced node. */
  readonly node: number;
}

/**
 * The nodes `CVehicle::AddVehicleUpgrade` (exe 0x6E3290) replaces for a wheel component: `AddReplacementUpgrade` for
 * the component's own carMod 2 (`CAR_WHEEL_RF`), then 5 (`CAR_WHEEL_LF`), 4 (`CAR_WHEEL_RB`) and 7 (`CAR_WHEEL_LB`).
 * The middle axle (nodes 3 / 6) is never touched. `RemoveVehicleUpgrade` (0x6DF930) removes the same four.
 */
export const WHEEL_CORNERS: readonly WheelCorner[] = [
  { dummy: 'wheel_rf_dummy', front: true, left: false, node: 2 },
  { dummy: 'wheel_lf_dummy', front: true, left: true, node: 5 },
  { dummy: 'wheel_rb_dummy', front: false, left: false, node: 4 },
  { dummy: 'wheel_lb_dummy', front: false, left: true, node: 7 },
];

/**
 * `WHEEL_SCALE_BOOST` of `buildVehicle`: the stock wheel mesh of the rig is scaled by the vehicles.ide wheel size
 * times this, so `mesh.scale / boost` recovers the front / rear size without a second data source.
 */
export const RIG_WHEEL_SCALE_BOOST = 1.25;

/**
 * Native width divisor: `CAutomobile::UpdateWheelMatrix` (exe 0x6AA290) scales a wheel by
 * `(front / (m_fWheelScale * 0.7) * s, s, s)` with `s` the axle size; an upgrade sets `m_fWheelScale` to the front
 * size (0x6E3290), so every upgrade wheel is `(size / 0.7, size, size)` (the constant is the float at 0x858CB0).
 */
export const UPGRADE_WHEEL_WIDTH_DIVISOR = 0.7;

/**
 * Put one instance of an upgrade wheel on each of the four wheel rigs, hiding the stock wheel mesh (the caller hides
 * `stock` and owns the groups). Inside the rig's spinner the instance spins and steers with the stock wheel.
 * Nothing is attached unless all four rigs exist, so a car without the standard rig keeps its stock wheels.
 */
export function placeWheels(root: Object3D, makeInstance: () => Group): 'no-wheel-rig' | PlacedWheel[] {
  const found = WHEEL_CORNERS.flatMap((corner) => {
    const rig = rigOf(root, corner);

    return rig === null ? [] : [{ corner, rig }];
  });
  if (found.length !== WHEEL_CORNERS.length) return 'no-wheel-rig';

  return found.map(({ corner, rig }) => {
    const group = makeInstance();
    group.scale.set(...upgradeWheelScaleOf(rig.size));
    if (corner.left) group.rotation.z = Math.PI;
    group.userData.wheelNode = corner.dummy;
    rig.spinner.add(group);

    return { group, stock: rig.stock };
  });
}

/** The scale of an upgrade wheel of axle `size` (vehicles.ide front / rear wheel size): axle X (width), then Y, Z. */
export function upgradeWheelScaleOf(size: number): readonly [number, number, number] {
  return [size / UPGRADE_WHEEL_WIDTH_DIVISOR, size, size];
}

/** The stock wheel of one corner: its spinner, mesh and vehicles.ide size; null when the body has no such rig. */
function rigOf(root: Object3D, corner: WheelCorner): null | { size: number; spinner: Object3D; stock: Object3D } {
  const spinner = root.getObjectByName(corner.dummy)?.children.find((child) => child.name === `${corner.dummy}_spin`);
  const stock = spinner?.children.find((child) => child.name === `${corner.dummy}_mesh`);
  if (spinner === undefined || stock === undefined) return null;
  const size = stock.scale.x / RIG_WHEEL_SCALE_BOOST;

  return Number.isFinite(size) && size > 0 ? { size, spinner, stock } : null;
}
