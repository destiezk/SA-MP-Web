/** Read-only native terrain regression; requires the existing packed build and local GTA installation.
 * node --import tsx scripts/native-terrain-probe.ts [--packed-dir PATH] [--source-dir PATH] [--json PATH]
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Matrix4, Ray, Vector3 } from 'three';

import { GtaSaWorldAdapter } from '../packages/game/src/adapters/gta-sa-world.adapter';
import { PhysicsWorld } from '../packages/game/src/physics/physics-world';
import { initRapier } from '../packages/game/src/physics/rapier';
import { cellsWithin } from '../packages/game/src/streaming/grid';
import { buildCollisionIndex, parseColLibrary, parseDff, resolveMap } from '../packages/renderware/src';
import { bindColliders } from '../packages/renderware/src/collision/build-colliders';
import { buildClumpParts } from '../packages/renderware/src/three/build-clump';
import { openPackedProbeFs } from './lib/packed-probe-fs';

const ORIGINAL: [number, number, number] = [2536, -1681, 13.4];
const VALID: [number, number, number] = [2536, -1692, 14.2];
const MODELS = ['lae2_landhub04', 'sweetshou1_lae2'];

async function main(): Promise<void> {
  if (process.argv.includes('--help')) {
    console.log(
      'node --import tsx scripts/native-terrain-probe.ts [--packed-dir PATH] [--source-dir PATH] [--json PATH]',
    );

    return;
  }
  const packedDirectory = option('--packed-dir') ?? 'static/games/original-extend-0.2.0';
  const sourceDirectory = option('--source-dir') ?? '../GTA San Andreas';
  const fs = openPackedProbeFs(packedDirectory);
  const defs = resolveMap(fs);
  const index = buildCollisionIndex(fs);
  const placementFiles = fs.names.filter((name) => /^lae2_stream\d+\.ipl$/.test(name));
  const dependencies = ['lae2_4.col', ...MODELS.map((name) => `${name}.dff`), ...placementFiles];
  const source = sourceEntries(join(sourceDirectory, 'models/gta3.img'), dependencies);
  const hashes = dependencies.map((name) => {
    const packed = fs.get(name);
    assert.ok(packed, `Packed build must contain ${name}`);
    assert.ok(Buffer.from(packed).equals(source.get(name)!), `Packed ${name} must match actual GTA source bytes`);

    return { bytes: packed.byteLength, name, sha256: createHash('sha256').update(Buffer.from(packed)).digest('hex') };
  });
  const authored = parseColLibrary(fs.get('lae2_4.col')!);
  const modelReports = MODELS.map((name) => {
    const model = authored.find((row) => row.name.toLowerCase() === name);
    assert.ok(model);
    assert.equal(model.version, 3, 'This regression encounters authored COL3, not unsupported COL1');
    const placements = defs.instances.filter((row) => defs.catalog.get(row.id)?.modelName.toLowerCase() === name);
    assert.equal(placements.length, 1);
    const region = bindColliders(index, new Map([[name, placements]]))[0];
    assert.ok(region);
    const transform = region.transforms[0];

    return {
      boxes: model.boxes.length,
      colBounds: model.bounds,
      id: placements[0].id,
      name,
      position: placements[0].position,
      triangles: model.faces.length,
      version: model.version,
      visualOriginalHits: visualHits(fs.get(`${name}.dff`)!, transform, [2536, -1681, 30]),
      visualValidHits: visualHits(fs.get(`${name}.dff`)!, transform, [2536, -1692, 30]),
    };
  });
  assert.deepEqual(modelReports[0].visualOriginalHits, [], 'Actual visual terrain also has a house-footprint hole');
  assert.equal(modelReports[0].visualValidHits.length, 1);
  assert.ok(Math.abs(modelReports[0].visualValidHits[0] - 12.874263) < 0.02);
  assert.ok(modelReports[1].visualOriginalHits.some((z) => Math.abs(z - 18.856866) < 0.002));
  const adapter = new GtaSaWorldAdapter({ cellSize: 250, fs, procObjDensityOf: (): number => 0 });
  await adapter.prepare();
  const physics = new PhysicsWorld(await initRapier());
  try {
    // Match the four neighboring cells used by the live character's collision stream.
    const cells = [];
    for (const [cx, cy] of cellsWithin(VALID, 150, adapter.cellSize)) {
      const models = await adapter.loadCellColliders(cx, cy);
      cells.push({ bodies: physics.createStaticColliders(models).length, cx, cy, models: models.length });
    }
    physics.step(1 / 60);
    const originalLow = physics.raycast(ORIGINAL, [0, 0, -1], 100);
    const originalRoof = physics.raycast([2536, -1681, 30], [0, 0, -1], 100);
    const falling = physics.createKinematicCapsule(ORIGINAL, 0.3, 0.6);
    const fallController = physics.createCharacterController();
    let fallSpeed = 0;
    for (let step = 0; step < 120; step++) {
      fallSpeed -= 9.81 / 60;
      physics.moveCharacter(fallController, falling.body, falling.collider, [0, 0, fallSpeed / 60]);
      physics.step(1 / 60);
    }
    const fallenCenter = physics.readBody(falling.body).position;
    assert.ok(fallenCenter[2] < 0, 'Authored empty footprint physically reproduces the invalid teleport fall');
    physics.removeBodies([falling.body]);
    const capsule = physics.createKinematicCapsule(VALID, 0.3, 0.6);
    const controller = physics.createCharacterController();
    let grounded = false;
    for (let step = 0; step < 240; step++) {
      grounded = physics.moveCharacter(controller, capsule.body, capsule.collider, [0, 0, -0.05]).grounded;
      physics.step(1 / 60);
    }
    const standingCenter = physics.readBody(capsule.body).position;

    const validGround = physics.raycast(standingCenter, [0, 0, -1], 100, capsule.body);
    const nearbyGround = physics.raycast([2495, -1675, 14], [0, 0, -1], 100);
    // A teleport beneath this house roof must not invent an unauthored floor.
    assert.equal(originalLow, null);
    assert.ok(originalRoof);
    assert.ok(Math.abs(originalRoof.point[2] - 18.9375) < 0.002);
    assert.equal(grounded, true);
    assert.ok(Math.abs(standingCenter[2] - 13.797) < 0.01);
    assert.ok(validGround);
    assert.ok(Math.abs(validGround.point[2] - 12.874263) < 0.002, JSON.stringify({ cells, modelReports, validGround }));
    assert.ok(nearbyGround);
    assert.ok(Math.abs(nearbyGround.point[2] - 12.34375) < 0.002);
    assert.ok(VALID[2] - validGround.point[2] > 0.9, 'Replacement teleport starts its capsule above authored ground');
    const report = {
      cells,
      hashes,
      models: modelReports,
      nearbyGround,
      original: { fallenCenter, lowRay: originalLow, position: ORIGINAL, roofRay: originalRoof },
      reads: fs.stats(),
      replacement: { grounded, groundRay: validGround, position: VALID, standingCenter },
    };
    if (option('--json')) writeFileSync(option('--json')!, `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
    console.log('PROOF OK: source-identical COL3 preserves the house-footprint hole and real nearby terrain support.');
  } finally {
    physics.dispose();
  }
}

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index >= 0) assert.ok(process.argv[index + 1], `Missing value for ${name}`);

  return index >= 0 ? process.argv[index + 1] : undefined;
}

function sourceEntries(path: string, names: readonly string[]): Map<string, Buffer> {
  const fd = openSync(path, 'r');
  try {
    const header = Buffer.alloc(8);
    assert.equal(readSync(fd, header, 0, 8, 0), 8);
    assert.equal(header.toString('ascii', 0, 4), 'VER2');
    const directory = Buffer.alloc(header.readUInt32LE(4) * 32);
    assert.equal(readSync(fd, directory, 0, directory.length, 8), directory.length);
    const entries = new Map<string, Buffer>();
    for (let offset = 0; offset < directory.length; offset += 32) {
      const name = directory
        .toString('ascii', offset + 8, offset + 32)
        .split('\0')[0]
        .toLowerCase();
      if (!names.includes(name)) continue;
      const sectors = directory.readUInt16LE(offset + 6) || directory.readUInt16LE(offset + 4);
      const bytes = Buffer.alloc(sectors * 2048);
      assert.equal(readSync(fd, bytes, 0, bytes.length, directory.readUInt32LE(offset) * 2048), bytes.length);
      entries.set(name, bytes);
    }
    for (const name of names) assert.ok(entries.has(name), `Source archive must contain ${name}`);

    return entries;
  } finally {
    closeSync(fd);
  }
}

function visualHits(buffer: ArrayBuffer, transform: Matrix4, origin: [number, number, number]): number[] {
  const parts = buildClumpParts(parseDff(buffer));
  const ray = new Ray(new Vector3(...origin), new Vector3(0, 0, -1));
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  const point = new Vector3();
  const hits: number[] = [];
  for (const part of parts) {
    const position = part.geometry.getAttribute('position');
    const indices = part.geometry.getIndex();
    assert.ok(indices);
    for (let offset = 0; offset < indices.count; offset += 3) {
      a.fromBufferAttribute(position, indices.getX(offset)).applyMatrix4(transform);
      b.fromBufferAttribute(position, indices.getX(offset + 1)).applyMatrix4(transform);
      c.fromBufferAttribute(position, indices.getX(offset + 2)).applyMatrix4(transform);
      if (ray.intersectTriangle(a, b, c, false, point)) hits.push(point.z);
    }
    part.geometry.dispose();
    part.material.dispose();
  }

  return [...new Set(hits.map((z) => Number(z.toFixed(6))))].sort((a, b) => a - b);
}

void main();
