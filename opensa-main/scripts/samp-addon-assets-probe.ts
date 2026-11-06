/** Read-only production loading gate after the preserved asset build.
 * node --import tsx scripts/samp-addon-assets-probe.ts --game original-extend --json /tmp/er6-addon-probe.json
 * Selected geometry/skin decoding is separate from browser rendering and collision acceptance.
 */
import { parseIde, parseTimedObjects } from '@opensa/renderware';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Box3, type Mesh, type MeshStandardMaterial, type Object3D } from 'three';

import { createObjectMaterialTextureLoader } from '../packages/game/src/adapters/gta-sa-object-materials';
import { buildPedModelCatalog } from '../packages/game/src/adapters/gta-sa-ped-catalog';
import { GtaSaWorldAdapter } from '../packages/game/src/adapters/gta-sa-world.adapter';
import { buildObjectModelCatalog, resolveObjectAssetName } from '../packages/game/src/server-world/object-model-loader';
import { gameArg } from './lib/game';
import { openPackedProbeFs } from './lib/packed-probe-fs';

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
  const game = gameArg('original-extend');
  const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
  const directory = option('--packed-dir') ?? join(process.cwd(), 'static/games', `${game}-${version}`);
  const fs = openPackedProbeFs(directory);
  const adapter = new GtaSaWorldAdapter({ cellSize: 250, fs });
  const catalog = buildObjectModelCatalog(fs, (text) => [...parseIde(text), ...parseTimedObjects(text)]);
  const load = adapter.objectModelLoader();
  const objects = [];
  for (const id of [18766, 19353, 19379, 19836]) {
    const entry = catalog.get(id);
    assert.equal(entry?.assetPrefix, 'samp/', `Object ${id} must resolve its addon catalog`);
    const model = await load(id);
    const stats = geometry(model);
    assert.ok(stats.vertices > 0 && stats.texturedMaterials > 0, `Object ${id} must decode textured geometry`);
    objects.push({
      ...entry,
      dff: resolveObjectAssetName(fs, entry, `${entry.modelName}.dff`),
      txd: resolveObjectAssetName(fs, entry, `${entry.txdName}.txd`),
      ...stats,
    });
  }
  const native = catalog.get(1502)!;
  assert.equal(native.assetPrefix, undefined, 'Addon registration must not replace native entries');
  const nativeStats = geometry(await load(1502));
  assert.ok(nativeStats.vertices > 0 && nativeStats.texturedMaterials > 0);
  const peds = [];
  const definitions = [...buildPedModelCatalog(fs).values()];
  for (let id = 300; id <= 311; id++) {
    const def = definitions.find((ped) => ped.id === id);
    assert.ok(def, `Missing addon skin definition ${id}`);
    const model = await adapter.loadCharacterByModel(def.model);
    const stats = geometry(model.object);
    assert.ok(
      stats.vertices > 0 && stats.texturedMaterials > 0 && (model.skeleton?.bones.length ?? 0) > 0,
      `Skin ${id} must decode textured skinned geometry without fallback`,
    );
    peds.push({ ...def, bones: model.skeleton!.bones.length, ...stats });
  }
  const materialLoader = createObjectMaterialTextureLoader(fs);
  const materials = [];
  for (const [txd, texture] of [
    ['all_walls', 'officewallsnew1'],
    ['matlights', 'emergencylights64'],
  ] as const) {
    const loaded = await materialLoader(txd, texture);
    // Names are a source-backed oracle; these entries must exist in the installed libraries.
    assert.ok(loaded, `Addon material ${txd}/${texture} must resolve`);
    materials.push({ texture: loaded.name, txd });
  }
  const report = {
    directory,
    game,
    limitations: [
      'Selected object decode only; browser pixels and collision have independent gates.',
      'Skins 1–289 absent from native IDE remain unmapped; CJ is a separate pipeline.',
    ],
    materials,
    native: { id: 1502, ...nativeStats },
    objects,
    peds,
    reads: fs.stats(),
  };
  if (option('--json')) writeFileSync(option('--json')!, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  console.log('PROOF OK: selected addon objects, all 12 additional skins, material libraries and native isolation.');
}

function option(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);

  return index >= 0 ? process.argv[index + 1] : undefined;
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
