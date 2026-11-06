/** Native asset/COL force probe. Browser seating and collision readiness are separate acceptance gates. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Quaternion, Vector3 } from 'three';

import { GtaSaWorldAdapter } from '../packages/game/src/adapters/gta-sa-world.adapter';
import { PhysicsWorld } from '../packages/game/src/physics/physics-world';
import { initRapier } from '../packages/game/src/physics/rapier';
import { vehicleBrakeForce } from '../packages/game/src/vehicle/vehicle-controls';
import { openPackedProbeFs } from './lib/packed-probe-fs';

async function main(): Promise<void> {
  const fs = openPackedProbeFs(join(process.cwd(), 'static/games/original-extend-0.2.0'));
  const adapter = new GtaSaWorldAdapter({ cellSize: 250, fs });
  await adapter.prepare();
  const terrain = (
    await Promise.all([8, 9, 10].flatMap((cx) => [-8, -7, -6].map((cy) => adapter.loadCellColliders(cx, cy))))
  ).flat();
  const rapier = await initRapier();
  const cases = [];
  const sourceAssets = [];
  const hash = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
  const hashFile = (name: string): { name: string; sha256: string } => {
    const bytes = fs.get(name);
    assert.ok(bytes, `Native source file ${name}`);

    return { name, sha256: hash(new Uint8Array(bytes)) };
  };
  for (const model of ['bmx', 'bike', 'mtbike', 'pcj600']) {
    const vehicle = await adapter.loadVehicle(model);
    const collision = vehicle.colliders?.shape;
    assert.ok(collision);
    const collisionHash = createHash('sha256')
      .update(new Uint8Array(collision.vertices.buffer))
      .update(new Uint8Array(collision.indices.buffer))
      .update(JSON.stringify({ boxes: collision.boxes, spheres: collision.spheres }))
      .digest('hex');
    sourceAssets.push({
      collision: {
        boxes: collision.boxes.length,
        physicsShapeSha256: collisionHash,
        source: 'native DFF collision plugin',
        spheres: collision.spheres.length,
        triangles: collision.indices.length / 3,
        vertices: collision.vertices.length / 3,
      },
      dff: hashFile(fs.has(`vehicles/${model}.dff`) ? `vehicles/${model}.dff` : `${model}.dff`),
      model,
      txd: hashFile(fs.has(`vehicles/${model}.txd`) ? `vehicles/${model}.txd` : `${model}.txd`),
    });
    for (const heading of [-Math.PI / 2, Math.PI / 2]) {
      const physics = new PhysicsWorld(rapier);
      physics.createStaticColliders(terrain);
      const spawned = physics.createDynamicBike(
        [2450, -1663, 14.2],
        heading,
        vehicle.colliders?.shape ?? null,
        vehicle.handling.mass,
        vehicle.wheels,
        vehicle.halfExtents,
        vehicle.handling,
      );
      const seat = vehicle.seats.frontseat?.elements;
      const seatOffset = new Vector3(-Math.abs(seat?.[12] ?? 0), seat?.[13] ?? 0, seat?.[14] ?? 0).applyQuaternion(
        new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), heading),
      );
      const rider = physics.createKinematicCapsule(
        [2450 + seatOffset.x, -1663 + seatOffset.y, 14.2 + seatOffset.z],
        0.35,
        0.6,
      );
      physics.setColliderSensor(rider.collider, true);
      physics.ignoreVehicles(rider.collider, true);
      let minUp = 1;
      for (let i = 0; i < 240; i += 1) {
        physics.setVehicleControls(
          spawned.controller,
          vehicle.wheels,
          0,
          vehicleBrakeForce(vehicle.handling, vehicle.kind) * 0.08,
          0,
        );
        physics.step(1 / 60);
        const q = physics.readBody(spawned.body).quaternion;
        minUp = Math.min(minUp, 1 - 2 * (q[0] ** 2 + q[1] ** 2));
      }
      const pose = physics.readBody(spawned.body);
      const drift = Math.hypot(pose.position[0] - 2450, pose.position[1] + 1663);
      const contacts = vehicle.wheels.filter((_, index) => spawned.controller.wheelIsInContact(index)).length;
      assert.ok(minUp > 0.95, `${model}: supported native chassis remains upright`);
      assert.ok(drift < 0.3, `${model}: idling does not propel the chassis`);
      assert.equal(contacts, 2, `${model}: both authored wheels settle on actual road COL`);
      cases.push({
        collisionReadyBeforeCreation: true,
        contacts,
        drift,
        heading,
        idleBrakeBudget: vehicleBrakeForce(vehicle.handling, vehicle.kind) * 0.08,
        mass: vehicle.handling.mass,
        minUp,
        model,
        pose,
        seatedRiderSensorPresent: true,
        turnMass: vehicle.handling.turnMass,
        velocity: physics.getLinvel(spawned.body),
      });
      physics.dispose();
    }
  }
  const result = {
    at: new Date().toISOString(),
    browserVerified: false,
    cases,
    files: fs.stats(),
    manifestSha256: hash(
      new Uint8Array(readFileSync(join(process.cwd(), 'static/games/original-extend-0.2.0/manifest.json'))),
    ),
    scope:
      'Native BMX/race bike/MTB/PCJ600 authored COL and settings, both road headings, four-second gravity landing and idle balance with a seated rider sensor capsule at the native seat. Actual map COL is installed before creating the chassis; suspension queries exclude sensors.',
    settings: [hashFile('data/handling.cfg'), hashFile('data/vehicles.ide')],
    sourceAssets,
  };
  const index = process.argv.indexOf('--json');
  if (index >= 0 && process.argv[index + 1]) writeFileSync(process.argv[index + 1], JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
}
void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
