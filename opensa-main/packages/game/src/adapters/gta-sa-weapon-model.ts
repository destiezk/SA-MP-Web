import { buildClump, buildTextureMap, parseDff, parseTxd, type RWClump } from '@opensa/renderware';
import { frameMatrix } from '@opensa/renderware/three/build-clump';
import { Group, type Material, Mesh, type Object3D, type Texture } from 'three';

import type { ObjectModelSources } from '../server-world/object-model-loader';
import type { HeldWeaponModel, HeldWeaponModelLoader } from '../weapons/held-weapon-presentation';

import { HELD_WEAPON_MODELS } from '../weapons/held-weapon-models';

/** Preserve weapon clump child frames; the native renderer replaces the clump root with a hand.
 * In particular, minigun2 and sawbarl are not flattened into a map-model atomic. */
export function buildGtaSaWeaponClump(clump: RWClump, textures: Map<string, Texture>): Group {
  if (clump.frames.filter((frame) => frame.parentIndex === -1).length !== 1)
    throw new Error('Weapon clump requires exactly one native root frame');
  for (let i = 0; i < clump.frames.length; i++) {
    const seen = new Set<number>();
    let cursor = i;
    while (cursor !== -1) {
      if (seen.has(cursor) || !clump.frames[cursor]) throw new Error('Invalid weapon frame hierarchy');
      seen.add(cursor);
      cursor = clump.frames[cursor].parentIndex;
    }
  }
  for (const atomic of clump.atomics) {
    if (!clump.frames[atomic.frameIndex]) throw new Error('Weapon atomic has no native frame');
  }
  const root = new Group();
  root.name = 'NativeWeaponClump';
  const frames = clump.frames.map((frame) => {
    const node = new Group();
    node.name = frame.name;
    node.matrixAutoUpdate = false;
    if (frame.parentIndex !== -1) node.matrix.copy(frameMatrix(frame.rotation, frame.position));
    // Flash visibility requires native firing/alpha tasks; an always-on flash is incorrect.
    node.visible = frame.name.toLowerCase() !== 'gunflash';

    return node;
  });
  for (let i = 0; i < frames.length; i++) {
    const parent = clump.frames[i].parentIndex;
    (parent === -1 ? root : frames[parent]).add(frames[i]);
  }
  const flat = buildClump(clump, textures, { convertToYUp: false });
  const meshes = [...flat.children];
  let meshIndex = 0;
  for (const atomic of clump.atomics) {
    if (!clump.geometries[atomic.geometryIndex]) continue;
    const mesh = meshes[meshIndex++];
    mesh.matrixAutoUpdate = false;
    mesh.matrix.identity();
    mesh.position.set(0, 0, 0);
    mesh.quaternion.identity();
    mesh.scale.set(1, 1, 1);
    const frame = frames[atomic.frameIndex];
    if (!frame) throw new Error('Weapon atomic has no native frame');
    frame.add(mesh);
  }

  return root;
}

/** Fresh resources on every call; VFS owns only immutable bytes. No shared model cache/clones. */
export function createGtaSaWeaponModelLoader(sources: ObjectModelSources): HeldWeaponModelLoader {
  const models = new Map([...HELD_WEAPON_MODELS.values()].map((entry) => [entry.modelId, entry.modelName]));

  return async (modelId): Promise<HeldWeaponModel> => {
    const name = models.get(modelId);
    if (!name) throw new Error(`Unsupported held firearm model ${modelId}`);
    const resolve = (extension: string): string => {
      const bare = `${name}.${extension}`;

      return sources.names.includes(bare) ? bare : `models/${bare}`;
    };
    const dffName = resolve('dff');
    const txdName = resolve('txd');
    if (!sources.names.includes(dffName) || !sources.names.includes(txdName))
      throw new Error(`Native held firearm assets absent: ${dffName}, ${txdName}`);
    await sources.ensure?.([dffName, txdName]);
    const dff = sources.get(dffName);
    const txd = sources.get(txdName);
    if (!dff || !txd) throw new Error(`Native held firearm assets unavailable: ${name}`);
    // Parse both buffers before allocating textures so invalid DFF cannot leak a TXD allocation.
    const clump = parseDff(dff);
    const dictionary = parseTxd(txd);
    const textures = buildTextureMap(dictionary);
    let object: Object3D;
    try {
      object = buildGtaSaWeaponClump(clump, textures);
    } catch (error) {
      for (const texture of new Set(textures.values())) texture.dispose();
      throw error;
    }
    object.name = `NativeFirearm:${modelId}:${name}`;
    object.userData.nativeWeapon = { forwardAxis: [1, 0, 0], modelId, modelName: name };
    let disposed = false;

    return {
      dispose: (): void => {
        if (disposed) return;
        disposed = true;
        object.removeFromParent();
        const materials = new Set<Material>();
        const geometries = new Set<Mesh['geometry']>();
        object.traverse((node) => {
          if (!(node instanceof Mesh)) return;
          const mesh = node as Mesh;
          geometries.add(mesh.geometry);
          for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material])
            materials.add(material);
        });
        for (const geometry of geometries) geometry.dispose();
        for (const material of materials) material.dispose();
        for (const texture of new Set(textures.values())) texture.dispose();
      },
      object,
    };
  };
}
