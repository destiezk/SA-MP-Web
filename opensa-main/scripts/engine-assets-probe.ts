/** Read-only production adapter proof. Run from the repo root:
 * node --import tsx scripts/engine-assets-probe.ts --game original-extend [--packed-dir PATH] [--json PATH]
 * ZIP directories are indexed without decompression; asset reads inflate only requested members.
 * Vehicle results prove decoding/assembly, not specialized boat/plane physics.
 */
import type { IplInstance, RegionMeshData } from '@opensa/renderware';

import { matchesWorldArea, parsePedDefs, parseVehicleDefs } from '@opensa/renderware';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Box3, type Mesh, type MeshStandardMaterial, type Object3D } from 'three';

import { GtaSaWorldAdapter } from '../packages/game/src/adapters/gta-sa-world.adapter';
import { PhysicsWorld } from '../packages/game/src/physics/physics-world';
import { initRapier } from '../packages/game/src/physics/rapier';
import { gameArg } from './lib/game';
import { openPackedProbeFs } from './lib/packed-probe-fs';

function geometry(objects: readonly Object3D[]): {
  bounds: number[][];
  meshes: number;
  texturedMaterials: number;
  vertices: number;
} {
  let meshes = 0;
  let vertices = 0;
  let texturedMaterials = 0;
  const bounds = new Box3();
  for (const object of objects) {
    bounds.union(new Box3().setFromObject(object));
    object.traverse((node) => {
      const mesh = node as Mesh;
      if (!mesh.isMesh) return;
      meshes++;
      vertices += mesh.geometry.getAttribute('position')?.count ?? 0;
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if ((material as MeshStandardMaterial).map) texturedMaterials++;
      }
    });
  }

  return {
    bounds: bounds.isEmpty() ? [] : [bounds.min.toArray(), bounds.max.toArray()],
    meshes,
    texturedMaterials,
    vertices,
  };
}

async function main(): Promise<void> {
  const game = gameArg('original-extend');
  const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
  const directory = option('--packed-dir') ?? join(process.cwd(), 'static/games', `${game}-${version}`);
  const fs = openPackedProbeFs(directory);
  const adapter = new GtaSaWorldAdapter({ cellSize: 250, fs });
  await adapter.prepare();
  const peds = [];
  const definitions = [...parsePedDefs(fs.getText('data/peds.ide') ?? '').values()];
  for (const id of [101, 120, 230]) {
    const def = definitions.find((ped) => ped.id === id);
    assert.ok(def, `Missing ped definition ${id}`);
    const loaded = await adapter.loadCharacterByModel(def.model);
    const stats = geometry([loaded.object]);
    assert.ok(
      stats.vertices > 0 && stats.texturedMaterials > 0 && (loaded.skeleton?.bones.length ?? 0) > 0,
      `Ped ${id} must have textured skinned geometry`,
    );
    peds.push({ bones: loaded.skeleton!.bones.length, id, model: def.model, ...stats });
  }
  const vehicles = [];
  const vehicleDefinitions = parseVehicleDefs(fs.getText('data/vehicles.ide') ?? '');
  for (const model of ['mesa', 'dinghy']) {
    const loaded = await adapter.loadVehicle(model);
    const stats = geometry([loaded.object]);
    assert.ok(stats.vertices > 0 && stats.texturedMaterials > 0, `${model} must decode textured geometry`);
    vehicles.push({
      model,
      type: vehicleDefinitions.get(model)?.type,
      ...stats,
      halfExtents: loaded.halfExtents,
      wheels: loaded.wheels.length,
    });
  }
  assert.equal(vehicleDefinitions.get('dinghy')?.type, 'boat');

  const cell = { cx: 1, cy: -1, lod: false };
  const exterior = await adapter.loadCell(cell);
  const initialRevision = adapter.worldRevision();
  adapter.setInterior(5);
  assert.equal(adapter.worldRevision(), initialRevision + 1);
  const interior = await adapter.loadCell(cell);
  const interiorStats = geometry(interior);
  const instances = placedInstances(interior);
  assert.ok(
    interiorStats.meshes > 0 && interiorStats.vertices > 0 && interiorStats.texturedMaterials > 0,
    'Pizza area must have textured renderable geometry',
  );
  assert.ok(
    instances.some((instance) => (instance.interior & 255) === 5),
    'Pizza area 5 placements must be present',
  );
  assert.ok(
    instances.every((instance) => matchesWorldArea(instance.interior, 5)),
    'Other area geometry leaked into area 5',
  );
  const collision = await adapter.loadCellColliders(cell.cx, cell.cy);
  const collisionTriangles = collision.reduce(
    (sum, model) => sum + (model.shape.indices.length / 3) * model.transforms.length,
    0,
  );
  assert.ok(collisionTriangles > 0, 'Interior must have real placed collider triangles');
  const physics = new PhysicsWorld(await initRapier());
  let floor;
  try {
    const handles = physics.createStaticColliders(collision);
    physics.step(1 / 60);
    floor = physics.raycast([372.35, -131.65, 1002], [0, 0, -1], 5);
    assert.ok(
      floor && floor.point[2] > 999 && floor.point[2] < 1002,
      'Actual physics ray must hit the pizza floor near the server spawn',
    );
    physics.removeBodies(handles);
    adapter.setInterior(0);
    assert.equal(adapter.worldRevision(), initialRevision + 2);
    assert.strictEqual(await adapter.loadCell(cell), exterior, 'Exterior cache must restore after interior exit');
    const restored = placedInstances(exterior);
    assert.ok(
      restored.every((instance) => matchesWorldArea(instance.interior, 0)),
      'Interior geometry leaked into exterior',
    );
    physics.createStaticColliders(await adapter.loadCellColliders(cell.cx, cell.cy));
    physics.step(1 / 60);
    assert.equal(
      physics.raycast([372.35, -131.65, 1002], [0, 0, -1], 5),
      null,
      'Interior floor collision survived exterior restoration',
    );
  } finally {
    physics.dispose();
  }
  const report = {
    directory,
    game,
    interior: {
      area: 5,
      cell,
      ...interiorStats,
      collisionModels: collision.length,
      collisionTriangles,
      floor,
      instances: instances.length,
    },
    limitations: ['Vehicle decode/assembly only; specialized boat or plane physics is not proven.'],
    peds,
    reads: fs.stats(),
    restoration: {
      area: adapter.interiorOf(),
      exterior: geometry(exterior),
      reusedExteriorCache: true,
      revision: adapter.worldRevision(),
    },
    vehicles,
  };
  if (option('--json')) writeFileSync(option('--json')!, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  console.log(
    'PROOF OK: newly packed peds, Mesa, boat assembly, real interior geometry/collision, and exterior restoration.',
  );
}

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);

  return index >= 0 ? process.argv[index + 1] : undefined;
}

function placedInstances(objects: readonly Object3D[]): IplInstance[] {
  const instances = new Set<IplInstance>();
  for (const object of objects)
    object.traverse((node) => {
      const group = node.userData.region as RegionMeshData | undefined;
      for (const instance of group?.instances ?? []) instances.add(instance);
    });

  return [...instances];
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
