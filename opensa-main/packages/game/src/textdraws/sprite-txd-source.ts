import type { SpriteTxd, SpriteTxdLoader } from './sprite-resolver';

import { ensureAvailableAssets } from '../adapters/gta-sa-demand-assets';
import { radarRaster } from '../adapters/gta-sa-radar-assets';

/** The slice of the VFS the loader needs (`AssetFileSystem` satisfies it). */
export interface SpriteFs {
  ensure?(names: readonly string[]): Promise<void>;
  get(name: string): ArrayBuffer | null;
  names: string[];
}

/**
 * The TXD parser (`parseTxd` from `@opensa/renderware`). Injected because the
 * game layer may not import renderware directly (lint rule); the app layer
 * passes the real one.
 */
export type TxdParser = (buffer: ArrayBuffer) => { textures: readonly RwTexture[] };

type RwTexture = Parameters<typeof radarRaster>[0];

/**
 * VFS-backed {@link SpriteTxdLoader}: picks the first candidate path that
 * exists in the catalogue (so an unknown TXD never causes a fetch), makes it
 * resident through the demand-asset path (one chunk fetch, deduplicated by the
 * resolver's one-load-per-TXD rule), parses it once and decodes textures
 * lazily (base mip only, like the radar/weapon-icon rasters). Textures that fail to decode are
 * remembered per TXD (the resolver caches the successful rasters, bounded).
 */
export function createFsSpriteTxdLoader(fs: SpriteFs, parseTxd: TxdParser): SpriteTxdLoader {
  let available: null | ReadonlySet<string> = null;

  return async (txdName) => {
    available ??= new Set(fs.names.map((name) => name.toLowerCase()));
    const path = spriteTxdCandidates(txdName).find((candidate) => available?.has(candidate) === true);
    if (path === undefined) {
      return null;
    }
    await ensureAvailableAssets(fs, [path]);
    const bytes = fs.get(path);
    if (bytes === null) {
      return null;
    }
    const textures = new Map<string, RwTexture>();
    for (const texture of parseTxd(bytes).textures) {
      textures.set(texture.name.toLowerCase(), texture);
    }
    const undecodable = new Set<string>();
    const txd: SpriteTxd = {
      raster(textureName) {
        const texture = textures.get(textureName);
        if (texture === undefined || undecodable.has(textureName)) {
          return null;
        }
        const raster = radarRaster(texture);
        if (raster === null) {
          undecodable.add(textureName);
        }

        return raster;
      },
    };

    return txd;
  };
}

/**
 * Where a script sprite's TXD can live, in lookup order. The shipped archive
 * has the `LD_*` / `LOADSC*` / `SPLASH*` dictionaries in `models/txd/`, the
 * HUD/front-end ones (`hud`, `fronten*`, `fonts`, `pcbtns`) in `models/`, and
 * SA-MP's extra dictionaries (`samaps`, `sampicons`, ...) in `samp/`
 * (checked against the served manifest). The ORDER is a judgement: the native
 * lookup (`CTxdStore::FindTxdSlot` over the streaming TXD slots) and SA-MP's
 * own sprite loader are not in this tree.
 */
export function spriteTxdCandidates(txdName: string): string[] {
  return [`models/txd/${txdName}.txd`, `models/${txdName}.txd`, `samp/${txdName}.txd`, `${txdName}.txd`];
}
