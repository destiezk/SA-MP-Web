import type { AssetFileSystem, IdeObjectDef, MapDefinitions, WorldGrid } from '@opensa/renderware';

export function cellAssetNames(defs: MapDefinitions, grid: WorldGrid, cx: number, cy: number, lod: boolean): string[] {
  const cell = grid.get(`${cx},${cy}`);
  if (!cell) return [];
  const parents = defs.txdParents ?? new Map<string, string>();
  const names = new Set<string>();
  for (const instance of lod ? cell.lod : cell.hd) {
    const def = defs.catalog.get(instance.id) ?? defs.timedCatalog?.get(instance.id);
    if (def) for (const name of modelAssetNames(def, parents)) names.add(name);
  }

  return [...names];
}

/** Optional assets keep their existing missing-file behavior; transfer failures still reject the load. */
export async function ensureAvailableAssets(
  fs: Pick<AssetFileSystem, 'ensure' | 'names'>,
  names: readonly string[],
): Promise<void> {
  if (!fs.ensure) return;
  const available = new Set(fs.names);
  await fs.ensure([...new Set(names.map((name) => name.toLowerCase()))].filter((name) => available.has(name)));
}

export function modelAssetNames(def: IdeObjectDef, parents: ReadonlyMap<string, string>): string[] {
  return [
    `${def.modelName.toLowerCase()}.dff`,
    ...textureAssetNames(def.txdName, parents),
    ...(def.anim ? [`${def.anim.toLowerCase()}.ifp`] : []),
  ];
}

/** Include ancestors before calling the synchronous RenderWare texture cache. */
export function textureAssetNames(txd: string, parents: ReadonlyMap<string, string>): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  let current: string | undefined = txd.toLowerCase();
  while (current && !seen.has(current)) {
    seen.add(current);
    names.push(`${current}.txd`);
    current = parents.get(current);
  }

  return names;
}
