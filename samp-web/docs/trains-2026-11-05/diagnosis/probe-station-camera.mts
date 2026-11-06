/**
 * Read-only static probe (no browser): where does the follow-camera sweep end for a driver seated in the station
 * locomotive (fixture v6: model 537 at (1717.99,-1953.72,15.10), heading +X), against the authored map collision only?
 * Run from opensa-main:  node --import tsx ../samp-web/docs/trains-2026-11-05/diagnosis/probe-station-camera.mts
 * Mirrors ground-probe-driver.mts of train-track-2026-11-03 (same loader, cell (6,-8)).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { Vfs } from '../../../../opensa-main/packages/vfs/src/vfs.ts';
import { GtaSaWorldAdapter } from '../../../../opensa-main/packages/game/src/adapters/gta-sa-world.adapter.ts';

// Dependencies are resolved from opensa-main (this folder has no node_modules).
const requireFromGame = createRequire('/Users/roman/Downloads/SA webasm/opensa-main/package.json');
const RAPIER = (await import(requireFromGame.resolve('@dimforge/rapier3d-compat'))).default;
await RAPIER.init();
const root = '/Users/roman/Downloads/SA webasm/opensa-main/static/games/original-extend-0.2.0';
const fs = new Vfs();
for (const z of readdirSync(root).filter((f) => f.endsWith('.zip'))) fs.addChunk('models' as never, z, new Uint8Array(readFileSync(join(root, z))));
const adapter = new GtaSaWorldAdapter({ cellSize: 250, fs, extraIpl: ['truthsfarm'] } as never);
await adapter.prepare();
const world = new RAPIER.World({ x: 0, y: 0, z: -9.8 });
const { Vector3, Quaternion } = await import(requireFromGame.resolve('three'));
const t = new Vector3(), q = new Quaternion(), sc = new Vector3();
for (const [cx, cy] of [[6, -8], [5, -8], [7, -8], [6, -7], [6, -9]]) {
  const models = (await adapter.loadCellColliders(cx, cy)) as unknown as Array<any>;
  for (const m of models) for (const matrix of m.transforms) {
    matrix.decompose(t, q, sc);
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(t.x, t.y, t.z).setRotation({ w: q.w, x: q.x, y: q.y, z: q.z }));
    let count = 0;
    if (m.shape.vertices.length > 0 && m.shape.indices.length > 0) { world.createCollider(RAPIER.ColliderDesc.trimesh(m.shape.vertices, m.shape.indices), body); count++; }
    for (const b of m.shape.boxes ?? []) { world.createCollider(RAPIER.ColliderDesc.cuboid((b.max[0] - b.min[0]) / 2, (b.max[1] - b.min[1]) / 2, (b.max[2] - b.min[2]) / 2).setTranslation((b.max[0] + b.min[0]) / 2, (b.max[1] + b.min[1]) / 2, (b.max[2] + b.min[2]) / 2), body); count++; }
    for (const s of m.shape.spheres ?? []) { world.createCollider(RAPIER.ColliderDesc.ball(s.radius).setTranslation(s.center[0], s.center[1], s.center[2]), body); count++; }
    if (count === 0) world.removeRigidBody(body);
  }
}
world.step();
const origin = [1717.9947509765625, -1953.715087890625, 15.099542617797852];
// Straight up from the train origin / from the pivot: where is the first overhead obstacle (platform canopy)?
for (const [dx, dy] of [[0, 0], [-3, 0], [-6.4, 0], [3, 0]]) {
  const hit = world.castRay(new RAPIER.Ray({ x: origin[0] + dx, y: origin[1] + dy, z: origin[2] + 1.2 }, { x: 0, y: 0, z: 1 }), 30, true);
  console.log(JSON.stringify({ upFrom: [dx, dy], overheadAboveOrigin: hit ? +(1.2 + hit.timeOfImpact).toFixed(2) : null }));
}
// The follow camera: pivot = origin + 1.2 up; direction back along -heading (-X) and up; distance 7, polar 1.15 rad (canvas-host config).
const polar = 1.15, dist = 7, ballRadius = 0.17;
const dir = { x: -Math.sin(polar), y: 0, z: Math.cos(polar) };
const pivot = { x: origin[0], y: origin[1], z: origin[2] + 1.2 };
const hit = world.castShape(pivot, { w: 1, x: 0, y: 0, z: 0 }, dir, new RAPIER.Ball(ballRadius), 0, dist, true);
const allowed = hit ? Math.max(0, hit.time_of_impact - 0.03) : dist;
console.log(JSON.stringify({ requested: dist, hit: hit ? +hit.time_of_impact.toFixed(3) : null, allowedDistance: +allowed.toFixed(3),
  cameraLocalBehindM: +(allowed * Math.sin(polar)).toFixed(2), cameraLocalZ: +(1.2 + allowed * Math.cos(polar)).toFixed(2),
  hullRoofZ: 2.25, insideHullFootprint: allowed * Math.sin(polar) < 9.08 && 1.2 + allowed * Math.cos(polar) < 2.25 }));
process.exit(0);
