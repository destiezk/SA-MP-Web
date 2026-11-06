import type { Texture } from 'three';

import { type AssetFileSystem, buildTextureMap, parseTxd } from '@opensa/renderware';

import { ensureAvailableAssets } from './gta-sa-demand-assets';

/** Borrowed textures: object instances must never dispose this dictionary cache. */
export function createObjectMaterialTextureLoader(
  fs: AssetFileSystem,
): (txd: string, texture: string) => Promise<null | Texture> {
  const dictionaries = new Map<string, Promise<ReadonlyMap<string, Texture>>>();

  return async (txd, texture) => {
    const name = txd.toLowerCase().replace(/\.txd$/, '');
    if (!name || name === 'none' || !texture || texture.toLowerCase() === 'none') return null;
    let dictionary = dictionaries.get(name);
    if (!dictionary) {
      dictionary = Promise.resolve().then(async () => {
        await ensureAvailableAssets(fs, [`${name}.txd`, `models/${name}.txd`, `samp/${name}.txd`]);
        // RPCs contain a bare TXD name. Native dictionaries retain precedence; SA-MP-only
        // material libraries are an explicit fallback and never overwrite native VFS keys.
        const bytes =
          fs.get(`${name}.txd`) ??
          (name.startsWith('samp/') ? null : (fs.get(`models/${name}.txd`) ?? fs.get(`samp/${name}.txd`)));
        if (!bytes) return new Map<string, Texture>();
        try {
          return new Map([...buildTextureMap(parseTxd(bytes))].map(([key, value]) => [key.toLowerCase(), value]));
        } catch {
          return new Map<string, Texture>();
        }
      });
      dictionaries.set(name, dictionary);
    }

    return (await dictionary).get(texture.toLowerCase()) ?? null;
  };
}
