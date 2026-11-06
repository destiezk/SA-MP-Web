/** Production native object decoding and authored COL gate; browser acceptance is separate.
 * node --import tsx scripts/native-objects-probe.ts --json /tmp/native-objects-packed.json
 * Before a build, --source probes the supplied game-src/original-extend installation instead.
 */
import { parseIde, parseTimedObjects } from '@opensa/renderware';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Box3, type Mesh, type MeshStandardMaterial, type Object3D } from 'three';

import type { ColliderShape } from '../packages/game/src/interfaces/collider.interface';

import { GtaSaWorldAdapter } from '../packages/game/src/adapters/gta-sa-world.adapter';
import { PhysicsWorld } from '../packages/game/src/physics/physics-world';
import { initRapier } from '../packages/game/src/physics/rapier';
import { buildObjectModelCatalog, resolveObjectAssetName } from '../packages/game/src/server-world/object-model-loader';
import { gameArg, gameDir } from './lib/game';
import { openPackedProbeFs } from './lib/packed-probe-fs';
import { openSampAssetSource } from './lib/samp-asset-source';

function geometry(object: Object3D): {
  bounds: number[][];
  meshes: number;
  texturedMaterials: number;
  vertices: number;
} {
  let meshes = 0;
  let vertices = 0;
  let texturedMaterials = 0;
  object.traverse((node) => {
    const mesh = node as Mesh;
    if (!mesh.isMesh) return;
    meshes++;
    vertices += mesh.geometry.getAttribute('position')?.count ?? 0;
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material])
      if ((material as MeshStandardMaterial).map) texturedMaterials++;
  });
  const bounds = new Box3().setFromObject(object);

  return { bounds: [bounds.min.toArray(), bounds.max.toArray()], meshes, texturedMaterials, vertices };
}

async function main(): Promise<void> {
  if (process.argv.includes('--help')) {
    console.log(
      'node --import tsx scripts/native-objects-probe.ts [--game original-extend] [--packed-dir PATH] [--source] [--ids 3095,3055,1502] [--json PATH]',
    );

    return;
  }
  const game = gameArg('original-extend');
  const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
  const sourceMode = process.argv.includes('--source');
  const directory = sourceMode
    ? gameDir(game)
    : (option('--packed-dir') ?? join(process.cwd(), 'static/games', `${game}-${version}`));
  const packed = sourceMode ? null : openPackedProbeFs(directory);
  const source = sourceMode ? openSampAssetSource(directory) : null;
  const fs = packed ?? {
    ...source!,
    has: (name: string): boolean => source!.names.includes(name),
    names: [...source!.names],
  };
  const ids = (option('--ids') ?? '3095,3055,1502').split(',').map(Number);
  assert.ok(
    ids.length <= 20 && ids.every((id) => Number.isInteger(id) && id >= 0),
    'Supply at most 20 numeric model IDs',
  );
  const adapter = new GtaSaWorldAdapter({ cellSize: 250, fs });
  const catalog = buildObjectModelCatalog(fs, (text) => [...parseIde(text), ...parseTimedObjects(text)]);
  const load = adapter.objectModelLoader();
  const loadCollision = adapter.objectCollisionLoader();
  const physics = new PhysicsWorld(await initRapier());
  const objects = [];
  let platform: null | ReturnType<typeof verifyPlatform> = null;
  try {
    for (const id of ids) {
      const entry = catalog.get(id);
      assert.ok(entry && !entry.assetPrefix, `Object ${id} must retain its native catalog entry`);
      const first = await load(id);
      const second = await load(id);
      assert.notEqual(first, second, 'Each server object receives its own wrapper');
      const stats = geometry(first);
      assert.ok(stats.vertices > 0 && stats.texturedMaterials > 0, `Object ${id} must decode textured geometry`);
      const col = await loadCollision(id);
      assert.ok(col, `Selected native object ${id} must have actual authored COL`);
      const files = [`${entry.modelName}.dff`, `${entry.txdName}.txd`].map((filename) => {
        const name = resolveObjectAssetName(fs, entry, filename);
        const bytes = fs.get(name);
        assert.ok(bytes);

        return { bytes: bytes.byteLength, name, sha256: createHash('sha256').update(Buffer.from(bytes)).digest('hex') };
      });
      const body = physics.createKinematicObjectCollider(col.shape, [2565, -1675, 35], [0, 0, 0, 1]);
      assert.notEqual(body, null, `Authored COL ${id} must create a usable body`);
      physics.step(1 / 60);
      const collision = {
        boxes: col.shape.boxes,
        spheres: col.shape.spheres,
        triangles: col.shape.indices.length / 3,
        vertices: col.shape.vertices.length / 3,
      };
      const wallRay = id === 3055 ? physics.raycast([2565, -1678, 35], [0, 1, 0], 6) : null;
      if (id === 3055) {
        assert.ok(wallRay && Math.abs(wallRay.point[1] - (-1675 + collision.boxes[0].min[1])) < 0.001);
      }
      if (id === 3095) platform = verifyPlatform(physics, body!, col.shape);
      else physics.removeBodies([body!]);
      objects.push({ ...entry, ...stats, browserVerified: false, collision, files, renderDecoded: true, wallRay });
    }
    assert.equal(catalog.has(999999), false);
    await assert.rejects(load(999999), /not defined/);
    assert.equal(await loadCollision(999999), null);
    const report = {
      directory,
      game,
      limitations: [
        'Selected model decoding and isolated physical support only; live server rendering and gameplay have independent proofs.',
        'Catalog and packed dependency availability do not establish every native model renders or has collision.',
      ],
      mode: sourceMode ? 'source-production-loader' : 'packed-production-loader',
      objects,
      platform,
      reads: packed?.stats() ?? null,
      rejectedUnknownId: 999999,
    };
    if (option('--json')) writeFileSync(option('--json')!, `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
    console.log(
      'PROOF OK: selected native object clones, textured geometry, authored COL, model3095 support/removal and unknown-ID refusal.',
    );
  } finally {
    physics.dispose();
  }
}

function option(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index >= 0) assert.ok(process.argv[index + 1], `Missing value for ${flag}`);

  return index >= 0 ? process.argv[index + 1] : undefined;
}

function verifyPlatform(
  physics: PhysicsWorld,
  body: number,
  shape: ColliderShape,
): {
  center: number[];
  floorZ: number;
  grounded: boolean;
  removedRay: null | { point: number[]; toi: number };
} {
  assert.equal(shape.boxes.length, 1);
  assert.equal(shape.spheres.length + shape.indices.length / 3, 0);
  const floorZ = 35 + shape.boxes[0].max[2];
  assert.ok(Math.abs(floorZ - 35.55536550283432) < 0.00001, '3095 retains its authored flat box dimensions');
  const ray = physics.raycast([2565, -1675, floorZ + 3], [0, 0, -1], 10);
  assert.ok(ray && Math.abs(ray.point[2] - floorZ) < 0.001);
  const capsule = physics.createKinematicCapsule([2565, -1675, floorZ + 2], 0.3, 0.6);
  const controller = physics.createCharacterController();
  let grounded = false;
  for (let step = 0; step < 180; step++) {
    grounded = physics.moveCharacter(controller, capsule.body, capsule.collider, [0, 0, -0.05]).grounded;
    physics.step(1 / 60);
  }
  const center = physics.readBody(capsule.body).position;
  assert.ok(grounded && Math.abs(center[2] - (floorZ + 0.92)) < 0.01);
  physics.removeBodies([body]);
  physics.step(1 / 60);
  const removedRay = physics.raycast([2565, -1675, floorZ + 3], [0, 0, -1], 10, capsule.body);
  assert.equal(removedRay, null, 'Removing the object leaves no substitute floor');
  physics.removeBodies([capsule.body]);

  return { center, floorZ, grounded, removedRay };
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
