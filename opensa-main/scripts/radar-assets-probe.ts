/** Verify the production radar raster path using the user's archives and, optionally, packed chunks.
 * Usage: node --import tsx scripts/radar-assets-probe.ts [--game original-extend] [--packed]
 */
import type { AssetFileSystem } from '@opensa/renderware';

import { unzipSync } from 'fflate';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { GtaSaWorldAdapter } from '../packages/game/src/adapters/gta-sa-world.adapter';
import { radarTileAt } from '../packages/game/src/radar/projection';
import { radarSpriteName } from '../packages/game/src/radar/sprites';
import { gameArg, gameDir, openGameArchive } from './lib/game';

async function main(): Promise<void> {
  const game = gameArg('original-extend');
  const packed = process.argv.includes('--packed');
  const adapter = new GtaSaWorldAdapter({ cellSize: 250, fs: packed ? packedFs(game) : sourceFs(game) });
  let tiles = 0;
  let pixelBytes = 0;
  for (let index = 0; index < 144; index++) {
    const raster = await adapter.loadRadarTile(index);
    if (!raster || raster.width !== 128 || raster.height !== 128 || raster.pixels.length !== 65536) {
      throw new Error(`Invalid radar tile ${index}`);
    }
    tiles++;
    pixelBytes += raster.pixels.length;
  }
  const hud = await adapter.loadHudTextures();
  for (const type of [2, 3, 4, 12, 22, 41, 63]) {
    const name = radarSpriteName(type)!;
    if (!hud.has(name)) throw new Error(`Missing HUD sprite ${type}: ${name}`);
  }
  for (const id of [0, 1, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 38, 46]) {
    const raster = await adapter.loadWeaponIcon(id);
    if (!raster || !raster.pixels.some((value, index) => index % 4 === 3 && value > 0)) {
      throw new Error(`Missing/transparent weapon icon ${id}`);
    }
    console.log(`weapon ${id}: ${raster.width}x${raster.height}`);
  }
  if ((await adapter.loadRadarTile(144)) !== null || (await adapter.loadWeaponIcon(99)) !== null) {
    throw new Error('Invalid ids must return null');
  }
  console.log(
    `${packed ? 'packed' : 'source'} ${game}: ${tiles} radar tiles, ${pixelBytes} RGBA bytes, ${hud.size} HUD sprites`,
  );
  console.log(`Ganton (2495,-1675): radar${radarTileAt(2495, -1675)} (north-up, row=9, column=10)`);
  console.log('OK: production adapter decoded real tiles, HUD sprites and weapon icons; invalid ids fail softly');
}

function packedFs(game: string): AssetFileSystem {
  const { version } = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string };
  const dir = join(process.cwd(), 'static/games', `${game}-${version}`);
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as {
    chunks: { data: { file: string }[]; textures: { file: string }[] };
  };
  const files: Record<string, Uint8Array> = {};
  for (const chunk of [...manifest.chunks.data, ...manifest.chunks.textures]) {
    Object.assign(files, unzipSync(new Uint8Array(readFileSync(join(dir, chunk.file)))));
  }

  return {
    get: (name) => (files[name] ? new Uint8Array(files[name]).buffer : null),
    getText: (name) => (files[name] ? new TextDecoder().decode(files[name]) : null),
    has: (name) => name in files,
    names: Object.keys(files),
  };
}

function sourceFs(game: string): AssetFileSystem {
  const archive = openGameArchive(game);
  const hud = new Uint8Array(readFileSync(gameDir(game, 'models/hud.txd'))).buffer;
  const ide = readFileSync(gameDir(game, 'data/default.ide'), 'utf8');

  return {
    get: (name) => (name === 'models/hud.txd' ? hud : archive.get(name)),
    getText: (name) => (name === 'data/default.ide' ? ide : null),
    has: (name) => name === 'models/hud.txd' || archive.names.includes(name),
    names: [...archive.names, 'models/hud.txd', 'data/default.ide'],
  };
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
