import type { ImgArchive } from '@opensa/renderware/archive/img-archive';

import { CJ_DEFAULT_ASSETS } from '../../packages/game/src/adapters/gta-sa-cj-assets';

export interface CjAssetProfile {
  entries: { bytes: ArrayBuffer; name: string }[];
  missing: string[];
  profile: 'samp-cj-default-v1';
}

/** Append only scoped files; never merge PLAYER.IMG bare names into native map/object assets. */
export function planCjAssets(native: Pick<ImgArchive, 'get'>, player: Pick<ImgArchive, 'get'>): CjAssetProfile {
  const entries: CjAssetProfile['entries'] = [];
  const missing: string[] = [];
  for (const asset of CJ_DEFAULT_ASSETS) {
    const bytes = (asset.archive === 'native' ? native : player).get(asset.file);
    if (bytes) entries.push({ bytes, name: asset.name });
    else missing.push(`${asset.archive}:${asset.file}`);
  }

  return { entries, missing, profile: 'samp-cj-default-v1' };
}
