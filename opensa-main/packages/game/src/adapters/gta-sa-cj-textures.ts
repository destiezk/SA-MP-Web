import type { RWTexture } from '@opensa/renderware';

/** ClothesBuilder::PlaceTextureOnTopOfTexture copies every nonzero-alpha texel; it does not blend. */
export function overlayCjTexture(base: RWTexture, clothes: RWTexture): RWTexture {
  if (base.format !== 'rgba8888' || clothes.format !== 'rgba8888')
    throw new Error('CJ overlay requires native RGBA textures');
  if (base.width !== clothes.width || base.height !== clothes.height)
    throw new Error('CJ overlay texture dimensions disagree');
  const source = clothes.mipmaps[0]?.data;
  const skin = base.mipmaps[0]?.data;
  if (!source || !skin || source.length !== skin.length || skin.length !== base.width * base.height * 4)
    throw new Error('CJ overlay texture pixels are incomplete');
  const pixels = new Uint8Array(skin);
  for (let offset = 0; offset < pixels.length; offset += 4) {
    if (source[offset + 3] !== 0) pixels.set(source.subarray(offset, offset + 4), offset);
  }

  return { ...base, mipmaps: [{ data: pixels, height: base.height, width: base.width }] };
}
