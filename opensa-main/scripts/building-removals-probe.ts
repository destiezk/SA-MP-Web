/** Actual packed native geometry + Rapier proof, without a browser or asset rebuild.
 * node --import tsx scripts/building-removals-probe.ts [--packed-dir PATH] [--json PATH]
 */
import type { IplInstance, RegionMeshData } from '@opensa/renderware';
import type { Object3D } from 'three';

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';

import { GtaSaWorldAdapter } from '../packages/game/src/adapters/gta-sa-world.adapter';
import { PhysicsWorld } from '../packages/game/src/physics/physics-world';
import { initRapier } from '../packages/game/src/physics/rapier';
import { openPackedProbeFs } from './lib/packed-probe-fs';

const TARGET: [number, number, number] = [2491.8984375, -1688.1015625, 13.28125];
const NEIGHBOR: [number, number, number] = [2487.3984375, -1688.1015625, 13.28125];
const CELL = { cx: 9, cy: -7, lod: false };

function contains(objects: readonly Object3D[], position: readonly number[]): boolean {
  let found = false;
  for (const object of objects)
    object.traverse((node) => {
      const region = node.userData.region as RegionMeshData | undefined;
      if (
        region?.instances.some(
          (instance: IplInstance) =>
            instance.id === 1410 && instance.position.every((value, index) => value === position[index]),
        )
      )
        found = true;
    });

  return found;
}

async function main(): Promise<void> {
  const fs = openPackedProbeFs(option('--packed-dir') ?? 'static/games/original-extend-0.2.0');
  const adapter = new GtaSaWorldAdapter({ cellSize: 250, fs });
  await adapter.prepare();
  const physics = new PhysicsWorld(await initRapier());
  let handles: number[] = [];
  async function stage(): Promise<{
    neighbor: ReturnType<PhysicsWorld['raycast']>;
    target: ReturnType<PhysicsWorld['raycast']>;
  }> {
    physics.removeBodies(handles);
    handles = physics.createStaticColliders(await adapter.loadCellColliders(CELL.cx, CELL.cy));
    physics.step(1 / 60);

    return {
      neighbor: physics.raycast([NEIGHBOR[0], NEIGHBOR[1] + 2, 13.5], [0, -1, 0], 3),
      target: physics.raycast([TARGET[0], TARGET[1] + 2, 13.5], [0, -1, 0], 3),
    };
  }
  try {
    const beforeMeshes = await adapter.loadCell(CELL);
    assert.ok(contains(beforeMeshes, TARGET));
    assert.ok(contains(beforeMeshes, NEIGHBOR));
    const before = await stage();
    assert.ok(before.target && before.neighbor, 'Both actual fence boxes must block the ray');
    adapter.removeBuilding(1410, TARGET, 0.1);
    const removedMeshes = await adapter.loadCell(CELL);
    assert.ok(!contains(removedMeshes, TARGET), 'Removed placement must disappear from merged map instances');
    assert.ok(contains(removedMeshes, NEIGHBOR), 'Same-model neighbor must remain visible');
    const removed = await stage();
    assert.equal(removed.target, null, 'Fence collision must disappear with its geometry');
    assert.ok(removed.neighbor, 'Neighbor collision must remain');
    adapter.setInterior(5);
    adapter.setInterior(0);
    assert.ok(!contains(await adapter.loadCell(CELL), TARGET), 'Removal persists after area/cell revisit');
    adapter.resetBuildingRemovals();
    assert.ok(contains(await adapter.loadCell(CELL), TARGET), 'Disconnect/reset restores native geometry');
    const restored = await stage();
    assert.ok(restored.target && restored.neighbor, 'Disconnect/reset restores native collision');
    const report = {
      before,
      cell: CELL,
      modelId: 1410,
      neighbor: NEIGHBOR,
      reads: fs.stats(),
      removed,
      restored,
      revision: adapter.worldRevision(),
      target: TARGET,
    };
    if (option('--json')) writeFileSync(option('--json')!, `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
    console.log(
      'PROOF OK: packed native fence geometry and real Rapier collision removal, neighbor isolation, area persistence and reset.',
    );
  } finally {
    physics.dispose();
  }
}

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);

  return index >= 0 ? process.argv[index + 1] : undefined;
}

void main();
