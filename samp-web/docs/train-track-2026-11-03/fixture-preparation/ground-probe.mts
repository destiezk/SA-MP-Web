import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import RAPIER from '@dimforge/rapier3d-compat';
import { Vfs } from './packages/vfs/src/vfs.ts';
import { GtaSaWorldAdapter } from './packages/game/src/adapters/gta-sa-world.adapter.ts';

await RAPIER.init();
const root = '/Users/roman/Downloads/SA webasm/opensa-main/static/games/original-extend-0.2.0';
const fs = new Vfs();
for (const z of readdirSync(root).filter((f) => f.endsWith('.zip'))) {
  fs.addChunk('models' as never, z, new Uint8Array(readFileSync(join(root, z))));
}
const adapter = new GtaSaWorldAdapter({ cellSize: 250, fs, extraIpl: ['truthsfarm'] } as never);
await adapter.prepare();
const world = new RAPIER.World({ x: 0, y: 0, z: -9.8 });
const models = (await adapter.loadCellColliders(6, -8)) as unknown as Array<{
  name: string; shape: { vertices: Float32Array; indices: Uint32Array; boxes?: Array<{ min: number[]; max: number[] }>; spheres?: Array<{ center: number[]; radius: number }> };
  transforms: Array<{ elements: number[] }>;
}>;
const { Vector3, Quaternion } = await import('three');
const t = new Vector3(); const q = new Quaternion(); const sc = new Vector3();
for (const m of models) {
  for (const matrix of m.transforms) {
    matrix.decompose(t, q, sc);
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(t.x, t.y, t.z).setRotation({ w: q.w, x: q.x, y: q.y, z: q.z }));
    let count = 0;
    if (m.shape.vertices.length > 0 && m.shape.indices.length > 0) { world.createCollider(RAPIER.ColliderDesc.trimesh(m.shape.vertices, m.shape.indices), body); count++; }
    for (const b of m.shape.boxes ?? []) {
      world.createCollider(RAPIER.ColliderDesc.cuboid((b.max[0]-b.min[0])/2, (b.max[1]-b.min[1])/2, (b.max[2]-b.min[2])/2).setTranslation((b.max[0]+b.min[0])/2, (b.max[1]+b.min[1])/2, (b.max[2]+b.min[2])/2), body); count++;
    }
    for (const sp of m.shape.spheres ?? []) { world.createCollider(RAPIER.ColliderDesc.ball(sp.radius).setTranslation(sp.center[0], sp.center[1], sp.center[2]), body); count++; }
    if (count === 0) world.removeRigidBody(body);
  }
}
world.step();
const ray = (x: number, y: number, z: number, reach: number): number | null => {
  const h = world.castRay(new RAPIER.Ray({ x, y, z }, { x: 0, y: 0, z: -1 }), reach, true);
  return h ? h.timeOfImpact : null;
};
for (const [x,y] of [[1710,-1965],[1710,-1942],[1705,-1965],[1705,-1942],[1711,-1953.75]]) {
 const toi=ray(x,y,40,80);const floor=toi===null?null:40-toi;const above=floor===null?null:ray(x,y,floor+2.2,1.6);
 console.log(JSON.stringify({x,y,floor,clear:above===null}));
}
process.exit(0);
