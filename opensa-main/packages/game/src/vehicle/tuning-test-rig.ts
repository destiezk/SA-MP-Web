/* eslint-disable camelcase -- the wheel dummy frame names are the car DFF names */
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, type Object3D } from 'three';

/** `wheel_rf_dummy`, `wheel_lf_dummy`, `wheel_rb_dummy`, `wheel_lb_dummy` with the sultan's hub positions (vehicle space). */
const HUBS: Readonly<Record<string, readonly [number, number, number]>> = {
  wheel_lb_dummy: [-0.95, -1.45, -0.25],
  wheel_lf_dummy: [-0.95, 1.55, -0.25],
  wheel_rb_dummy: [0.95, -1.45, -0.25],
  wheel_rf_dummy: [0.95, 1.55, -0.25],
};

export interface TestWheelRig {
  /** The stock wheel meshes, by pivot name. */
  readonly meshes: Readonly<Record<string, Mesh>>;
  readonly pivots: Readonly<Record<string, Group>>;
  readonly spinners: Readonly<Record<string, Group>>;
}

/**
 * Add stock wheel rigs to `body` the way `buildVehicle` makes them: a pivot at the hub, its `_spin` spinner and the
 * `_mesh` wheel scaled by the vehicles.ide size times the in-engine boost (1.25), left meshes turned half a revolution.
 */
export function addWheelRig(
  body: Object3D,
  sizes: { front: number; rear: number } = { front: 0.7, rear: 0.7 },
  names: readonly string[] = Object.keys(HUBS),
): TestWheelRig {
  const meshes: Record<string, Mesh> = {};
  const pivots: Record<string, Group> = {};
  const spinners: Record<string, Group> = {};
  for (const name of names) {
    const pivot = new Group();
    pivot.name = name;
    pivot.position.set(...(HUBS[name] ?? [0, 0, 0]));
    const spinner = new Group();
    spinner.name = `${name}_spin`;
    const mesh = new Mesh(new BoxGeometry(0.3, 0.7, 0.7), new MeshStandardMaterial());
    mesh.name = `${name}_mesh`;
    const size = name.endsWith('f_dummy') ? sizes.front : sizes.rear;
    mesh.scale.setScalar(size * 1.25);
    if (name.startsWith('wheel_l')) mesh.rotation.z = Math.PI;
    spinner.add(mesh);
    pivot.add(spinner);
    body.add(pivot);
    meshes[name] = mesh;
    pivots[name] = pivot;
    spinners[name] = spinner;
  }

  return { meshes, pivots, spinners };
}
