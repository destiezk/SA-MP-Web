/** Native normal-body CJ source/packed production-loader gate; no server or asset rebuild.
 * node --import tsx scripts/cj-model-probe.ts [--packed] [--source-dir PATH] [--packed-dir PATH] [--json PATH]
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Box3, SkinnedMesh, Vector3 } from 'three';

import { selectNormalCjClump } from '../packages/game/src/adapters/gta-sa-cj-geometry';
import { disposeDefaultCjModel, loadDefaultCjModel } from '../packages/game/src/adapters/gta-sa-cj-loader';
import { resolvePedBoneWorldMatrix, SAMP_PED_BONES } from '../packages/game/src/adapters/gta-sa-ped-bones';
import { createRemotePedRig } from '../packages/game/src/plugins/mp/ped-rig-factory';
import { buildAnimationClip, openArchive, parseIfp } from '../packages/renderware/src';
import { planCjAssets } from './game-build/cj-profile';
import { openPackedProbeFs } from './lib/packed-probe-fs';
import { openSampAssetSource } from './lib/samp-asset-source';

async function main(): Promise<void> {
  if (process.argv.includes('--help')) {
    console.log(
      'node --import tsx scripts/cj-model-probe.ts [--packed] [--source-dir PATH] [--packed-dir PATH] [--json PATH]',
    );

    return;
  }
  const sourceDirectory = value('--source-dir') ?? 'game-src/original-extend';
  const native = openSampAssetSource(sourceDirectory);
  const player = openArchive(readFileSync(join(sourceDirectory, 'models/player.img')));
  const plan = planCjAssets(native, player);
  assert.deepEqual(plan.missing, []);
  const files = new Map(plan.entries.map((entry) => [entry.name, entry.bytes]));
  const packed = process.argv.includes('--packed')
    ? openPackedProbeFs(value('--packed-dir') ?? 'static/games/original-extend-0.2.0')
    : null;
  const fs = packed ?? { get: (name: string): ArrayBuffer | null => files.get(name) ?? null };
  const assets = plan.entries.map(({ bytes, name }) => {
    if (packed)
      assert.ok(Buffer.from(packed.get(name)!).equals(Buffer.from(bytes)), `Packed ${name} must match source`);

    return { bytes: bytes.byteLength, name, sha256: createHash('sha256').update(Buffer.from(bytes)).digest('hex') };
  });
  const model = await loadDefaultCjModel(fs);
  assert.ok(model.skeleton);
  assert.equal(model.skeleton.bones.length, 32);
  const baseSkin = selectNormalCjClump(files.get('cj/player.dff')!).geometries[0].skin!;
  for (let index = 0; index < 32; index++) {
    const expected = Array.from(baseSkin.inverseBindMatrices.slice(index * 16, (index + 1) * 16));
    expected[3] = 0;
    expected[7] = 0;
    expected[11] = 0;
    expected[15] = 1;
    assert.deepEqual(
      model.skeleton.boneInverses[index].toArray(),
      expected,
      'Sharing parts must preserve authoritative base inverse binds',
    );
  }
  const meshes: SkinnedMesh[] = [];
  model.object.traverse((node) => {
    if (node instanceof SkinnedMesh) meshes.push(node as SkinnedMesh);
  });
  assert.equal(meshes.length, 5);
  assert.ok(meshes.every((mesh) => mesh.skeleton === model.skeleton));
  const animationBytes = native.get('anim/ped.ifp');
  assert.ok(animationBytes);
  const clips = new Map(
    parseIfp(animationBytes).map((animation) => [animation.name.toLowerCase(), buildAnimationClip(animation)]),
  );
  const rig = createRemotePedRig(model.object, { clips });
  assert.ok(rig);
  const pose = { aiming: false, dead: false, enteringVehicle: false, seated: null, specialAction: 0, speed: 1.52 };
  rig.apply(pose, 0, 0.1);
  const before = resolvePedBoneWorldMatrix(model.object, 5)!.toArray();
  rig.apply(pose, 250, 0.25);
  const after = resolvePedBoneWorldMatrix(model.object, 5)!.toArray();
  assert.ok(after.some((number, index) => Math.abs(number - before[index]) > 1e-4));
  for (const boneId of SAMP_PED_BONES.keys()) assert.ok(resolvePedBoneWorldMatrix(model.object, boneId));
  model.object.updateMatrixWorld(true);
  const bounds = new Box3();
  const parts = meshes.map((mesh) => {
    mesh.computeBoundingBox();
    const box = mesh.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
    assert.ok([...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite));
    bounds.union(box);
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const mapped = materials.map((material) => ('map' in material ? material.map : null));
    assert.ok(mapped.every(Boolean));

    return {
      bounds: { max: box.max.toArray(), min: box.min.toArray() },
      name: mesh.parent?.name,
      vertices: mesh.geometry.getAttribute('position').count,
    };
  });
  const size = bounds.getSize(new Vector3());
  assert.ok(size.z > 1.5 && size.z < 2.5, `Actual animated CJ height must be human-sized: ${size.z}`);
  const other = await loadDefaultCjModel(fs);
  assert.notEqual(other.skeleton, model.skeleton);
  rig.dispose();
  disposeDefaultCjModel(model);
  disposeDefaultCjModel(model);
  assert.equal(other.object.userData.nativeCj, true);
  disposeDefaultCjModel(other);
  const report = {
    assets,
    body: 'normal',
    boneCount: model.skeleton.bones.length,
    handAfter: after,
    handBefore: before,
    outfit: ['vest', 'head', 'hands', 'jeans', 'sneaker'],
    parts,
    profile: plan.profile,
    source: packed ? 'packed-source-identical' : 'source',
  };
  if (value('--json')) writeFileSync(value('--json')!, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  console.log(
    'PROOF OK: native CJ normal parts share the real 32-bone player skeleton, textured geometry and animated HAnim targets.',
  );
}

function value(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);

  return index < 0 ? undefined : process.argv[index + 1];
}

void main();
