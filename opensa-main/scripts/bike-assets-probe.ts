import { parseVehicleDefs } from '@opensa/renderware';
/** Production asset decode gate. Browser driving/server verification is separate. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Mesh, type MeshStandardMaterial } from 'three';

import { GtaSaWorldAdapter } from '../packages/game/src/adapters/gta-sa-world.adapter';
import { openPackedProbeFs } from './lib/packed-probe-fs';

async function main(): Promise<void> {
  const packed = openPackedProbeFs(join(process.cwd(), 'static/games/original-extend-0.2.0'));
  const definitions = parseVehicleDefs(packed.getText('data/vehicles.ide')!);
  const adapter = new GtaSaWorldAdapter({ cellSize: 250, fs: packed });
  const rows = [];
  for (const definition of definitions.values()) {
    if (definition.type !== 'bike' && definition.type !== 'bmx') continue;
    const vehicle = await adapter.loadVehicle(definition.model);
    assert.equal(vehicle.wheels.length, 2, `${definition.model}: exactly two actual wheels`);
    assert.equal(vehicle.wheels.filter((wheel) => wheel.front).length, 1);
    assert.ok(vehicle.wheels.every((wheel) => wheel.radius > 0.1 && wheel.radius < 0.8));
    assert.ok(vehicle.handling.bike, `${definition.model}: native bike settings`);
    assert.ok(
      vehicle.colliders &&
        (vehicle.colliders.shape.vertices.length > 0 ||
          vehicle.colliders.shape.spheres.length > 0 ||
          vehicle.colliders.shape.boxes.length > 0),
    );
    let vertices = 0;
    let textured = 0;
    vehicle.object.traverse((object) => {
      const mesh = object as Mesh;
      if (!mesh.isMesh) return;
      vertices += mesh.geometry.getAttribute('position')?.count ?? 0;
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if ((material as MeshStandardMaterial).map) textured++;
      }
    });
    assert.ok(vertices > 0 && textured > 0);
    const before = vehicle.object.getObjectByName('wheel_front_spin')!.quaternion.clone();
    vehicle.rig.setSpeed(5);
    vehicle.rig.setSteer(0.2);
    vehicle.rig.update(0.1);
    assert.ok(before.angleTo(vehicle.object.getObjectByName('wheel_front_spin')!.quaternion) > 0.1);
    rows.push({
      animatedWheels: true,
      browserVerified: false,
      decoded: true,
      files: [`${definition.model}.dff`, `${definition.txd}.txd`].map((name) => ({
        name,
        sha256: createHash('sha256')
          .update(new Uint8Array(packed.get(name)!))
          .digest('hex'),
      })),
      handling: vehicle.handling,
      handlingId: definition.handlingId,
      id: definition.id,
      kind: vehicle.kind,
      model: definition.model,
      texturedMaterials: textured,
      vertices,
      wheels: vehicle.wheels,
    });
  }
  assert.equal(rows.length, 13);
  const result = { at: new Date().toISOString(), fs: packed.stats(), models: rows.length, rows };
  const jsonIndex = process.argv.indexOf('--json');
  if (jsonIndex >= 0 && process.argv[jsonIndex + 1])
    writeFileSync(process.argv[jsonIndex + 1], JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
}
void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
