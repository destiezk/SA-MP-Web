import { type AssetFileSystem, buildSkinnedClump, buildTextureMap, parseTxd } from '@opensa/renderware';
import { type BufferGeometry, Group, type Material, type Object3D, SkinnedMesh, Texture } from 'three';

import type { CharacterModel } from '../interfaces/world-adapter.interface';

import { CJ_DEFAULT_ASSETS } from './gta-sa-cj-assets';
import { rebindCjGeometry, selectNormalCjClump } from './gta-sa-cj-geometry';
import { overlayCjTexture } from './gta-sa-cj-textures';

/** Bounded normal-body CJ outfit, using original PLAYER.IMG assets in an isolated namespace.
 * Clothing changes, tattoos, accessories and fat/muscle interpolation are separate features.
 */
export const CJ_ASSET_FILES = CJ_DEFAULT_ASSETS.map((asset) => asset.name);

const disposed = new WeakSet<Object3D>();
const ownedTextures = new WeakMap<Object3D, ReadonlySet<Texture>>();

export function disposeDefaultCjModel(model: CharacterModel): void {
  if (disposed.has(model.object)) return;
  disposed.add(model.object);
  const textures = new Set<Texture>(ownedTextures.get(model.object));
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  model.object.traverse((node) => {
    if (!(node instanceof SkinnedMesh)) return;
    const mesh = node as SkinnedMesh;
    geometries.add(mesh.geometry);
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      materials.add(material);
      if ('map' in material && material.map instanceof Texture) textures.add(material.map);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  for (const texture of textures) texture.dispose();
  ownedTextures.delete(model.object);
  model.skeleton?.dispose();
  model.object.removeFromParent();
}

/** Every call owns its complete geometry/material/texture/skeleton resources; no cached assets are borrowed. */
export async function loadDefaultCjModel(source: Pick<AssetFileSystem, 'ensure' | 'get'>): Promise<CharacterModel> {
  await source.ensure?.(CJ_ASSET_FILES);
  const bytes = new Map<string, ArrayBuffer>();
  for (const name of CJ_ASSET_FILES) {
    const buffer = source.get(name);
    if (!buffer) throw new Error(`Native CJ asset not found: ${name}`);
    bytes.set(name, buffer);
  }
  const read = (name: string): ArrayBuffer => bytes.get(`cj/${name}`)!;
  const textureOf = (name: string): ReturnType<typeof parseTxd>['textures'][number] => {
    const textures = parseTxd(read(`${name}.txd`)).textures;
    if (textures.length !== 1) throw new Error(`CJ default texture '${name}' must contain one authored raster`);

    return textures[0];
  };
  const base = selectNormalCjClump(read('player.dff'));
  const clumps = [
    ['vest', 'torso'],
    ['head', 'head'],
    ['hands', 'torso'],
    ['jeans', 'legs'],
    ['sneaker', 'feet'],
  ].map(([part, texture]) => ({
    clump: rebindCjGeometry(selectNormalCjClump(read(`${part}.dff`)), base, texture),
    part,
  }));
  const textures = buildTextureMap({
    textures: [
      { ...overlayCjTexture(textureOf('torso'), textureOf('vest')), name: 'torso' },
      { ...textureOf('head'), name: 'head' },
      { ...textureOf('jeansdenim'), name: 'legs' },
      { ...textureOf('sneakerbincblk'), name: 'feet' },
    ],
  });
  const root = new Group();
  root.name = 'NativeCJ';
  ownedTextures.set(root, new Set(textures.values()));
  let first: ReturnType<typeof buildSkinnedClump> = null;
  try {
    for (const { clump, part } of clumps) {
      const built = buildSkinnedClump(clump, textures);
      if (!built) throw new Error(`CJ part '${part}' failed to build its authored skin`);
      built.root.name = `CJ:${part}`;
      if (first) {
        built.root.traverse((node) => {
          if (!(node instanceof SkinnedMesh)) return;
          node.clear();
          node.bind(first!.skeleton, node.bindMatrix);
        });
        built.skeleton.dispose();
      } else first = built;
      root.add(built.root);
    }
    if (!first) throw new Error('CJ default outfit has no skinned parts');
    root.userData.nativeCj = true;

    return { bonesByName: first.bonesByName, object: root, skeleton: first.skeleton };
  } catch (error) {
    disposeDefaultCjModel({ bonesByName: new Map(), object: root, skeleton: first?.skeleton ?? null });
    throw error;
  }
}
