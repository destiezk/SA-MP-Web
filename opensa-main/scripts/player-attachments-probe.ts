/** Read-only packed rig/bone gate. No server, browser or asset rebuild required.
 * node --import tsx scripts/player-attachments-probe.ts [--packed-dir PATH] [--json PATH]
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { Group, Vector3 } from 'three';

import { resolvePedBoneWorldMatrix, SAMP_PED_BONES } from '../packages/game/src/adapters/gta-sa-ped-bones';
import { buildPedModelCatalog } from '../packages/game/src/adapters/gta-sa-ped-catalog';
import { GtaSaWorldAdapter } from '../packages/game/src/adapters/gta-sa-world.adapter';
import { orientCharacter } from '../packages/game/src/character/orient-character';
import { createRemotePedRig } from '../packages/game/src/plugins/mp/ped-rig-factory';
import { openPackedProbeFs } from './lib/packed-probe-fs';

async function main(): Promise<void> {
  const fs = openPackedProbeFs(option('--packed-dir') ?? 'static/games/original-extend-0.2.0');
  const adapter = new GtaSaWorldAdapter({ cellSize: 250, fs });
  const definitions = [...buildPedModelCatalog(fs).values()];
  const clips = await adapter.loadAnimations('anim/ped.ifp');
  const scene = new Group();
  scene.rotation.x = -Math.PI / 2;
  const reports = [];
  for (const id of [120, 300]) {
    const def = definitions.find((row) => row.id === id)!;
    assert.ok(def, `Skin ${id} must be registered`);
    const loaded = await adapter.loadCharacterByModel(def.model);
    const object = orientCharacter(loaded.object, { rotation: [0, 0, 0], scale: 1 });
    object.position.set(10, 20, 30);
    scene.add(object);
    const rig = createRemotePedRig(object, { clips });
    assert.ok(rig, 'Actual packed ped must animate');
    const pose = { aiming: false, dead: false, enteringVehicle: false, seated: null, specialAction: 0, speed: 1.52 };
    rig.apply(pose, 0, 0.1);
    const bones = [...SAMP_PED_BONES.keys()].map((boneId) => {
      const matrix = resolvePedBoneWorldMatrix(object, boneId);
      assert.ok(matrix, `Skin ${id} bone ${boneId} must resolve its actual HAnim tag`);

      return {
        boneId,
        hanimId: SAMP_PED_BONES.get(boneId),
        position: new Vector3().setFromMatrixPosition(matrix).toArray(),
      };
    });
    const before = resolvePedBoneWorldMatrix(object, 5)!.toArray();
    rig.apply(pose, 250, 0.25);
    const after = rig.boneWorldMatrixOf(5)!.toArray();
    assert.ok(
      after.some((value, index) => Math.abs(value - before[index]) > 1e-4),
      'Hand basis must advance with actual ped.ifp animation',
    );
    rig.dispose();
    assert.equal(rig.boneWorldMatrixOf(5), null, 'Disposed rig must no longer expose attachment targets');
    object.removeFromParent();
    reports.push({ animatedHandAfter: after, animatedHandBefore: before, bones, id, model: def.model });
  }
  const report = { peds: reports, reads: fs.stats() };
  if (option('--json')) writeFileSync(option('--json')!, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  console.log(
    'PROOF OK: native and addon packed peds resolve all18 SA-MP HAnim bones and follow actual IFP hand animation.',
  );
}

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);

  return index >= 0 ? process.argv[index + 1] : undefined;
}

void main();
