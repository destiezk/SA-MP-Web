import { type AssetFileSystem, decodeDxt, parseTxd, type RWTexture } from '@opensa/renderware';

import type { RadarRaster } from '../radar/types';

import { RADAR_TILE_COUNT } from '../radar/projection';
import { weaponIconModelId } from '../radar/sprites';
import { ensureAvailableAssets } from './gta-sa-demand-assets';

export interface WeaponModelDef {
  readonly model: string;
  readonly txd: string;
}

/** Caches only requested base rasters (at most 144 map tiles + HUD + weapon dictionaries). No GPU resources. */
export class GtaSaRadarAssets {
  private readonly dictionaries = new Map<string, Promise<ReadonlyMap<string, RadarRaster>>>();
  private weaponModels: null | ReadonlyMap<number, WeaponModelDef> = null;

  constructor(private readonly fs: AssetFileSystem) {}

  async loadHudTextures(): Promise<ReadonlyMap<string, RadarRaster>> {
    return this.dictionary(this.fs.names.includes('models/hud.txd') ? 'models/hud.txd' : 'hud.txd');
  }

  async loadRadarTile(index: number): Promise<null | RadarRaster> {
    if (!Number.isInteger(index) || index < 0 || index >= RADAR_TILE_COUNT) return null;
    const name = `radar${String(index).padStart(2, '0')}`;

    return (await this.dictionary(`${name}.txd`)).get(name) ?? null;
  }

  async loadWeaponIcon(weaponId: number): Promise<null | RadarRaster> {
    if (weaponId === 0) return (await this.loadHudTextures()).get('fist') ?? null;
    const modelId = weaponIconModelId(weaponId);
    if (modelId === null) return null;
    await ensureAvailableAssets(this.fs, ['data/default.ide']);
    this.weaponModels ??= parseWeaponModels(this.fs.getText('data/default.ide') ?? '');
    const model = this.weaponModels.get(modelId);
    if (!model) return null;

    return (await this.dictionary(`${model.txd}.txd`)).get(`${model.model}icon`) ?? null;
  }

  private dictionary(name: string): Promise<ReadonlyMap<string, RadarRaster>> {
    let cached = this.dictionaries.get(name);
    if (!cached) {
      // Defer synchronous parsing and publish the promise first, so simultaneous requests deduplicate.
      cached = Promise.resolve().then(async () => {
        await ensureAvailableAssets(this.fs, [name]);
        const rasters = new Map<string, RadarRaster>();
        const bytes = this.fs.get(name);
        if (!bytes) return rasters;
        try {
          for (const texture of parseTxd(bytes).textures) {
            const raster = radarRaster(texture);
            if (raster) rasters.set(texture.name.toLowerCase(), raster);
          }
        } catch {
          // Missing/unsupported mod dictionaries leave a usable radar with fallback markers.
        }

        return rasters;
      });
      this.dictionaries.set(name, cached);
    }

    return cached;
  }
}

/** The default.ide `weap` section has its own layout, absent from the world-object IDE parser. */
export function parseWeaponModels(text: string): ReadonlyMap<number, WeaponModelDef> {
  const models = new Map<number, WeaponModelDef>();
  let inWeapons = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim().toLowerCase();
    if (line === 'weap' || line === 'end') {
      inWeapons = line === 'weap';
      continue;
    }
    if (!inWeapons || line.length === 0) continue;
    const [rawId, model, txd] = line.split(',').map((part) => part.trim());
    const id = Number(rawId);
    if (Number.isInteger(id) && model && txd) models.set(id, { model, txd });
  }

  return models;
}

/** Base mip only, preserving the TXD's top-left raster orientation for Canvas2D. */
export function radarRaster(texture: RWTexture): null | RadarRaster {
  const mip = texture.mipmaps[0];
  if (!mip || mip.width <= 0 || mip.height <= 0) return null;
  const expected =
    texture.format === 'rgba8888'
      ? mip.width * mip.height * 4
      : Math.ceil(mip.width / 4) * Math.ceil(mip.height / 4) * (texture.format === 'dxt1' ? 8 : 16);
  if (mip.data.length < expected) return null;
  const rgba = texture.format === 'rgba8888' ? mip.data : decodeDxt(texture.format, mip.data, mip.width, mip.height);

  return { height: mip.height, pixels: new Uint8ClampedArray(rgba), width: mip.width };
}
