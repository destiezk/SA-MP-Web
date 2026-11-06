import type { RWClump, RWGeometry } from '@opensa/renderware';

import { parseDff } from '@opensa/renderware';

/** ClothesBuilder::BuildBoneIndexConversionTable maps part indices through HAnim IDs.
 * Preserve the base player's authoritative inverse binds rather than clothing's extra nub bones.
 */
export function rebindCjGeometry(part: RWClump, base: RWClump, texture: string): RWClump {
  const atomic = part.atomics.find((row) => part.geometries[row.geometryIndex]?.skin);
  const baseAtomic = base.atomics.find((row) => base.geometries[row.geometryIndex]?.skin);
  const hierarchy = part.frames.find((frame) => frame.boneHierarchy)?.boneHierarchy;
  const baseHierarchy = base.frames.find((frame) => frame.boneHierarchy)?.boneHierarchy;
  if (!atomic || !baseAtomic || !hierarchy || !baseHierarchy)
    throw new Error('CJ part/base lacks authored skin hierarchy');
  const geometry = part.geometries[atomic.geometryIndex];
  const skin = geometry.skin!;
  const baseSkin = base.geometries[baseAtomic.geometryIndex].skin!;
  if (baseHierarchy.length !== baseSkin.numBones) throw new Error('CJ base HAnim/skin bone counts disagree');
  const indices = new Uint8Array(skin.boneIndices.length);
  for (let index = 0; index < indices.length; index++) {
    const tag = hierarchy[skin.boneIndices[index]];
    const mapped = baseHierarchy.indexOf(tag);
    if (mapped < 0 && skin.boneWeights[index] > 0) throw new Error(`CJ part uses unsupported weighted HAnim ID ${tag}`);
    indices[index] = mapped < 0 ? 0 : mapped;
  }
  const rebound: RWGeometry = {
    ...geometry,
    materials: geometry.materials.map((material) => ({
      ...material,
      texture: { maskName: '', name: texture },
      textured: true,
    })),
    skin: {
      ...skin,
      boneIndices: indices,
      inverseBindMatrices: baseSkin.inverseBindMatrices,
      numBones: baseSkin.numBones,
      usedBones: [...new Set(indices)],
    },
  };

  return {
    atomics: [{ frameIndex: baseAtomic.frameIndex, geometryIndex: 0 }],
    frames: base.frames,
    geometries: [rebound],
  };
}

/** PLAYER.IMG clothing DFFs concatenate Ripped, Fat and Normal clumps. */
export function selectNormalCjClump(buffer: ArrayBuffer): RWClump {
  const view = new DataView(buffer);
  for (let offset = 0; offset + 12 <= buffer.byteLength; ) {
    const size = view.getUint32(offset + 4, true);
    const end = offset + 12 + size;
    if (size === 0 || end > buffer.byteLength) break;
    if (view.getUint32(offset, true) === 0x10) {
      const clump = parseDff(buffer.slice(offset, end));
      if (clump.frames.some((frame) => frame.name.trim().toLowerCase() === 'normal' && frame.boneHierarchy))
        return clump;
    }
    offset = end;
  }
  throw new Error('CJ clothing DFF has no complete Normal skinned clump');
}
