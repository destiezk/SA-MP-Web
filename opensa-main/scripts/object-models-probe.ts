/**
 * Real-file object-model probe (M5 item 6: real object models for server objects). Drives the
 * production loader (`packages/game/src/server-world/object-model-loader.ts`) against REAL game data
 * in Node — the IDE catalog from `game-src/<game>/data/**.ide` and dff/txd from the stock model
 * archives (`models/gta3.img` + `gta_int.img`, the merge the build uses). Prints, per probed SA-MP
 * object ModelID: the packed .ide that defines it, the model/txd names, and the built geometry
 * (verts / tris / bounding size) — plus one deliberately NOT-packed id to demonstrate the clean
 * rejection (in-game the fallback box would simply stay). Exits non-zero only on structural
 * errors (a real id failing to resolve, or the missing id resolving).
 *
 * Usage: npx tsx scripts/object-models-probe.ts [--game original-extend]
 */
import { buildClump, buildTextureMap, parseDff, parseIde, parseTimedObjects, parseTxd } from '@opensa/renderware';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Box3, type Object3D, Vector3 } from 'three';

import {
  buildObjectModelCatalog,
  createObjectModelLoader,
  type ObjectModelCodecs,
  type ObjectModelDef,
  type ObjectModelSources,
} from '../packages/game/src/server-world/object-model-loader';
import { gameArg, gameDir, openGameArchive } from './lib/game';

/** Real ids from the variant's data: the tollgate barrier (barriers.ide), a box pile (dynamic2.ide),
 *  an interior bed (props.ide — gta_int.img territory) and an LA stormdrain piece (LAe2.ide). */
const PROBE_IDS = [968, 1431, 1700, 17500] as const;

/** An SA-MP-era id vanilla data never defines — must stay a clean rejection. */
const NOT_PACKED_ID = 19083;

/** Verts/tris/meshes + the bounding size (native Z-up GTA units) of a built model. */
function geometryStats(model: Object3D): { bounds: string; meshes: number; tris: number; verts: number } {
  let meshes = 0;
  let tris = 0;
  let verts = 0;
  model.traverse((child) => {
    const geometry = (
      child as { geometry?: { attributes: { position?: { count: number } }; index?: { count: number } } }
    ).geometry;
    if (!geometry) {
      return;
    }
    meshes += 1;
    verts += geometry.attributes.position?.count ?? 0;
    tris += (geometry.index?.count ?? geometry.attributes.position?.count ?? 0) / 3;
  });
  const size = new Box3().setFromObject(model).getSize(new Vector3());

  return { bounds: `${size.x.toFixed(1)}x${size.y.toFixed(1)}x${size.z.toFixed(1)}`, meshes, tris, verts };
}

/** Every `.ide` under `data/`, as packed keys (`data/maps/la/lae2.ide`, lowercased). */
function ideNames(dataDir: string, prefix = 'data'): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dataDir, { withFileTypes: true })) {
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      out.push(...ideNames(join(dataDir, entry.name), rel));
    } else if (entry.name.toLowerCase().endsWith('.ide')) {
      out.push(rel.toLowerCase());
    }
  }

  return out;
}

async function main(): Promise<void> {
  const game = gameArg('original-extend');
  const root = gameDir(game);
  const ides = ideNames(join(root, 'data'));
  const ideSet = new Set(ides);
  const archive = openGameArchive(game);
  const sources: ObjectModelSources = {
    get: (name: string): ArrayBuffer | null => archive.get(name),
    getText: (name: string): null | string => (ideSet.has(name) ? readFileSync(join(root, name), 'utf8') : null),
    names: [...ides, ...archive.names],
  };
  const codecs: ObjectModelCodecs = {
    assembleModel: (dff: ArrayBuffer, txd: ArrayBuffer): Object3D =>
      buildClump(parseDff(dff), buildTextureMap(parseTxd(txd)), { convertToYUp: false }),
    parseIdeObjects: (text: string): readonly ObjectModelDef[] => [...parseIde(text), ...parseTimedObjects(text)],
  };
  const loader = createObjectModelLoader(sources, codecs);
  const catalog = buildObjectModelCatalog(sources, (text) => codecs.parseIdeObjects(text));

  console.log(`root      ${root}`);
  console.log(`ides      ${ides.length} .ide files under data/`);
  console.log(`archive   ${archive.names.length} entries (gta3.img + gta_int.img)`);
  console.log(`catalog   ${catalog.size} object defs`);
  console.log('');
  console.log('  id    dff/txd  verts  tris  meshes  bounds (x,y,z)  ide + model');
  console.log('  ----  -------  -----  ----  ------  --------------  -------------------------------');

  let failures = 0;
  for (const id of PROBE_IDS) {
    const entry = catalog.get(id);
    if (!entry) {
      console.log(`  ${String(id).padEnd(5)} FAIL: not defined in any packed .ide`);
      failures += 1;
      continue;
    }
    try {
      const stats = geometryStats(await loader(id));
      console.log(
        `  ${String(id).padEnd(5)} ok       ${String(stats.verts).padStart(5)}  ${String(Math.round(stats.tris)).padStart(4)}  ${String(stats.meshes).padStart(6)}  ${stats.bounds.padEnd(14)}  ${entry.modelName} / ${entry.txdName}  [${entry.ideName}]`,
      );
    } catch (error) {
      console.log(`  ${String(id).padEnd(5)} FAIL: ${String(error)}`);
      failures += 1;
    }
  }

  // The not-packed id must reject cleanly (never resolve, never substitute another model).
  const rejection = await loader(NOT_PACKED_ID).then(
    () => 'RESOLVED (should not be packed!)',
    (error) => String(error),
  );
  console.log(`  ${String(NOT_PACKED_ID).padEnd(5)} rejected — ${rejection}`);
  if (rejection.startsWith('RESOLVED')) {
    failures += 1;
  }

  if (failures > 0) {
    console.error(`\nFAIL: ${failures} probe failure(s)`);
    process.exit(1);
  }
  console.log('\nOK: every real id resolved through real data; the not-packed id rejected cleanly');
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
