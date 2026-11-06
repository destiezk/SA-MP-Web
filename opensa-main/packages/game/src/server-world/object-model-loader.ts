import type { Object3D } from 'three';

/** The GTA-specific parse/build steps — injected by the adapter (the game core must not import
 *  renderware; see the eslint layer boundary). */
export interface ObjectModelCodecs {
  /** Assemble dff + txd bytes into a renderable in native GTA Z-up space (no Y-up conversion —
   *  the server-object wrapper already lives under the engine's Z-up entity root). */
  assembleModel(dff: ArrayBuffer, txd: ArrayBuffer, parentTxds?: readonly ArrayBuffer[]): Object3D;
  /** Parse one IDE text's object rows (`objs`/`anim`/`tobj`) into defs. */
  parseIdeObjects(text: string): readonly ObjectModelDef[];
  parseTxdParents?(text: string): ReadonlyMap<string, string>;
}

/** One IDE object row — the fields a server-object load needs. A structural subset of the
 *  renderware IDE defs, so the adapter can inject its parser without a type dance. */
export interface ObjectModelDef {
  id: number;
  /** DFF base name (no extension), as written in the IDE row. */
  modelName: string;
  /** TXD base name (no extension), as written in the IDE row. */
  txdName: string;
}

/** A catalog entry: the def plus which packed `.ide` declared it (diagnostics / probing). */
export type ObjectModelEntry = ObjectModelDef & { assetPrefix?: 'samp/'; ideName: string };

/** The packed-asset reads the loader needs — satisfied as-is by an `AssetFileSystem`. */
export interface ObjectModelSources {
  ensure?(names: readonly string[]): Promise<void>;
  /** Raw bytes of a packed binary asset (`model.dff` / `txd.txd`), or null when absent. */
  get(name: string): ArrayBuffer | null;
  /** UTF-8 text of a packed `.ide`, or null when absent (the file is skipped). */
  getText(name: string): null | string;
  /** Every packed file name — scanned once for `.ide` texts when the catalog first builds. */
  readonly names: readonly string[];
}

/** An absent fixed catalog/asset is unsupported, rather than a retryable transfer failure. */
export class ObjectModelUnavailableError extends Error {}

/**
 * Build the ModelID → def catalog from **every** packed `.ide` (objects live across many files —
 * `default.ide`, `lae*.ide`, `props.ide`, … — not just the ones gta.dat lists, which the map
 * catalog covers). A listed `.ide` that cannot be read is skipped, and the first definition of
 * an id wins (vanilla ids are unique; a mod redefining one keeps the packed file order).
 */
export function buildObjectModelCatalog(
  sources: ObjectModelSources,
  parseIdeObjects: (text: string) => readonly ObjectModelDef[],
): Map<number, ObjectModelEntry> {
  const catalog = new Map<number, ObjectModelEntry>();
  // Native declarations always retain their IDs. Addons live in their own asset namespace;
  // their order must not depend on ZIP download completion or manifest group ordering.
  const names = [
    ...sources.names.filter((name) => !name.startsWith('samp/')),
    ...sources.names.filter((name) => name.startsWith('samp/')).sort(),
  ];
  for (const name of names) {
    if (!name.toLowerCase().endsWith('.ide')) {
      continue;
    }
    const text = sources.getText(name);
    if (text === null) {
      continue;
    }
    for (const def of parseIdeObjects(text)) {
      if (!catalog.has(def.id)) {
        catalog.set(def.id, {
          ...def,
          ...(name.startsWith('samp/') ? { assetPrefix: 'samp/' as const } : {}),
          ideName: name,
        });
      }
    }
  }

  return catalog;
}

/**
 * Create the on-demand loader the server-object system consumes (`loadObjectModel`, SA-MP
 * CreateObject RPC 44): numeric object ModelID → textured renderable. Server scripts may
 * reference models the packed build lacks — an unknown id, or a missing dff/txd, **rejects**
 * (the system's failure cache then keeps the fallback primitive; another model is never
 * substituted). The catalog is built lazily, once; loads are memoized per id (one fetch + build,
 * failures included — the asset set is fixed after boot) and every caller gets its own clone.
 */
export function createObjectModelLoader(
  sources: ObjectModelSources,
  codecs: ObjectModelCodecs,
): (modelId: number) => Promise<Object3D> {
  let catalog: Map<number, ObjectModelEntry> | null = null;
  const builds = new Map<number, Promise<Object3D>>();
  const parents = new Map<string, string>();

  return async (modelId: number): Promise<Object3D> => {
    if (!catalog) await sources.ensure?.(sources.names.filter((name) => name.endsWith('.ide')));
    if (!catalog) {
      catalog = buildObjectModelCatalog(sources, (text) => codecs.parseIdeObjects(text));
      const ideNames = sources.names
        .filter((file) => file.endsWith('.ide'))
        .sort((a, b) => Number(a.startsWith('samp/')) - Number(b.startsWith('samp/')) || a.localeCompare(b));
      for (const name of ideNames) {
        for (const [child, parent] of codecs.parseTxdParents?.(sources.getText(name) ?? '') ?? []) {
          const entry = { assetPrefix: name.startsWith('samp/') ? ('samp/' as const) : undefined };
          const childName = resolveObjectAssetName(sources, entry, `${child}.txd`);
          if (!parents.has(childName)) parents.set(childName, resolveObjectAssetName(sources, entry, `${parent}.txd`));
        }
      }
    }
    let build = builds.get(modelId);
    if (build === undefined) {
      build = loadModel(sources, codecs, catalog.get(modelId), modelId, parents);
      builds.set(modelId, build);
      const current = build;
      void build.catch((error: unknown) => {
        if (!(error instanceof ObjectModelUnavailableError) && builds.get(modelId) === current) builds.delete(modelId);
      });
    }

    return build.then((model) => model.clone());
  };
}

/** SA-MP may borrow a native TXD, but never replaces the native archive's bare key. */
export function resolveObjectAssetName(
  sources: Pick<ObjectModelSources, 'names'>,
  entry: Pick<ObjectModelEntry, 'assetPrefix'>,
  filename: string,
): string {
  const bare = filename.toLowerCase();
  const scoped = `${entry.assetPrefix ?? ''}${bare}`;

  if (entry.assetPrefix && sources.names.includes(scoped)) return scoped;

  return !sources.names.includes(bare) && sources.names.includes(`models/${bare}`) ? `models/${bare}` : bare;
}

/** Fetch + assemble one catalog entry (or reject), mirroring the adapter's loadCharacter flow. */
async function loadModel(
  sources: ObjectModelSources,
  codecs: ObjectModelCodecs,
  entry: ObjectModelEntry | undefined,
  modelId: number,
  parents: ReadonlyMap<string, string>,
): Promise<Object3D> {
  await Promise.resolve(); // archive reads are synchronous; the loader API is async (like the adapter)
  if (entry === undefined) {
    throw new ObjectModelUnavailableError(`object model ${modelId} is not defined in any packed .ide`);
  }
  const dffName = resolveObjectAssetName(sources, entry, `${entry.modelName}.dff`);
  const txdName = resolveObjectAssetName(sources, entry, `${entry.txdName}.txd`);
  const dependencyNames = new Set([dffName, txdName]);
  let dependency = parents.get(txdName);
  while (dependency && !dependencyNames.has(dependency)) {
    dependencyNames.add(dependency);
    dependency = parents.get(dependency);
  }
  await sources.ensure?.([...dependencyNames].filter((name) => sources.names.includes(name)));
  const dff = sources.get(dffName);
  if (dff === null) {
    throw new ObjectModelUnavailableError(
      `object model ${modelId} ('${entry.modelName}'): asset not found: ${dffName}`,
    );
  }
  const txd = sources.get(txdName);
  if (txd === null) {
    throw new ObjectModelUnavailableError(
      `object model ${modelId} ('${entry.modelName}'): asset not found: ${txdName}`,
    );
  }

  const parentTxds: ArrayBuffer[] = [];
  const seen = new Set([txdName]);
  let parent = parents.get(txdName);
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const bytes = sources.get(parent);
    if (!bytes)
      throw new ObjectModelUnavailableError(`object model ${modelId}: parent texture asset not found: ${parent}`);
    parentTxds.unshift(bytes); // oldest ancestor first; child textures override its parents
    parent = parents.get(parent);
  }

  return codecs.assembleModel(dff, txd, parentTxds);
}
