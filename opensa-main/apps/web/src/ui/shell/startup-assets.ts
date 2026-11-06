/** Metadata and authored collision are needed before world preparation. Models, textures, clips and
 * sound banks are requested by their runtime consumers instead of inflating the whole installation. */
export function startupAssetNames(names: readonly string[]): string[] {
  return names.filter((name) => !/\.(?:dff|txd|ifp)$/i.test(name) && !name.startsWith('audio/'));
}
