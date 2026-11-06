/**
 * Read-only: lists frames / atomics / geometries / materials of the train DFFs in the player's gta3.img.
 * Run from opensa-main:
 *   node --import tsx ../samp-web/docs/trains-2026-11-05/diagnosis/dump-train-dff.ts [--img PATH] [--models freight,tram] [--json PATH]
 * Nothing is written except the optional --json file. gta3.img is only opened read-only and slice-read.
 */
import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { parseDff } from '../../../../opensa-main/packages/renderware/src';

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);

  return index >= 0 ? process.argv[index + 1] : undefined;
}

function readEntries(path: string, names: readonly string[]): Map<string, Buffer> {
  const fd = openSync(path, 'r');
  try {
    const header = Buffer.alloc(8);
    readSync(fd, header, 0, 8, 0);
    if (header.toString('ascii', 0, 4) !== 'VER2') throw new Error('not a VER2 archive');
    const directory = Buffer.alloc(header.readUInt32LE(4) * 32);
    readSync(fd, directory, 0, directory.length, 8);
    const out = new Map<string, Buffer>();
    for (let offset = 0; offset < directory.length; offset += 32) {
      const name = directory
        .toString('ascii', offset + 8, offset + 32)
        .split('\0')[0]
        .toLowerCase();
      if (!names.includes(name)) continue;
      const sectors = directory.readUInt16LE(offset + 6) || directory.readUInt16LE(offset + 4);
      const bytes = Buffer.alloc(sectors * 2048);
      readSync(fd, bytes, 0, bytes.length, directory.readUInt32LE(offset) * 2048);
      out.set(name, bytes);
    }

    return out;
  } finally {
    closeSync(fd);
  }
}

/** Exact DFF length from the outer clump chunk header (the img entry is sector padded). */
function trimToChunk(bytes: Buffer): Buffer {
  return bytes.subarray(0, 12 + bytes.readUInt32LE(4));
}

const img = resolve(option('--img') ?? '../GTA San Andreas/models/gta3.img');
const models = (option('--models') ?? 'freight,tram,streak,freiflat,streakc,freibox').split(',');
const files = readEntries(
  img,
  models.map((m) => `${m}.dff`),
);
const report: Record<string, unknown> = {};

for (const model of models) {
  const raw = files.get(`${model}.dff`);
  if (!raw) {
    console.log(`${model}: not in archive`);
    continue;
  }
  const bytes = trimToChunk(raw);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const clump = parseDff(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  console.log(`\n=== ${model}.dff  ${bytes.length} bytes  sha256 ${sha}`);
  console.log(`frames ${clump.frames.length}  atomics ${clump.atomics.length}  geometries ${clump.geometries.length}`);
  const worldZ = (index: number): number => {
    let z = 0;
    for (let i = index; i >= 0; i = clump.frames[i].parentIndex) z += clump.frames[i].position[2];

    return z;
  };
  const frames = clump.frames.map((f, i) => ({
    index: i,
    name: f.name,
    parent: f.parentIndex,
    position: f.position.map((v) => +v.toFixed(3)),
  }));
  const atomics = clump.atomics.map((a, i) => {
    const frame = clump.frames[a.frameIndex];
    const g = clump.geometries[a.geometryIndex];
    const xs = [0, 1, 2].map((axis) => {
      let min = Infinity;
      let max = -Infinity;
      for (let v = axis; v < g.positions.length; v += 3) {
        min = Math.min(min, g.positions[v]);
        max = Math.max(max, g.positions[v]);
      }

      return [+min.toFixed(2), +max.toFixed(2)];
    });
    return {
      atomic: i,
      frame: a.frameIndex,
      frameName: frame?.name,
      geometry: a.geometryIndex,
      vertices: g.positions.length / 3,
      triangles: g.triangles.length,
      bboxLocal: xs,
      worldZOfFrame: +worldZ(a.frameIndex).toFixed(3),
      geometryFlags: g.flags,
      materials: g.materials.map((m) => ({
        color: m.color,
        texture: m.texture?.name ?? null,
        mask: m.texture?.mask ?? null,
        envMap: m.effects?.envMap ? true : false,
      })),
    };
  });
  for (const f of frames) console.log(`  frame[${f.index}] "${f.name}" parent=${f.parent} pos=${f.position.join(',')}`);
  for (const a of atomics) {
    console.log(
      `  atomic[${a.atomic}] frame=${a.frame} "${a.frameName}" geom=${a.geometry} v=${a.vertices} t=${a.triangles} ` +
        `bbox(x,y,z)=${JSON.stringify(a.bboxLocal)} flags=0x${a.geometryFlags.toString(16)}`,
    );
    for (const m of a.materials) console.log(`      mat rgba=${m.color.join(',')} tex=${m.texture} mask=${m.mask}`);
  }
  report[model] = { bytes: bytes.length, sha256: sha, frames, atomics };
}

const out = option('--json');
if (out) writeFileSync(out, JSON.stringify(report, null, 1));
